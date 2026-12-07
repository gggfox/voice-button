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

## Barge-in (interrupt by voice)

VoiceMode has no barge-in of its own. You must wait until a message ends. This mod adds it.

How it works:

1. When voice mode is on, the mod starts a helper program: `bargein/bargein.py`.
2. The helper reads the VoiceMode event log, `~/.voicemode/logs/events/`. It knows that VoiceMode speaks between the events `TTS_PLAYBACK_START` and `TTS_PLAYBACK_END`.
3. Only while VoiceMode speaks, the helper opens the default microphone (16 kHz, mono).
4. The helper checks each 30 ms frame with a WebRTC voice activity detector (VAD). The frame must also pass a volume gate of -38 dBFS. The gate ignores quiet echo.
5. After 300 ms of continuous speech, the helper sends `skip_forward` to `~/.voicemode/control.sock`. This is the same command as `voicemode control skip-forward`.
6. VoiceMode cuts its speech and starts to listen. The helper sends one command for each message, then waits for the next message.

Only one helper runs on the computer. The helper takes the lock file `~/.voicemode/bargein.lock`. It stops when voice turns off, when another session takes the voice channel, when the session ends, and when the parent process ends. It writes a log to `~/.voicemode/logs/bargein.log`.

### Set up

1. Add this line to `~/.voicemode/voicemode.env`:

   ```
   VOICEMODE_CONTROL_CHANNEL_ENABLED=true
   ```

2. Reconnect the VoiceMode server (`/mcp`) or restart the session. The server reads the setting only at start.
3. The helper needs the Python packages `sounddevice` and `webrtcvad`. The VoiceMode tool environment already has them, and the mod uses it. If it does not, `bargein/run.sh` runs `uv run --script`, and `uv` installs the packages at the first start.
4. Allow microphone access to your terminal or to Claude when macOS asks.

### Skip button

While voice is on, the row shows a "⏭ Skip" button. It runs `voicemode control skip-forward`. Use it when automatic barge-in does not work. During a listen turn, it ends your recording early.

### Limits

- Echo: with speakers, the microphone hears VoiceMode. The helper can then cut the speech by mistake. Use headphones. If you must use speakers, raise the gate: `BARGEIN_GATE_DB=-30`.
- Bluetooth: a Bluetooth headset (for example AirPods) gives a low-quality microphone. The first words can be lost, and the sound can change when the microphone opens.
- The helper needs the event log. If VoiceMode changes the log, barge-in stops. The Skip button still works.
- Your words that start the barge-in can be cut from the next recording. Speak again if VoiceMode misses them.

### Settings

Set these environment variables before you start Claude Code.

| Variable | Default | Meaning |
| --- | --- | --- |
| `VOICE_BUTTON_BARGEIN` | on | Set to `0`, `off` or `false` to turn barge-in off. |
| `BARGEIN_GATE_DB` | `-38` | Minimum level of a speech frame, in dBFS. |
| `BARGEIN_MIN_SPEECH_MS` | `300` | Continuous speech needed to trigger. |
| `BARGEIN_VAD` | `3` | VAD aggressiveness, 0 to 3. |

### How to turn it off

1. Set `VOICE_BUTTON_BARGEIN=off` and restart Claude Code. The mod does not start the helper.
2. Or remove `VOICEMODE_CONTROL_CHANNEL_ENABLED=true` from `~/.voicemode/voicemode.env` and reconnect VoiceMode.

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
- The barge-in helper stops in each of these cases.

## Tests

The repo has two test suites. Each suite has its own command.

| Suite | Files | Runs in CI |
| --- | --- | --- |
| Python | `bargein/test_bargein.py` | Yes (`.github/workflows/test.yml`) |
| TypeScript | `hooks/register.test.tsx` | No. See "Why TypeScript is not in CI". |

The tests use no microphone and no VoiceMode server.

### Python tests

Prerequisite: Python 3.10 or newer. The file `bargein/bargein.py` sets this minimum in its `requires-python` header. The tests use only the standard library.

1. Go to the folder of the repo.
2. Run this command:

   ```
   python3 -I -m unittest discover -s bargein -v
   ```

The result is `OK`. Without extra packages, 19 tests run and 2 skip.

The 2 tests skip for these reasons:

| Test | Skip reason |
| --- | --- |
| `test_real_vad_ignores_silence_and_steady_tone_is_gated_by_level` | The package `webrtcvad` is not installed. |
| `test_real_speech_triggers_and_quiet_copy_does_not` | It needs `webrtcvad` and the macOS `say` command. |

