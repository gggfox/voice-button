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

const END = { turnId: 't1', answer: 'ok', reason: 'answer', isAborted: false, durationMs: 1 } as const

// Make a test session: its id, an optional lock file, and a record of the commands that ran.
const setup = (
  on: On,
  options: { me: string; owner?: string; lock?: string },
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
  mock.env(on, { HOME: '/home' })
  const ran: string[] = []
  const released: string[][] = []
  on('session.id', () => ({ value: options.me }))
  on('fs.read', () =>
    options.lock === undefined
      ? { deny: 'no file' }
      : { value: JSON.stringify({ session_id: options.lock }) },
  )
  on('process.run', (_, e) => {
    released.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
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
