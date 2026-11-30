# voice-button

A Claude Code mod. It adds one button above the prompt. The button starts a VoiceMode conversation.

## Requirements

This mod needs the VoiceMode plugin. Install VoiceMode first. The mod runs the command `/voicemode:converse`.

## Install

Type this line at the prompt of a terminal session:

```
/plugin install voice-button --marketplace gggfox/voice-button
```

1. Answer `y` to add the marketplace.
2. Choose a scope.

In the desktop app, `/plugin` does not run. Use this procedure:

1. Click + next to the prompt box.
2. Click Plugins, then Add marketplace.
3. Enter `gggfox/voice-button`.
4. Click Add plugin.

## Use

1. Click "🎙 Start voice". The mod runs `/voicemode:converse`.
2. Speak. When a turn ends, the mod runs the command again, so Claude keeps listening.
3. Click "⏹ Stop voice" to stop.

## Take over from another session

Only one session uses the microphone. When you click "🎙 Start voice" in session B while session A runs voice mode, session B takes over.

1. Session B writes its session id as the voice owner in the shared store.
2. Session B clears the VoiceMode lock file `~/.voicemode/conch` when another session holds it.
3. Session A checks the owner every 2 seconds and when a turn ends. Session A turns voice off and does not restart.
4. Session A denies each new `converse` call until you click "Start voice" in session A.

A `converse` call that already listens in session A ends by itself at its own timeout. The mod cannot stop it earlier.

## Rules

- Voice mode turns off when the VoiceMode `pause_conversation` tool runs.
- Voice mode turns off when you interrupt a turn.
- Voice mode turns off after two restarts with no speech heard.
- The mod does not restart for subagent turns.

## License

MIT
