#!/bin/sh
# Start the barge-in helper.
# Use the VoiceMode tool environment when it has the needed packages.
# If not, let uv install the packages that bargein.py names in its header.
DIR=$(cd "$(dirname "$0")" && pwd)
VM_PY="${VOICEMODE_PYTHON:-$HOME/.local/share/uv/tools/voice-mode/bin/python}"

if [ -x "$VM_PY" ] && "$VM_PY" -c 'import sounddevice, webrtcvad' >/dev/null 2>&1; then
  exec "$VM_PY" "$DIR/bargein.py" "$@"
fi

exec uv run --script "$DIR/bargein.py" "$@"
