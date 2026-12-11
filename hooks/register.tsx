import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { VoiceButtonState } from '../types'
import { CONTROL_FIX, runVoicemode } from './command'
import type { Ctx } from './ctx'
import { setEnvLine } from './envfile'
import { type Lang, langSwitch, readLang, withVoice, writeLang } from './language'
import { STATUS_MS, readStatus, statusDot } from './status'
import { STOP_DENY, STOP_PROMPT } from './stop'
import { TEXT_MODE_DENY, TEXT_MODE_PROMPT, textModeControl } from './textmode'
import { OwnerChip, RepeatButton, VisualButton, askVisual, readLock, repeatLast } from './extras'

// The slash command to run, without its slash.
const COMMAND = 'voicemode:converse'
// Stop auto-restart after this many restarts with no speech heard.
const MAX_IDLE = 2
// The delay before a restart, in milliseconds.
const RESTART_DELAY_MS = 300

// The shared store key for the voice owner. All sessions read this key.
const OWNER_KEY = 'owner'
// How often a session checks if another session took over, in milliseconds.
const WATCH_MS = 2000
// The VoiceMode lock file, relative to the home folder.
const CONCH_FILE = '.voicemode/conch'

// To turn barge-in off, set the environment variable VOICE_BUTTON_BARGEIN to 0, off or false.
// The barge-in helper, relative to the plugin folder.
const BARGEIN_SCRIPT = 'bargein/run.sh'

// Speech speed. VoiceMode accepts 0.25 to 4.0. One press moves the speed by one step.
const SPEED_MIN = 0.25
const SPEED_MAX = 4
const SPEED_STEP = 0.25
const SPEED_KEY = 'speed'
// VoiceMode reads this variable at server start. The mod also sends the speed on each converse call.
const SPEED_VAR = 'VOICEMODE_TTS_SPEED'

type Owner = { sessionId: string; at: number }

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

// The session that owns the voice channel now. Undefined when nobody owns it.
const readOwner = async ($: Ctx): Promise<Owner | undefined> => {
  const value = (await $.store.get(OWNER_KEY)) as Owner | undefined

  return value && typeof value.sessionId === 'string' ? value : undefined
}

// True when another session owns the voice channel.
const isTaken = async ($: Ctx) => {
  const owner = await readOwner($)

  return owner !== undefined && owner.sessionId !== (await $.session.id())
}

// Make this session the owner of the voice channel.
const claim = async ($: Ctx) => {
  await $.store.set(OWNER_KEY, { sessionId: await $.session.id(), at: await $.clock.now() })
}

// Give up ownership. Only the owner can do this.
const unclaim = async ($: Ctx) => {
  const owner = await readOwner($)

  if (owner?.sessionId === (await $.session.id())) {
    await $.store.delete(OWNER_KEY)
  }
}

// Clamp a speed to the VoiceMode range. Round to the step size.
const clampSpeed = (value: number) =>
  Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(value / SPEED_STEP) * SPEED_STEP))

// The speed that the person chose. Undefined when the person chose none.
const readSpeed = async ($: Ctx): Promise<number | undefined> => {
  const value = await $.store.get(SPEED_KEY)

  return typeof value === 'number' && Number.isFinite(value) ? clampSpeed(value) : undefined
}

// Save the speed for all sessions. Write it to the VoiceMode config file for the next server start.
const writeSpeed = async ($: Ctx, speed: number) => {
  await $.store.set(SPEED_KEY, speed)
  await update($, state, s => ({ ...s, speed }))

  if (!(await setEnvLine($, SPEED_VAR, speed))) {
    $.ui.log('VoiceMode config file not written: speed.', { to: 'debug' })
    $.ui.toast('Speed changed for this session. VoiceMode could not save it to ~/.voicemode/voicemode.env.')
  }
}

// Clear the VoiceMode lock when another Claude session holds it.
// This does not kill any process. A lock with no session id stays as it is.
const freeFloor = async ($: Ctx) => {
  try {
    const home = await $.env.get('HOME')
    const lock = JSON.parse(await $.fs.read(`${home}/${CONCH_FILE}`)) as { session_id?: unknown }

    if (typeof lock.session_id === 'string' && lock.session_id !== (await $.session.id())) {
      await $.process.run(['voicemode', 'conch', 'release'])
    }
  } catch {
    // No lock file, or no readable lock. There is nothing to clear.
  }
}

// The barge-in helper of this session. At most one helper runs in a session.
// The helper also takes a lock file, so only one helper runs on the computer.
let helper: { stop: () => void } | undefined

