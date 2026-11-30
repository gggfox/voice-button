#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["sounddevice", "webrtcvad-wheels"]
# ///
"""Barge-in helper for VoiceMode.

While VoiceMode speaks, this program listens to the microphone.
When it hears about 300 ms of continuous speech above a volume gate,
it sends "skip_forward" to the VoiceMode control socket, one time.
VoiceMode then cuts its speech and starts to listen.

"VoiceMode is speaking" comes from the VoiceMode event log:
  start: TTS_PLAYBACK_START
  end:   TTS_PLAYBACK_END, RECORDING_START, TOOL_REQUEST_END,
         CONCH_RELEASE, SESSION_END
The microphone is open only while VoiceMode speaks.

The VoiceMode server must run with VOICEMODE_CONTROL_CHANNEL_ENABLED=true.
"""

import argparse
import array
import fcntl
import glob
import json
import logging
import logging.handlers
import math
import os
import queue
import signal
import socket
import subprocess
import sys
import time
from datetime import datetime
from typing import Optional

SAMPLE_RATE = 16000  # webrtcvad accepts 8000, 16000, 32000 and 48000 Hz.
FRAME_MS = 30
FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS // 1000
FRAME_BYTES = FRAME_SAMPLES * 2  # 16-bit mono

HOME = os.path.expanduser("~")
BASE_DIR = os.environ.get("VOICEMODE_BASE_DIR", os.path.join(HOME, ".voicemode"))
EVENTS_GLOB = os.path.join(BASE_DIR, "logs", "events", "voicemode_events_*.jsonl")
LOG_FILE = os.path.join(BASE_DIR, "logs", "bargein.log")
LOCK_FILE = os.path.join(BASE_DIR, "bargein.lock")
SOCKET_PATH = os.path.expanduser(
    os.environ.get("VOICEMODE_CONTROL_SOCKET", os.path.join(BASE_DIR, "control.sock"))
)

SPEAK_START = {"TTS_PLAYBACK_START"}
SPEAK_END = {
    "TTS_PLAYBACK_END",
    "RECORDING_START",
    "TOOL_REQUEST_END",
    "CONCH_RELEASE",
    "SESSION_END",
}
# An old "speaking" event with no end event is not trusted after this time.
STALE_SECONDS = 120.0
# The microphone gives start-up noise. Ignore this time after it opens.
WARMUP_MS = 250

log = logging.getLogger("bargein")


def rms_dbfs(frame: bytes) -> float:
    """Return the RMS level of a 16-bit mono frame in dBFS (0 is full scale)."""
    samples = array.array("h")
    samples.frombytes(frame)
    if not samples:
        return -120.0
    square_sum = sum(s * s for s in samples)
    rms = math.sqrt(square_sum / len(samples))
    if rms < 1.0:
        return -120.0
    return 20.0 * math.log10(rms / 32768.0)


