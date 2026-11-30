import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { VoiceButtonState } from '../types'

// The slash command to run, without its slash.
const COMMAND = 'voicemode:converse'
// Stop auto-restart after this many restarts with no speech heard.
const MAX_IDLE = 2
// The delay before a restart, in milliseconds.
const RESTART_DELAY_MS = 300

const state = atom({ plugin: 'voice-button', key: 'voice' } as const, {
  isOn: false,
  idle: 0,
} satisfies VoiceButtonState)

// A tool name ends with this text for the VoiceMode tool.
const isTool = (tool: string, name: string) => tool.endsWith(`voicemode__${name}`)

const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value ?? ''))

// The words the person said, from a converse result. Undefined when the person did not speak.
// A speak-only call has no "Voice response:" part, so it does not count as speech.
const heardSpeech = (value: unknown) => {
  const match = /Voice response:\s*([\s\S]*?)\s*\(STT:/i.exec(asText(value))
  const words = match?.[1]?.replace(/\[BLANK_AUDIO\]/gi, '').trim()

  return words ? words : undefined
}

// True when the person asks to stop voice mode.
const asksToStop = (words: string) => /\b(stop|pause|get back to you|talk later)\b/i.test(words)

export const register: Register = on => {
  // A converse call turns voice on. A pause call turns it off.
  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }

    if (isTool(e.tool, 'pause_conversation')) {
      await update($, state, () => ({ isOn: false, idle: 0 }))

      return next(e)
    }

    if (!isTool(e.tool, 'converse')) {
      return next(e)
    }

    await update($, state, s => ({ ...s, isOn: true }))
    const answer = await next(e)

    const words = answer.deny === undefined ? heardSpeech(answer.result ?? answer.text) : undefined

    if (words && asksToStop(words)) {
      // The person asked to stop: no more auto-restart.
      await update($, state, () => ({ isOn: false, idle: 0 }))
    } else if (words) {
      // Speech heard: the loop guard starts again.
      await update($, state, s => ({ ...s, idle: 0 }))
    }

    return answer
  })

  // A prompt that the person types counts as a reply.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'composer') {
      await update($, state, s => ({ ...s, idle: 0 }))
    }

    return next(e)
  })

  // When a main turn ends and voice is on, listen again.
  on('turn.complete', async ($, e, next) => {
    const answer = await next(e)

    if (e.agentId !== undefined || e.reason !== 'answer') {
      // A stop or an error by the person ends voice mode.
      if (e.agentId === undefined && e.isAborted) {
        await update($, state, () => ({ isOn: false, idle: 0 }))
      }

      return answer
    }

    const current = await read($, state)

    if (!current.isOn) {
      return answer
    }

    if (current.idle >= MAX_IDLE) {
      await update($, state, () => ({ isOn: false, idle: 0 }))
      $.ui.toast('Voice mode stopped: no speech heard.')

      return answer
    }

    await update($, state, s => ({ ...s, idle: s.idle + 1 }))
    $.clock.after(RESTART_DELAY_MS, () => {
      $.command.run({ command: COMMAND }).catch(() => {})
    })

    return answer
  })

  // Draw one small row above the prompt.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { isOn } = await read($, state)

    // Hide the row during a survey. Hide it during a turn unless voice is on.
    if (e.props.hasSurvey || (e.props.isWorking && !isOn)) {
      return next(e)
    }

    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box>
        <Button
          key="voice"
          label={isOn ? '⏹ Stop voice' : '🎙 Start voice'}
          onPress={async () => {
            if (isOn) {
              await update($, state, () => ({ isOn: false, idle: 0 }))

              return
            }

            await update($, state, () => ({ isOn: true, idle: 0 }))
            // This runs the command as if the person typed it.
            void $.command.run({ command: COMMAND })
          }}
        />
      </Box>
    )
  })
}