To run the first test, install the package before you run the command: `python3 -m pip install webrtcvad-wheels==2.0.14.post1`. This is the package that the script header of `bargein/bargein.py` names. CI installs it. The second test needs macOS, so it skips on the CI runner (Linux). It runs on a Mac with the package installed.

### TypeScript tests

The file `hooks/register.test.tsx` imports its kit from `claude-code/testing`. The `claude` command provides this kit. No `package.json` or npm package has it.

Prerequisite: the Claude Code CLI (`claude`). The command `claude plugin test` runs the tests. This check used version 2.1.332.

1. Go to the folder of the repo.
2. Run this command:

   ```
   claude plugin test .
   ```

The command runs each `*.test.ts` and `*.test.tsx` file in a child process. It exits with 1 when a test fails.

Checked on a clean clone, with an empty home folder and no login: all tests of `hooks/register.test.tsx` pass.

### Type check (`tsc`)

`tsconfig.json` extends `./.claude-plugin/types/tsconfig.json`. The `.gitignore` file ignores that folder, so a clone does not have it.

Claude Code writes the folder. It writes `.claude-plugin/types/` (a `tsconfig.json` and the types for `claude-code`, `claude-code-tools` and `claude-code-mcp`) beside the mod each time a session loads the mod from a local folder that you own. The first line of each file names the Claude Code version that wrote it. The commands `claude plugin test .` and `claude plugin validate .` do not write it. TypeScript 5.4 or newer reads these files.

Without the folder, `tsc -p .` fails with `TS5083: Cannot read file '.claude-plugin/types/tsconfig.json'`.

To type check on your computer:

1. Load the mod in a Claude Code session from a local folder, so Claude Code writes the types.
2. Run `npx -p typescript@5.9 tsc -p .`.

### Why TypeScript is not in CI

CI does not run the TypeScript suite and does not run `tsc`. The reasons:

- The tests need the `claude` CLI. The repo does not state a CLI version.
- The type check needs files that only a Claude Code session writes. They are not in the repo.

CI must not fake these. A follow-up issue tracks them.

## License

MIT

## Speech speed

The bar shows three speed controls: "−", the speed (for example "1.5x"), and "+".

1. Press "−" or "+" to change the speed by 0.25. The range is 0.25 to 4.0.
2. Press the speed label to reset it to 1x.
3. The mod adds the speed to each `converse` call that has no `speed` of its own. No restart is needed.
4. The mod also writes `VOICEMODE_TTS_SPEED` to `~/.voicemode/voicemode.env`. VoiceMode reads it at the next server start.

## Status dot

The bar shows a dot and one word at the left. The mod reads the last event in `~/.voicemode/logs/events/`.

| Word | Theme color | When |
| --- | --- | --- |
| listening | success | VoiceMode records your voice |
| speaking | permission | VoiceMode plays speech |
| thinking | warning | Speech heard, or the agent works |
| idle | inactive | Voice is off |

The event log has one stream for the computer. If another session uses VoiceMode, the dot shows that state.

## Language switch

The bar shows "EN" and "ES". The choice stays for all sessions.

| Choice | TTS voice | Speech recognition |
| --- | --- | --- |
| EN | `af_bella` | `en` |
| ES | `ef_dora` | `es` |

1. The mod sets `voice` on each `converse` call. This applies at once.
2. The mod writes `VOICEMODE_WHISPER_LANGUAGE` to `~/.voicemode/voicemode.env`. VoiceMode has no setting for each call, so this applies after the VoiceMode server restarts (`/mcp`).
3. Before you choose a language, the mod does not change the voice or the recognition language.

## Text mode

While voice is on, the bar shows "⌨ Text mode". Stop voice and Text mode are different.

| Button | What it does |
| --- | --- |
| Stop voice | Stops the automatic listen loop. The agent can still call `converse`, and that turns voice on again. |
| Text mode | Does what Stop voice does. It also denies each `converse` call and tells the agent to reply in text. |

Click "🎙 Start voice" to leave Text mode.
## Repeat, voice owner, and make it visual

The bar has three more controls.

1. "🔁 Repeat" speaks the last reply again. It runs `voicemode control skip-back`. If that fails, it speaks the last `tts` text from `~/.voicemode/logs/conversations`.
2. The owner chip shows the name of the session that holds the VoiceMode lock (`~/.voicemode/conch`). Press it to take the voice channel for this session. The chip is hidden when no session holds the lock.
3. "🖼 Visual" sends a prompt to this session. The prompt asks for a diagram or visual of the current topic, shown as a file card or an Artifact.

### Limits

- The owner chip reads the lock file when the bar draws. It can be out of date until the next redraw.
- The fallback for Repeat reads only the log of today.
