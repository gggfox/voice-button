import type { Ctx } from './ctx'
import { setEnvLine } from './envfile'

export type Lang = 'en' | 'es'

export const LANGS: Record<Lang, { label: string; voice: string }> = {
  en: { label: 'EN', voice: 'af_bella' },
  es: { label: 'ES', voice: 'ef_dora' },
}

const LANG_KEY = 'lang'
// VoiceMode reads this variable at server start. It has no option for each call.
const STT_VAR = 'VOICEMODE_WHISPER_LANGUAGE'

export async function readLang($: Ctx): Promise<Lang | undefined> {
  const value = await $.store.get(LANG_KEY)

  return value === 'en' || value === 'es' ? value : undefined
}

export async function writeLang(
  $: Ctx,
  lang: Lang,
  onChange: (lang: Lang) => Promise<void>,
) {
  await $.store.set(LANG_KEY, lang)
  await onChange(lang)
  const isSaved = await setEnvLine($, STT_VAR, lang)

  $.ui.toast(
    isSaved
      ? `Language: ${LANGS[lang].label}. The voice changes now. Speech recognition changes after the VoiceMode server restarts.`
      : `Language: ${LANGS[lang].label}. The voice changes now. The config file is not writable.`,
  )
}

export const withVoice = <T extends object>(call: T, lang: Lang | undefined): T =>
  lang === undefined ? call : ({ ...call, voice: LANGS[lang].voice } as T)

type Ui = ReturnType<Ctx['ui']['resolve']>

export const langSwitch = (ui: Ui, lang: Lang, pick: (lang: Lang) => Promise<void>) => {
  const { Box, Button } = ui

  return (
    <Box
      key="lang-group"
      alignItems="center"
      gap={0}
      borderStyle="round"
      borderColor="promptBorder"
      hover={{ borderColor: 'suggestion' }}
    >
      {(Object.keys(LANGS) as Lang[]).map(code => (
        <Button
          key={`lang-${code}`}
          variant={lang === code ? 'primary' : undefined}
          label={LANGS[code].label}
          hover={{ bold: true }}
          onPress={() => pick(code)}
        />
      ))}
    </Box>
  )
}
