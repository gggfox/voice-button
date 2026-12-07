import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'voice-button',
  component: 'AbovePrompt',
  requestId: 'voice-button',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 5,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

// The test host has the timer function. The mod types do not name it.
declare const setTimeout: (run: (value?: unknown) => void, ms: number) => unknown

const END = { turnId: 't1', answer: 'ok', reason: 'answer', isAborted: false, durationMs: 1 } as const

// Make a test session: its id, an optional lock file, and a record of the commands that ran.
const setup = (
  on: On,
  options: { me: string; owner?: string; lock?: string; env?: Record<string, string>; files?: Map<string, string>; replayFails?: boolean; failing?: string[]; cannotStart?: string[] },
) => {
  const clock = mock.clock(on)
  // The shared store. Tests change it to play another session.
  const store = new Map<string, unknown>(
    options.owner ? [['owner', { sessionId: options.owner, at: 1 }]] : [],
  )
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  mock.env(on, { HOME: '/home', ...options.env })
  const ran: string[] = []
  const released: string[][] = []
  on('session.id', () => ({ value: options.me }))
  on('fs.read', (_, e) =>
    options.files?.has(e.path)
      ? { value: options.files.get(e.path)! }
      : options.lock === undefined
      ? { deny: 'no file' }
      : { value: JSON.stringify({ session_id: options.lock }) },
  )
  on('process.run', (_, e) => {
    released.push([...e.argv])
    const line = e.argv.join(' ')

    if (options.cannotStart?.some(prefix => line.startsWith(prefix))) {
      return { deny: 'no voicemode' }
    }

    const fails = options.failing?.some(prefix => line.startsWith(prefix)) === true
    return { value: { exitCode: fails || (options.replayFails && e.argv[2] === 'skip-back') ? 1 : 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('command.run', (_, e) => {
    ran.push(e.command)
    return { text: '' }
  })
  on('turn.complete', () => ({ text: '' }))

  return { clock, ran, released, store }
}

test('start, auto-restart after a turn, and stop', async ($, on) => {
  const { clock, ran } = setup(on, { me: 'A' })
  on('command.register', () => ({ value: { command: 'x' } }))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  // Start: the button runs the command.
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  await ui.press({ key: 'voice' })
  expect(ran).toEqual(['voicemode:converse'])
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Stop voice/)

  // A main turn ends: the mod listens again.
  await $.turn.complete(END)
  await clock.advance(400)
  expect(ran).toEqual(['voicemode:converse', 'voicemode:converse'])

  // A subagent turn does not restart.
  await $.turn.complete({ ...END, agentId: 'a1' })
  await clock.advance(400)
  expect(ran.length).toBe(2)

  // Stop: the button turns voice off, so no restart follows.
  await ui.press({ key: 'voice' })
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  await $.turn.complete(END)
  await clock.advance(400)
  expect(ran.length).toBe(2)
  await ui.unmount()
})

test('restart stops after two turns with no speech heard', async ($, on) => {
  const { clock, ran } = setup(on, { me: 'A' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'voice' })

  for (let i = 0; i < 4; i += 1) {
    await $.turn.complete(END)
    await clock.advance(400)
  }

  // One start, two restarts, then voice is off.
  expect(ran.length).toBe(3)
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  await ui.unmount()
})

test('the button takes the voice channel from another session', async ($, on) => {
  const { ran, released, store } = setup(on, { me: 'B', owner: 'A', lock: 'A' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  // Session A owns the channel, so this session shows "Start voice".
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  await ui.press({ key: 'voice' })

  // This session is the owner now. It freed the lock of session A and ran the command.
  expect(store.get('owner') as { sessionId: string }).toMatchObject({ sessionId: 'B' })
  expect(released).toEqual([['voicemode', 'conch', 'release']])
  expect(ran).toEqual(['voicemode:converse'])
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Stop voice/)
  await ui.unmount()
})

test('the button keeps a lock that this session holds', async ($, on) => {
  const { released } = setup(on, { me: 'B', lock: 'B' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  expect(released).toEqual([])
  await ui.unmount()
})

test('a new owner turns off voice in the other session', async ($, on) => {
  const { ran, clock, store } = setup(on, { me: 'A' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Stop voice/)

  // Session B takes over: it writes its id in the shared store.
  store.set('owner', { sessionId: 'B', at: 2 })
  await clock.advance(2500)

  // Session A is off, and the button shows "Start voice" again.
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  await $.turn.complete(END)
  await clock.advance(400)
  expect(ran).toEqual(['voicemode:converse'])
  await ui.unmount()
})

test('a session that is not the owner does not restart voice', async ($, on) => {
  const { ran, clock, store } = setup(on, { me: 'A' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  store.set('owner', { sessionId: 'B', at: 2 })

  // The turn ends before the next check: the turn hook sees the new owner.
  await $.turn.complete(END)
  await clock.advance(400)
  expect(ran).toEqual(['voicemode:converse'])
  await ui.unmount()
})

test('a converse call from a session that is not the owner is denied', async ($, on) => {
  setup(on, { me: 'A', owner: 'B' })
  on('tool.call', () => ({ result: 'spoke', text: 'spoke' }))

  const result = await $.tool.call({ tool: 'mcp__plugin_voicemode_voicemode__converse', message: 'hi' })

  expect(result.deny ?? result.text).toMatch(/another session took the voice channel/)
})

test('speed buttons change the speed and the config file, and converse gets the speed', async ($, on) => {
  const files = new Map<string, string>([['/home/.voicemode/voicemode.env', '# VOICEMODE_TTS_SPEED=1.0\nOTHER=1\n']])
  const { store } = setup(on, { me: 'A', files })
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  const seen: unknown[] = []
  on('tool.call', (_, e) => {
    seen.push((e as Record<string, unknown>).speed)
    return { result: 'spoke', text: 'spoke' }
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Button', key: 'speed' }))?.text).toBe('1x')
  await ui.press({ key: 'faster' })
  await ui.press({ key: 'faster' })
  expect(store.get('speed')).toBe(1.5)
  expect((await ui.find({ type: 'Button', key: 'speed' }))?.text).toBe('1.5x')
  expect(files.get('/home/.voicemode/voicemode.env')).toBe('VOICEMODE_TTS_SPEED=1.5\nOTHER=1\n')

  await $.tool.call({ tool: 'mcp__plugin_voicemode_voicemode__converse', message: 'hi' })
  await $.tool.call({ tool: 'mcp__plugin_voicemode_voicemode__converse', message: 'hi', speed: 2 })
  expect(seen).toEqual([1.5, 2])

  for (let i = 0; i < 20; i += 1) await ui.press({ key: 'slower' })
  expect(store.get('speed')).toBe(0.25)
  await ui.press({ key: 'speed' })
  expect(store.get('speed')).toBe(1)
  await ui.unmount()
})

// Play the barge-in helper: record each spawn and each close. The fake helper writes a line each tick.
const playHelper = (on: On) => {
  const spawned: string[][] = []
  const state = { open: 0 }
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/plugin' } }))
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    state.open += 1
    try {
      for (;;) {
        yield { stream: 'stdout' as const, text: 'tick\n' }
        await new Promise(resolve => setTimeout(resolve, 5))
      }
    } finally {
      state.open -= 1
    }
  })

  return { spawned, state }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 40))

test('barge-in helper starts with voice and stops with voice', async ($, on) => {
  setup(on, { me: 'A' })
  const { spawned, state } = playHelper(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await settle()
  expect(spawned).toEqual([['sh', '/plugin/bargein/run.sh']])
  expect(state.open).toBe(1)

  // A second start does not make a second helper.
  await $.turn.complete(END)
  await settle()
  expect(spawned.length).toBe(1)

  await ui.press({ key: 'voice' })
  await settle()
  expect(state.open).toBe(0)
  await ui.unmount()
})

test('barge-in helper stops when another session takes over', async ($, on) => {
  const { clock, store } = setup(on, { me: 'A' })
  const { state } = playHelper(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await settle()
  expect(state.open).toBe(1)

  store.set('owner', { sessionId: 'B', at: 2 })
  await clock.advance(2500)
  await settle()
  expect(state.open).toBe(0)
  await ui.unmount()
})

test('barge-in helper stops when the session ends', async ($, on) => {
  setup(on, { me: 'A' })
  const { state } = playHelper(on)
  on('session.end', () => ({ sessionId: 'A' }))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await settle()
  expect(state.open).toBe(1)

  await $.session.end({ reason: 'other' } as never)
  await settle()
  expect(state.open).toBe(0)
  await ui.unmount()
})

test('the environment variable turns barge-in off', async ($, on) => {
  setup(on, { me: 'A', env: { VOICE_BUTTON_BARGEIN: 'off' } })
  const { spawned } = playHelper(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await settle()
  expect(spawned).toEqual([])
  await ui.unmount()
})

test('the Skip button shows while voice is on and cuts the speech', async ($, on) => {
  const { released } = setup(on, { me: 'A' })
  playHelper(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect(await ui.find({ type: 'Button', key: 'skip' })).toBeUndefined()
  await ui.press({ key: 'voice' })
  expect((await ui.find({ type: 'Button', key: 'skip' }))?.text).toMatch(/Skip/)

  await ui.press({ key: 'skip' })
  expect(released).toContainEqual(['voicemode', 'control', 'skip-forward'])

  await ui.press({ key: 'voice' })
  expect(await ui.find({ type: 'Button', key: 'skip' })).toBeUndefined()
  await ui.unmount()
})

test('the row stays during a turn after Stop voice', async ($, on) => {
  setup(on, { me: 'A' })
  on('command.register', () => ({ value: { command: 'x' } }))

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, isWorking: true }, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Stop voice/)
  await ui.press({ key: 'voice' })
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  await ui.unmount()
})

const CONVERSE = 'mcp__plugin_voicemode_voicemode__converse'
const EVENTS = '/home/.voicemode/logs/events/voicemode_events_2026-11-30.jsonl'
const log = (...types: string[]) => types.map(event_type => JSON.stringify({ event_type })).join('\n') + '\n'

const playEvents = (on: On, files: Map<string, string>) => {
  on('fs.list', () => ({ value: [{ name: 'voicemode_events_2026-11-30.jsonl', kind: 'file', size: 1, mtimeMs: 1, isLink: false }] }))
  on('fs.stat', (_, e) => ({ value: { size: (files.get(e.path) ?? '').length } as never }))
}

test('the status dot follows the VoiceMode events and shows idle when voice is off', async ($, on) => {
  const files = new Map<string, string>([[EVENTS, log('SESSION_START', 'RECORDING_START')]])
  const { clock } = setup(on, { me: 'A', files })
  on('command.register', () => ({ value: { command: 'x' } }))
  playEvents(on, files)
  playHelper(on)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const word = async () => (await ui.find({ type: 'Box', key: 'status' }))?.text
  expect(await word()).toMatch(/idle/)

  await ui.press({ key: 'voice' })
  await clock.advance(800)
  expect(await word()).toMatch(/listening/)

  files.set(EVENTS, log('TTS_START', 'TTS_PLAYBACK_START'))
  await clock.advance(800)
  expect(await word()).toMatch(/speaking/)

  files.set(EVENTS, log('TTS_PLAYBACK_END', 'RECORDING_START', 'RECORDING_END', 'STT_COMPLETE'))
  await clock.advance(800)
  expect(await word()).toMatch(/thinking/)

  await ui.press({ key: 'voice' })
  expect(await word()).toMatch(/idle/)
  await ui.unmount()
})

test('the language switch sets the voice, the recognition language, and is saved', async ($, on) => {
  const files = new Map<string, string>([['/home/.voicemode/voicemode.env', '# VOICEMODE_WHISPER_LANGUAGE=auto\nOTHER=1\n']])
  const { store } = setup(on, { me: 'A', files })
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  const voices: unknown[] = []
  on('tool.call', (_, e) => {
    voices.push((e as Record<string, unknown>).voice)
    return { result: 'spoke', text: 'spoke' }
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await $.tool.call({ tool: CONVERSE, message: 'hi' })

  await ui.press({ key: 'lang-es' })
  expect(store.get('lang')).toBe('es')
  expect(files.get('/home/.voicemode/voicemode.env')).toBe('VOICEMODE_WHISPER_LANGUAGE=es\nOTHER=1\n')
  await $.tool.call({ tool: CONVERSE, message: 'hola' })

  await ui.press({ key: 'lang-en' })
  expect(files.get('/home/.voicemode/voicemode.env')).toBe('VOICEMODE_WHISPER_LANGUAGE=en\nOTHER=1\n')
  await $.tool.call({ tool: CONVERSE, message: 'hi', voice: 'other' })

  expect(voices).toEqual([undefined, 'ef_dora', 'af_bella'])
  await ui.unmount()
})

test('Text mode stops voice, tells the agent, and denies converse until Start voice', async ($, on) => {
  const { ran } = setup(on, { me: 'A' })
  on('command.register', () => ({ value: { command: 'x' } }))
  playHelper(on)
  const submitted: string[] = []
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    return { text: '' } as never
  })
  on('tool.call', () => ({ result: 'spoke', text: 'spoke' }))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'text' })).toBeUndefined()
  await ui.press({ key: 'voice' })
  expect((await ui.find({ type: 'Button', key: 'text' }))?.text).toMatch(/Text mode/)

  await ui.press({ key: 'text' })
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toMatch(/Do not call converse/)
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  expect(await ui.find({ type: 'Button', key: 'text' })).toBeUndefined()
  expect((await ui.find({ type: 'Box', key: 'text-group' }))?.text).toMatch(/text mode/)

  const denied = await $.tool.call({ tool: CONVERSE, message: 'hi' })
  expect(denied.deny).toMatch(/Text mode is on/)
  ran.length = 0
  await $.turn.complete(END)
  expect(ran).toEqual([])

  await ui.press({ key: 'voice' })
  expect(ran).toEqual(['voicemode:converse'])
  expect((await $.tool.call({ tool: CONVERSE, message: 'hi' })).deny).toBeUndefined()
  await ui.unmount()
})
test('Stop voice cuts speech, tells the agent, and denies converse until Start voice', async ($, on) => {
  const { ran, released } = setup(on, { me: 'A' })
  on('command.register', () => ({ value: { command: 'x' } }))
  playHelper(on)
  const submitted: string[] = []
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    return { text: '' } as never
  })
  on('tool.call', () => ({ result: 'spoke', text: 'spoke' }))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'voice' })
  released.length = 0
  await ui.press({ key: 'voice' })
  expect(released).toContainEqual(['voicemode', 'control', 'stop'])
  expect(submitted[0]).toMatch(/Do not call converse/)
  expect((await $.tool.call({ tool: CONVERSE, message: 'hi' })).deny).toMatch(/clicked Stop voice/)
  ran.length = 0
  await $.turn.complete(END)
  expect(ran).toEqual([])

  await ui.press({ key: 'voice' })
  expect((await $.tool.call({ tool: CONVERSE, message: 'hi' })).deny).toBeUndefined()
  await ui.unmount()
})
const conch = (session: string, agent = 'Code') =>
  JSON.stringify({ session_id: session, agent, project_path: '/x/proj' })

test('the Repeat button replays the last reply', async ($, on) => {
  const { released } = setup(on, { me: 'A' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'repeat' })
  expect(released).toEqual([['voicemode', 'control', 'skip-back']])
  await ui.unmount()
})

test('the Repeat button speaks the logged reply when the replay fails', async ($, on) => {
  const day = new Date(1_700_000_000_000).toISOString().slice(0, 10)
  const log = [
    JSON.stringify({ type: 'tts', text: 'old reply' }),
    JSON.stringify({ type: 'stt', text: 'user words' }),
    JSON.stringify({ type: 'tts', text: 'last reply' }),
    'broken line',
    '',
  ].join('\n')
  const { released, clock } = setup(on, {
    me: 'A',
    replayFails: true,
    files: new Map([[`/home/.voicemode/logs/conversations/exchanges_${day}.jsonl`, log]]),
  })
  clock.set?.(1_700_000_000_000)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'repeat' })
  expect(released.at(-1)).toEqual(['voicemode', 'converse', '--skip-stt', '-m', 'last reply'])
  await ui.unmount()
})

test('the Make it visual button submits a prompt', async ($, on) => {
  setup(on, { me: 'A' })
  const sent: string[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'visual' })
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatch(/diagram or other visual/)
  await ui.unmount()
})

