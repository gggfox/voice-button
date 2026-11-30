import type { Ctx } from './ctx'

const ENV_FILE = '.voicemode/voicemode.env'

// Set one variable in the VoiceMode config file. VoiceMode reads the file at server start.
export async function setEnvLine($: Ctx, name: string, value: string | number): Promise<boolean> {
  try {
    const path = `${await $.env.get('HOME')}/${ENV_FILE}`
    const line = `${name}=${value}`
    const text = await $.fs.read(path).catch(() => '')
    const pattern = new RegExp(`^\\s*#?\\s*${name}=.*$`, 'm')
    const next = pattern.test(text) ? text.replace(pattern, line) : `${text.replace(/\n*$/, '\n')}${line}\n`

    await $.fs.write(path, next)

    return true
  } catch {
    return false
  }
}
