// The state this mod keeps for one session.
export type VoiceButtonState = {
  // True while voice mode is on.
  isOn: boolean
  // Auto-restarts since the last time the person was heard.
  idle: number
  // The speech speed that the person chose. A change makes the bar draw again.
  speed?: number
}

declare module 'claude-code' {
  interface PluginState {
    'voice-button': { voice: VoiceButtonState }
  }
}