// Stop the helper. The helper ends at once on SIGTERM.
const stopHelper = () => {
  helper?.stop()
  helper = undefined
}

// Start the helper. It listens to the microphone only while VoiceMode speaks.
// A failure here never stops voice mode: barge-in is an extra feature.
const startHelper = async ($: Ctx) => {
  if (helper) {
    return
  }

  try {
    const setting = ((await $.env.get('VOICE_BUTTON_BARGEIN')) ?? '').toLowerCase()

    if (['0', 'off', 'false', 'no'].includes(setting)) {
      return
    }

    const root = (await $.process.hookEnv()).CLAUDE_PLUGIN_ROOT

    if (!root) {
      return
    }

    const child = $.process.spawn({ argv: ['sh', `${root}/${BARGEIN_SCRIPT}`] })
    let isStopped = false

    // A second call to start can come while the first one awaits: keep the first helper.
    if (helper) {
      void child.return(undefined as never).catch(() => {})

      return
    }

    helper = {
      stop: () => {
        isStopped = true
        void child.return(undefined as never).catch(() => {})
      },
    }
    const mine = helper

    // The helper writes one line each second. Each line lets a stop take effect at once.
    void (async () => {
      try {
        for await (const piece of child) {
          if (isStopped) {
            break
          }

          if (piece.text.includes('mic-error')) {
            $.ui.log('Barge-in: cannot open the microphone.', { to: 'debug' })
          }
        }
      } catch {
        // The helper could not start or it ended. Voice mode goes on without it.
      } finally {
        if (helper === mine) {
          helper = undefined
        }
      }
    })()
  } catch {
    // No helper: voice mode goes on without barge-in.
  }
}

// The timer that watches the owner. One timer for each session.
let watch: { cancel: () => void } | undefined

let statusTimer: { cancel: () => void } | undefined

const stopWatch = () => {
  watch?.cancel()
  watch = undefined
  statusTimer?.cancel()
  statusTimer = undefined
  stopHelper()
}

// Turn voice off in this session. The owner also gives up the voice channel.
const turnOff = async ($: Ctx) => {
  stopWatch()
  await update($, state, s => ({ ...s, isOn: false, idle: 0, status: 'idle' as const }))
  await unclaim($)
}

// Check the owner each period. If another session took over, turn voice off here.
const startWatch = ($: Ctx) => {
  void startHelper($)

  statusTimer ??= $.clock.every(STATUS_MS, async () => {
    const status = await readStatus($)

    if (status && status !== (await read($, state)).status) {
      await update($, state, s => ({ ...s, status }))
    }
  })

  if (watch) {
    return
  }

  watch = $.clock.every(WATCH_MS, async () => {
    if (await isTaken($)) {
      stopWatch()
      await update($, state, s => ({ ...s, isOn: false, idle: 0, status: 'idle' as const }))
      $.ui.toast('Voice mode stopped: another session took the voice channel.')
    }
  })
}

const stopVoice = async ($: Ctx) => {
  await update($, state, s => ({ ...s, isStopped: true }))
  await turnOff($)
  await runVoicemode(
    $,
    ['voicemode', 'control', 'stop'],
    'control stop',
    `Stop voice did not cut the speech. ${CONTROL_FIX}`,
  )
  void $.prompt.submit({ text: STOP_PROMPT }).catch(() => {})
}

const takeOver = async ($: Ctx) => {
  await claim($)
  await freeFloor($)
  await update($, state, s => ({ ...s, isOn: true, idle: 0, isText: false, isStopped: false, status: 'thinking' as const }))
  startWatch($)
  void $.command.run({ command: COMMAND })
}