test('the owner chip shows the holder name and a press takes the voice channel', async ($, on) => {
  const { ran, released } = setup(on, {
    me: 'A',
    files: new Map([['/home/.voicemode/conch', conch('B', 'Other')]]),
  })
  on('command.register', () => ({ value: { command: 'x' } }))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.find({ type: 'Button', key: 'owner' }))?.text).toMatch(/Other/)
  expect((await ui.find({ type: 'Button', key: 'owner' }))?.text).not.toMatch(/\bB\b/)

  await ui.press({ key: 'owner' })
  expect(released).toContainEqual(['voicemode', 'conch', 'release'])
  expect(ran).toEqual(['voicemode:converse'])
  await ui.unmount()
})

test('the owner chip does nothing when this session holds the channel', async ($, on) => {
  const { ran } = setup(on, { me: 'A', files: new Map([['/home/.voicemode/conch', conch('A')]]) })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.find({ type: 'Button', key: 'owner' }))?.text).toMatch(/this session/)
  await ui.press({ key: 'owner' })
  expect(ran).toEqual([])
  await ui.unmount()
})

test('the owner chip is hidden when no session holds the channel', async ($, on) => {
  setup(on, { me: 'A' })
  const bare = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await bare.find({ type: 'Button', key: 'owner' })).toBeUndefined()
  await bare.unmount()
})