class SpeechDetector:
    """Find a run of continuous speech in a stream of 30 ms frames.

    A frame counts as speech when the VAD says speech AND its level is at or
    above the gate. The gate ignores quiet echo and TTS bleed.
    A short gap (hangover) does not break the run.
    """

    def __init__(self, vad, gate_db=-38.0, min_speech_ms=300, max_gap_ms=90):
        self.vad = vad
        self.gate_db = gate_db
        self.min_speech_frames = max(1, min_speech_ms // FRAME_MS)
        self.max_gap_frames = max_gap_ms // FRAME_MS
        self.reset()

    def reset(self) -> None:
        self.speech_frames = 0
        self.gap_frames = 0

    def is_speech(self, frame: bytes) -> bool:
        if rms_dbfs(frame) < self.gate_db:
            return False
        return bool(self.vad.is_speech(frame, SAMPLE_RATE))

    def feed(self, frame: bytes) -> bool:
        """Feed one frame. Return True when the run is long enough."""
        if self.is_speech(frame):
            self.speech_frames += 1
            self.gap_frames = 0
            return self.speech_frames >= self.min_speech_frames
        if self.speech_frames:
            self.gap_frames += 1
            if self.gap_frames > self.max_gap_frames:
                self.reset()
        return False


class SpeakingTracker:
    """Track "VoiceMode is speaking" from event log lines."""

    def __init__(self):
        self.speaking = False
        self.since = 0.0  # monotonic time of the last start event
        self.generation = 0  # grows at each new start event

    def feed_line(self, line: str, now: Optional[float] = None) -> None:
        try:
            event = json.loads(line)
            kind = event.get("event_type")
        except (ValueError, AttributeError):
            return
        now = time.monotonic() if now is None else now
        if kind in SPEAK_START:
            self.speaking = True
            self.since = now
            self.generation += 1
        elif kind in SPEAK_END:
            self.speaking = False

    def is_speaking(self, now: Optional[float] = None) -> bool:
        now = time.monotonic() if now is None else now
        return self.speaking and (now - self.since) < STALE_SECONDS


class EventTail:
    """Follow the newest VoiceMode event log file and feed a tracker."""

    def __init__(self, tracker: SpeakingTracker, pattern: str = EVENTS_GLOB):
        self.tracker = tracker
        self.pattern = pattern
        self.path: Optional[str] = None
        self.offset = 0
        self.partial = b""

    def _newest(self) -> Optional[str]:
        files = glob.glob(self.pattern)
        if not files:
            return None
        return max(files, key=os.path.getmtime)

    def prime(self) -> None:
        """Read the end of the newest file to learn the state at start."""
        path = self._newest()
        if path is None:
            return
        self.path = path
        size = os.path.getsize(path)
        start = max(0, size - 32768)
        with open(path, "rb") as handle:
            handle.seek(start)
            data = handle.read()
        self.offset = size
        lines = data.split(b"\n")
        if start:
            lines = lines[1:]  # The first line may be cut.
        age = time.time() - os.path.getmtime(path)
        for raw in lines:
            self.tracker.feed_line(raw.decode("utf-8", "replace"))
        if age > STALE_SECONDS:
            self.tracker.speaking = False

    def poll(self) -> None:
        path = self._newest()
        if path is None:
            return
        if path != self.path:
            self.path = path
            self.offset = 0
            self.partial = b""
        try:
            size = os.path.getsize(path)
            if size < self.offset:
                self.offset = 0
                self.partial = b""
            if size == self.offset:
                return
            with open(path, "rb") as handle:
                handle.seek(self.offset)
                data = handle.read(size - self.offset)
        except OSError:
            return
        self.offset += len(data)
        data = self.partial + data
        *lines, self.partial = data.split(b"\n")
        for raw in lines:
            self.tracker.feed_line(raw.decode("utf-8", "replace"))


def send_skip_forward(socket_path: str = SOCKET_PATH) -> bool:
    """Send skip_forward to the control socket. Return True when it was sent.

    This is the same JSON line that `voicemode control skip-forward` sends.
    Fall back to the CLI if the socket write fails for an unusual reason.
    """
    line = (json.dumps({"command": "skip_forward"}) + "\n").encode("utf-8")
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(1.0)
            client.connect(socket_path)
            client.sendall(line)
        return True
    except FileNotFoundError:
        log.warning(
            "no control socket at %s. Set VOICEMODE_CONTROL_CHANNEL_ENABLED=true "
            "and reconnect the VoiceMode server.",
            socket_path,
        )
        return False
    except OSError as error:
        log.warning("socket send failed (%s). Try the CLI.", error)
    try:
        result = subprocess.run(
            ["voicemode", "control", "skip-forward"],
            capture_output=True,
            timeout=5,
        )
        return result.returncode == 0
    except (OSError, subprocess.SubprocessError) as error:
        log.warning("CLI send failed: %s", error)
        return False


def take_lock(timeout: float = 6.0):
    """Hold an exclusive lock so only one helper runs. Return the file or None."""
    os.makedirs(os.path.dirname(LOCK_FILE), exist_ok=True)
    handle = open(LOCK_FILE, "a+")
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return handle
        except OSError:
            if time.monotonic() >= deadline:
                handle.close()
                return None
            time.sleep(0.2)


def setup_logging(verbose: bool) -> None:
    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(
        LOG_FILE, maxBytes=200_000, backupCount=1
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(handler)
    log.setLevel(logging.DEBUG if verbose else logging.INFO)


class Helper:
    def __init__(self, args):
        import webrtcvad  # Imported late so the tests can use fake VADs.

        self.args = args
        self.stop = False
        self.tracker = SpeakingTracker()
        self.tail = EventTail(self.tracker)
        self.detector = SpeechDetector(
            webrtcvad.Vad(args.aggressiveness),
            gate_db=args.gate_db,
            min_speech_ms=args.min_speech_ms,
        )
        self.frames: "queue.SimpleQueue[bytes]" = queue.SimpleQueue()
        self.parent = os.getppid()
        self.last_beat = 0.0

    def request_stop(self, *_):
        self.stop = True

    def beat(self) -> None:
        """Write one line each second. It lets the parent end this process."""
        now = time.monotonic()
        if now - self.last_beat < 1.0:
            return
        self.last_beat = now
        try:
            print("tick", flush=True)
        except (BrokenPipeError, OSError):
            self.stop = True

    def open_stream(self):
        import sounddevice as sd

        def callback(indata, frames, time_info, status):
            self.frames.put(bytes(indata))

        stream = sd.RawInputStream(
            samplerate=SAMPLE_RATE,
            channels=1,
            dtype="int16",
            blocksize=FRAME_SAMPLES,
            callback=callback,
        )
        stream.start()
        return stream

    def listen_while_speaking(self) -> None:
        """Open the microphone and watch for speech until VoiceMode stops."""
        generation = self.tracker.generation
        try:
            stream = self.open_stream()
        except Exception as error:  # PortAudio gives many error types.
            log.error("cannot open the microphone: %s", error)
            print("mic-error", flush=True)
            time.sleep(2.0)
            return
        log.info("speaking: microphone open")
        opened = time.monotonic()
        self.detector.reset()
        fired = False
        peak = -120.0
        try:
            while not self.stop:
                self.beat()
                self.tail.poll()
                if not self.tracker.is_speaking() or self.tracker.generation != generation:
                    break
                try:
                    frame = self.frames.get(timeout=0.05)
                except queue.Empty:
                    continue
                if (time.monotonic() - opened) * 1000 < WARMUP_MS:
                    continue
                if len(frame) != FRAME_BYTES:
                    continue
                peak = max(peak, rms_dbfs(frame))
                if self.detector.feed(frame):
                    # Read the log one more time. The speech may have ended.
                    self.tail.poll()
                    if self.tracker.is_speaking():
                        ok = send_skip_forward()
                        log.info("barge-in: skip_forward sent=%s level=%.1f dBFS", ok, peak)
                    fired = True
                    break
        finally:
            stream.stop()
            stream.close()
            while not self.frames.empty():
                self.frames.get_nowait()
            log.info("microphone closed (peak %.1f dBFS)", peak)
        # After a trigger, wait here until this utterance ends.
        while not self.stop and fired and self.tracker.is_speaking() \
                and self.tracker.generation == generation:
            self.beat()
            self.tail.poll()
            time.sleep(0.1)

    def run(self) -> int:
        signal.signal(signal.SIGTERM, self.request_stop)
        signal.signal(signal.SIGINT, self.request_stop)
        self.tail.prime()
        log.info(
            "started pid=%s gate=%.1f dBFS min_speech=%d ms",
            os.getpid(), self.args.gate_db, self.args.min_speech_ms,
        )
        print("ready", flush=True)
        while not self.stop:
            if os.getppid() != self.parent:
                log.info("parent ended: exit")
                break
            self.beat()
            self.tail.poll()
            if self.tracker.is_speaking():
                self.listen_while_speaking()
            else:
                time.sleep(0.05)
        log.info("stopped")
        return 0


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="VoiceMode barge-in helper")
    parser.add_argument(
        "--gate-db", type=float,
        default=float(os.environ.get("BARGEIN_GATE_DB", "-38")),
        help="minimum level in dBFS for a speech frame (default -38)",
    )
    parser.add_argument(
        "--min-speech-ms", type=int,
        default=int(os.environ.get("BARGEIN_MIN_SPEECH_MS", "300")),
        help="continuous speech needed to trigger (default 300)",
    )
    parser.add_argument(
        "--aggressiveness", type=int, choices=range(4),
        default=int(os.environ.get("BARGEIN_VAD", "3")),
        help="WebRTC VAD aggressiveness 0-3 (default 3)",
    )
    parser.add_argument("--verbose", action="store_true")
    return parser.parse_args(argv)


def main() -> int:
    args = parse_args()
    setup_logging(args.verbose)
    lock = take_lock()
    if lock is None:
        log.error("another barge-in helper runs: exit")
        return 1
    try:
        return Helper(args).run()
    finally:
        lock.close()


if __name__ == "__main__":
    sys.exit(main())
