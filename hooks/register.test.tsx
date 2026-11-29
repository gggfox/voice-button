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

test('start, auto-restart after a turn, and stop', async ($, on) => {
  const clock = mock.clock(on)
  const ran: string[] = []
  on('command.register', () => ({ value: { command: 'x' } }))
  on('command.run', (_, e) => {
    ran.push(e.command)
    return { text: '' }
  })
  on('turn.complete', () => ({ text: '' }))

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
  const clock = mock.clock(on)
  const ran: string[] = []
  on('command.run', (_, e) => {
    ran.push(e.command)
    return { text: '' }
  })
  on('turn.complete', () => ({ text: '' }))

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