export const register: Register = on => {
  // The session ends: stop the helper.
  on('session.end', async ($, e, next) => {
    stopWatch()

    return next(e)
  })

  // A converse call turns voice on. A pause call turns it off.
  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }

    if (isTool(e.tool, 'pause_conversation')) {
      await turnOff($)

      return next(e)
    }

    if (!isTool(e.tool, 'converse')) {
      return next(e)
    }

    const current = await read($, state)

    if (current.isStopped) {
      return { deny: STOP_DENY }
    }

    if (current.isText) {
      return { deny: TEXT_MODE_DENY }
    }

    e = withVoice(e, await readLang($))

    // Add the chosen speed when the call has no speed of its own.
    const chosen = await readSpeed($)

    if (chosen !== undefined && (e as Record<string, unknown>).speed === undefined) {
      e = { ...e, speed: chosen } as typeof e
    }

    if (await isTaken($)) {
      // Another session owns the voice channel. This session must not use the microphone.
      await update($, state, s => ({ ...s, isOn: false, idle: 0, status: 'idle' as const }))
      stopWatch()

      return {
        deny: 'Voice mode stopped: another session took the voice channel. Click "Start voice" in this session to take it back.',
      }
    }

    // A converse call with no owner makes this session the owner.
    await claim($)
    await update($, state, s => ({ ...s, isOn: true }))
    startWatch($)
    const answer = await next(e)

    const words = answer.deny === undefined ? heardSpeech(answer.result ?? answer.text) : undefined

    if (words && asksToStop(words)) {
      // The person asked to stop: no more auto-restart.
      await turnOff($)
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
        await turnOff($)
      }

      return answer
    }

    const current = await read($, state)

    if (!current.isOn) {
      return answer
    }

    if (await isTaken($)) {
      // Another session took over: do not restart.
      await update($, state, s => ({ ...s, isOn: false, idle: 0, status: 'idle' as const }))
      stopWatch()

      return answer
    }

    if (current.idle >= MAX_IDLE) {
      await turnOff($)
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
    const current = await read($, state)
    const isOn = current.isOn && !(await isTaken($))
    const speed = (await readSpeed($)) ?? 1
    const lang = (await readLang($)) ?? 'en'

    // Hide the row only during a survey. Keep it during a turn, so that Start voice stays available after Stop voice.
    if (e.props.hasSurvey) {
      return next(e)
    }

    const ui = $.ui.resolve(e)
    const { Box, Button } = ui
    const lock = await readLock($)
    const me = await $.session.id()

    return (
      <Box key="bar" alignItems="center" flexWrap="wrap" columnGap="sm" rowGap="xs" paddingX="sm">
        {statusDot($.ui.resolve(e), isOn ? (current.status ?? 'thinking') : 'idle')}
        <Box key="voice-group" alignItems="center">
          <Button
            key="voice"
            variant={isOn ? 'secondary' : 'primary'}
            hover={{ bold: true }}
            label={isOn ? '⏹ Stop voice' : '🎙 Start voice'}
            onPress={async () => {
              if (isOn) {
                await stopVoice($)

                return
              }

              // Take over: this session becomes the owner and gets the voice channel.
              await takeOver($)
            }}
          />
        </Box>
        <Box
          key="speed-group"
          alignItems="center"
          gap={0}
          borderStyle="round"
          borderColor="promptBorder"
          hover={{ borderColor: 'suggestion' }}
        >
          <Button
            key="slower"
            label="−"
            hover={{ bold: true }}
            onPress={async () => writeSpeed($, clampSpeed(((await readSpeed($)) ?? 1) - SPEED_STEP))}
          />
          <Button key="speed" label={`${speed}x`} hover={{ bold: true }} onPress={async () => writeSpeed($, 1)} />
          <Button
            key="faster"
            label="+"
            hover={{ bold: true }}
            onPress={async () => writeSpeed($, clampSpeed(((await readSpeed($)) ?? 1) + SPEED_STEP))}
          />
        </Box>
        {langSwitch($.ui.resolve(e), lang, async code => {
          await writeLang($, code as Lang, async chosen => {
            await update($, state, s => ({ ...s, lang: chosen }))
          })
        })}
        {isOn && (
          <Box key="skip-group" alignItems="center">
            <Button
              key="skip"
              label="⏭ Skip"
              hover={{ bold: true }}
              onPress={async () => {
                // Cut the speech now. VoiceMode starts to listen. This is the manual barge-in.
                await runVoicemode(
                  $,
                  ['voicemode', 'control', 'skip-forward'],
                  'control skip-forward',
                  `Skip did not cut the speech. ${CONTROL_FIX}`,
                )
              }}
            />
          </Box>
        )}
        {textModeControl($.ui.resolve(e), isOn, current.isText === true, async () => {
          await turnOff($)
          await update($, state, s => ({ ...s, isText: true }))
          void $.prompt.submit({ text: TEXT_MODE_PROMPT })
        })}
        <RepeatButton ui={ui} onPress={() => repeatLast($)} />
        <VisualButton ui={ui} onPress={() => askVisual($)} />
        {lock && (
          <OwnerChip
            ui={ui}
            lock={lock}
            mine={lock.sessionId === me}
            onTake={() => takeOver($)}
          />
        )}
      </Box>
    )
  })
}