const watchMessages = (on: On) => {
  const toasts: string[] = []
  const logs: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push((e as { text?: string; message?: string }).text ?? (e as { message?: string }).message ?? '')
    return { value: undefined } as never
  })
  on('ui.log', (_, e) => {
    logs.push((e as { text?: string; message?: string }).text ?? (e as { message?: string }).message ?? '')
    return { value: undefined } as never
  })

  return { toasts, logs }
}

const FIX = /VOICEMODE_CONTROL_CHANNEL_ENABLED=true/

test('the Skip button shows a message when the command fails', async ($, on) => {
  const { toasts, logs } = watchMessages(on)
  setup(on, { me: 'A', failing: ['voicemode control skip-forward'] })
  playHelper(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await ui.press({ key: 'skip' })
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/skip/i)
  expect(toasts[0]).toMatch(FIX)
  expect(logs.join('\n')).toMatch(/skip-forward/)
  await ui.unmount()
})

test('the Skip button shows a message when the command cannot start', async ($, on) => {
  const { toasts } = watchMessages(on)
  setup(on, { me: 'A', cannotStart: ['voicemode control skip-forward'] })
  playHelper(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await ui.press({ key: 'skip' })
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(FIX)
  await ui.unmount()
})

test('the Skip button shows no message when the command works', async ($, on) => {
  const { toasts } = watchMessages(on)
  setup(on, { me: 'A' })
  playHelper(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await ui.press({ key: 'skip' })
  expect(toasts).toEqual([])
  await ui.unmount()
})

test('Stop voice shows a message when the stop command fails', async ($, on) => {
  const { toasts, logs } = watchMessages(on)
  setup(on, { me: 'A', failing: ['voicemode control stop'] })
  on('command.register', () => ({ value: { command: 'x' } }))
  playHelper(on)
  on('prompt.submit', () => ({ text: '' }) as never)
  on('tool.call', () => ({ result: 'spoke', text: 'spoke' }))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await ui.press({ key: 'voice' })
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/stop/i)
  expect(toasts[0]).toMatch(FIX)
  expect(logs.join('\n')).toMatch(/control stop/)
  expect((await ui.find({ type: 'Button', key: 'voice' }))?.text).toMatch(/Start voice/)
  await ui.unmount()
})

test('Stop voice shows no message when the stop command works', async ($, on) => {
  const { toasts } = watchMessages(on)
  setup(on, { me: 'A' })
  on('command.register', () => ({ value: { command: 'x' } }))
  playHelper(on)
  on('prompt.submit', () => ({ text: '' }) as never)
  on('tool.call', () => ({ result: 'spoke', text: 'spoke' }))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'voice' })
  await ui.press({ key: 'voice' })
  expect(toasts).toEqual([])
  await ui.unmount()
})

