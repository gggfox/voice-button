import type { Ctx } from './ctx'

export const CONTROL_FIX =
  'VoiceMode was not speaking, or its control channel is off. To turn the channel on, set VOICEMODE_CONTROL_CHANNEL_ENABLED=true in ~/.voicemode/voicemode.env. Then reconnect VoiceMode with /mcp.'

type Label = 'control stop' | 'control skip-forward' | 'converse --skip-stt'

export async function runVoicemode($: Ctx, argv: string[], label: Label, message: string): Promise<boolean> {
  const result = await $.process.run(argv).catch(() => undefined)

  if (result?.exitCode === 0) {
    return true
  }

  const reason = result ? `exit code ${result.exitCode}` : 'could not start'
  $.ui.log(`VoiceMode command failed: ${label} (${reason}).`, { to: 'debug' })
  $.ui.toast(message)

  return false
}
