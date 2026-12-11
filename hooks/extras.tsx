import { runVoicemode } from './command'
import type { Ctx } from './ctx'

type Ui = ReturnType<Ctx['ui']['resolve']>

const CONCH_FILE = '.voicemode/conch'
const LOG_DIR = '.voicemode/logs/conversations'

export const VISUAL_PROMPT =
  'Make a diagram or other visual of the topic we discuss now. Show it on screen as a file card or an Artifact. Keep the text short.'

export type Lock = { sessionId: string; name: string }

async function home($: Ctx) {
  return (await $.env.get('HOME')) ?? ''
}

export async function readLock($: Ctx): Promise<Lock | undefined> {
  try {
    const lock = JSON.parse(await $.fs.read(`${await home($)}/${CONCH_FILE}`)) as Record<string, unknown>
    const id = lock.session_id

    if (typeof id !== 'string' || !id) {
      return undefined
    }

    const folder = typeof lock.project_path === 'string' ? lock.project_path.split('/').filter(Boolean).pop() : undefined
    const agent = typeof lock.agent === 'string' && lock.agent ? lock.agent : undefined

    return { sessionId: id, name: agent ?? folder ?? id.slice(0, 8) }
  } catch {
    return undefined
  }
}

export async function lastSpokenText($: Ctx): Promise<string | undefined> {
  try {
    const day = new Date(await $.clock.now()).toISOString().slice(0, 10)
    const lines = (await $.fs.read(`${await home($)}/${LOG_DIR}/exchanges_${day}.jsonl`)).split('\n').reverse()

    for (const line of lines) {
      try {
        const row = JSON.parse(line) as { type?: string; text?: string }

        if (row.type === 'tts' && row.text) {
          return row.text
        }
      } catch {
      }
    }
  } catch {
  }

  return undefined
}

export async function repeatLast($: Ctx) {
  const replay = await $.process.run(['voicemode', 'control', 'skip-back']).catch(() => undefined)

  if (replay?.exitCode === 0) {
    return
  }

  const text = await lastSpokenText($)

  if (text) {
    await runVoicemode(
      $,
      ['voicemode', 'converse', '--skip-stt', '-m', text],
      'converse --skip-stt',
      'Repeat failed. VoiceMode could not speak the reply. Check that VoiceMode runs.',
    )
  } else {
    $.ui.toast('No reply to repeat.')
  }
}

export function askVisual($: Ctx) {
  void $.prompt.submit({ text: VISUAL_PROMPT })
}

export function RepeatButton({ ui, onPress }: { ui: Ui; onPress: () => void }) {
  return (
  <ui.Box key="repeat-group" alignItems="center">
    <ui.Button key="repeat" label="🔁 Repeat" hover={{ bold: true }} onPress={onPress} />
  </ui.Box>
  )
}

export function VisualButton({ ui, onPress }: { ui: Ui; onPress: () => void }) {
  return (
  <ui.Box key="visual-group" alignItems="center">
    <ui.Button key="visual" label="🖼 Visual" hover={{ bold: true }} onPress={onPress} />
  </ui.Box>
  )
}

export function OwnerChip({ ui, lock, mine, onTake }: { ui: Ui; lock: Lock; mine: boolean; onTake: () => void }) {
  return (
  <ui.Box key="owner-group" alignItems="center">
    <ui.Button
      key="owner"
      label={mine ? `🎙 ${lock.name} (this session)` : `🔒 ${lock.name}. Take over`}
      hover={{ bold: true }}
      onPress={mine ? () => {} : onTake}
    />
  </ui.Box>
  )
}