test('Repeat shows a message when the spoken fallback fails', async ($, on) => {
  const day = new Date(1_700_000_000_000).toISOString().slice(0, 10)
  const log = JSON.stringify({ type: 'tts', text: 'secret words of the reply' })
  const { toasts, logs } = watchMessages(on)
  const { clock } = setup(on, {
    me: 'A',
    replayFails: true,
    failing: ['voicemode converse'],
    files: new Map([[`/home/.voicemode/logs/conversations/exchanges_${day}.jsonl`, log]]),
  })
  clock.set?.(1_700_000_000_000)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'repeat' })
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/repeat/i)
  expect(toasts.join(' ') + logs.join(' ')).not.toMatch(/secret words/)
  expect(logs.join('\n')).toMatch(/exit code 1/)
  await ui.unmount()
})

test('Repeat shows a message when the spoken fallback cannot start', async ($, on) => {
  const day = new Date(1_700_000_000_000).toISOString().slice(0, 10)
  const log = JSON.stringify({ type: 'tts', text: 'last reply' })
  const { toasts } = watchMessages(on)
  const { clock } = setup(on, {
    me: 'A',
    replayFails: true,
    cannotStart: ['voicemode converse'],
    files: new Map([[`/home/.voicemode/logs/conversations/exchanges_${day}.jsonl`, log]]),
  })
  clock.set?.(1_700_000_000_000)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'repeat' })
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/repeat/i)
  await ui.unmount()
})

test('the speed buttons show a message when the config file cannot be written', async ($, on) => {
  const { toasts } = watchMessages(on)
  const files = new Map<string, string>([['/home/.voicemode/voicemode.env', 'OTHER=1\n']])
  const { store } = setup(on, { me: 'A', files })
  on('fs.write', () => ({ deny: 'read only' }))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'faster' })
  expect(store.get('speed')).toBe(1.25)
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/voicemode\.env/)
  await ui.unmount()
})

test('the speed buttons show no message when the config file is written', async ($, on) => {
  const { toasts } = watchMessages(on)
  const files = new Map<string, string>([['/home/.voicemode/voicemode.env', 'OTHER=1\n']])
  setup(on, { me: 'A', files })
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'faster' })
  expect(toasts).toEqual([])
  await ui.unmount()
})
