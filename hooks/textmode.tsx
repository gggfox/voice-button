import type { Ctx } from './ctx'

export const TEXT_MODE_PROMPT =
  'Text mode is on. Stop voice mode now. Do not call converse again. Reply in text only, until I click Start voice.'

export const TEXT_MODE_DENY =
  'Text mode is on. Do not call converse. Reply in text. The person clicks "Start voice" to return to voice mode.'

type Ui = ReturnType<Ctx['ui']['resolve']>

export const textModeControl = (ui: Ui, isOn: boolean, isText: boolean, enter: () => Promise<void>) => {
  const { Box, Button, Text } = ui

  if (isOn) {
    return (
      <Box key="text-group" alignItems="center">
        <Button key="text" label="⌨ Text mode" hover={{ bold: true }} onPress={enter} />
      </Box>
    )
  }

  return isText ? (
    <Box key="text-group" alignItems="center">
      <Text dimColor>⌨ text mode</Text>
    </Box>
  ) : null
}
