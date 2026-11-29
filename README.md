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

## Rules

- Voice mode turns off when the VoiceMode `pause_conversation` tool runs.
- Voice mode turns off when you interrupt a turn.
- Voice mode turns off after two restarts with no speech heard.
- The mod does not restart for subagent turns.

## License

MIT
