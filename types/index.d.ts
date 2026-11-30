// The state this mod keeps for one session.
export type VoiceButtonState = {
  // True while voice mode is on.
  isOn: boolean
  // Auto-restarts since the last time the person was heard.
  idle: number
  // The speech speed that the person chose. A change makes the bar draw again.
  speed?: number
  // What VoiceMode does now. It follows the VoiceMode event log while voice is on.
  status?: 'listening' | 'speaking' | 'thinking' | 'idle'
  // The language that the person chose. It sets the voice and the speech recognition language.
  lang?: 'en' | 'es'
  // True after the person clicks Text mode. VoiceMode calls are denied until the person starts voice again.
  isText?: boolean
  // True after the person clicks Stop voice. VoiceMode calls are denied until the person starts voice again.
  isStopped?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'voice-button': { voice: VoiceButtonState }
  }
}
