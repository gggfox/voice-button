import type { Ctx } from './ctx'

export type VoiceStatus = 'listening' | 'speaking' | 'thinking' | 'idle'

const COLORS: Record<VoiceStatus, 'success' | 'permission' | 'warning' | 'inactive'> = {
  listening: 'success',
  speaking: 'permission',
  thinking: 'warning',
  idle: 'inactive',
}

const BY_EVENT: Record<string, VoiceStatus> = {
  TOOL_REQUEST_START: 'thinking',
  CONCH_ACQUIRE: 'thinking',
  TTS_START: 'speaking',
  TTS_PLAYBACK_START: 'speaking',
  TTS_FIRST_AUDIO: 'speaking',
  TTS_PLAYBACK_END: 'listening',
  RECORDING_START: 'listening',
  RECORDING_END: 'thinking',
  STT_START: 'thinking',
  STT_COMPLETE: 'thinking',
  SESSION_END: 'thinking',
  CONCH_RELEASE: 'thinking',
  TOOL_REQUEST_END: 'thinking',
}

const EVENTS_DIR = '.voicemode/logs/events'
const TAIL_BYTES = 8192
export const STATUS_MS = 700

const parseEventType = (line: string): string | undefined => {
  try {
    return (JSON.parse(line) as { event_type?: string }).event_type
  } catch {
    return undefined
  }
}

export const statusFromLog = (text: string): VoiceStatus | undefined => {
  const lines = text.split('\n')

  for (let i = lines.length - 1; i >= 0; i--) {
    const status = BY_EVENT[parseEventType(lines[i] ?? '') ?? '']

    if (status) {
      return status
    }
  }

  return undefined
}

export async function readStatus($: Ctx): Promise<VoiceStatus | undefined> {
  try {
    const dir = `${await $.env.get('HOME')}/${EVENTS_DIR}`
    const names = (await $.fs.list(dir)).map(entry => entry.name).filter(name => name.endsWith('.jsonl'))
    const file = `${dir}/${names.sort().at(-1)}`
    const { size } = await $.fs.stat(file)
    const offset = Math.max(0, size - TAIL_BYTES)

    return statusFromLog(await $.fs.read(file, { offset, length: size - offset }))
  } catch {
    return undefined
  }
}

type Ui = ReturnType<Ctx['ui']['resolve']>

export const statusDot = (ui: Ui, status: VoiceStatus) => {
  const { Box, Text } = ui

  return (
    <Box key="status" alignItems="center" gap="xs" flexShrink={0}>
      <Text color={COLORS[status]}>●</Text>
      <Text color={COLORS[status]}>{status}</Text>
    </Box>
  )
}
