"""Tests for the barge-in logic. Run: python -m unittest bargein.test_bargein

These tests use no microphone and no VoiceMode server.
Speech samples come from the macOS `say` command. Those tests skip without it.
"""

import array
import json
import math
import os
import random
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bargein  # noqa: E402

try:
    import webrtcvad
except ImportError:  # pragma: no cover
    webrtcvad = None

FB = bargein.FRAME_BYTES
N = bargein.FRAME_SAMPLES


def pcm(samples):
    return array.array("h", [max(-32768, min(32767, int(s))) for s in samples]).tobytes()


def frames(data):
    return [data[i:i + FB] for i in range(0, len(data) - FB + 1, FB)]


def silence(ms):
    return frames(pcm([0] * (bargein.SAMPLE_RATE * ms // 1000)))


def tone(ms, hz=440, amp=12000):
    n = bargein.SAMPLE_RATE * ms // 1000
    return frames(pcm(amp * math.sin(2 * math.pi * hz * i / bargein.SAMPLE_RATE) for i in range(n)))


def noise(ms, amp=8000, seed=1):
    rng = random.Random(seed)
    n = bargein.SAMPLE_RATE * ms // 1000
    return frames(pcm(rng.uniform(-amp, amp) for _ in range(n)))


class AlwaysSpeech:
    def __init__(self, answers=None):
        self.answers = answers

    def is_speech(self, frame, rate):
        return True


class FakeVad:
    """A VAD that returns a scripted list of answers, then False."""

    def __init__(self, answers):
        self.answers = list(answers)

    def is_speech(self, frame, rate):
        return self.answers.pop(0) if self.answers else False


def run(detector, fs):
    for i, f in enumerate(fs):
        if detector.feed(f):
            return i
    return None


class Level(unittest.TestCase):
    def test_silence_is_very_low(self):
        self.assertLess(bargein.rms_dbfs(silence(30)[0]), -100)

    def test_full_scale_tone(self):
        level = bargein.rms_dbfs(tone(30, amp=32767)[0])
        self.assertAlmostEqual(level, -3.0, delta=0.3)


class Detector(unittest.TestCase):
    def test_silence_never_triggers(self):
        d = bargein.SpeechDetector(AlwaysSpeech())
        self.assertIsNone(run(d, silence(2000)))

    def test_loud_speech_triggers_after_300ms(self):
        d = bargein.SpeechDetector(AlwaysSpeech())
        at = run(d, tone(1000))
        self.assertEqual(at, 9)  # the 10th frame, 300 ms

    def test_quiet_audio_is_gated_even_if_vad_says_speech(self):
        d = bargein.SpeechDetector(AlwaysSpeech(), gate_db=-38)
        self.assertIsNone(run(d, tone(1000, amp=100)))  # about -50 dBFS

    def test_short_burst_does_not_trigger(self):
        d = bargein.SpeechDetector(AlwaysSpeech())
        self.assertIsNone(run(d, tone(240) + silence(500) + tone(240)))

    def test_short_gap_keeps_the_run(self):
        # 6 speech, 2 gap (60 ms), 6 speech: the run continues and reaches 10.
        d = bargein.SpeechDetector(FakeVad([True] * 6 + [False] * 2 + [True] * 6))
        self.assertIsNotNone(run(d, tone(30 * 14)))

    def test_long_gap_resets_the_run(self):
        d = bargein.SpeechDetector(FakeVad([True] * 6 + [False] * 4 + [True] * 6))
        self.assertIsNone(run(d, tone(30 * 16)))

    @unittest.skipIf(webrtcvad is None, "webrtcvad is not installed")
    def test_real_vad_ignores_silence_and_steady_tone_is_gated_by_level(self):
        d = bargein.SpeechDetector(webrtcvad.Vad(3))
        self.assertIsNone(run(d, silence(2000)))
        d = bargein.SpeechDetector(webrtcvad.Vad(3))
        self.assertIsNone(run(d, noise(2000, amp=60)))  # quiet noise: gated

    @unittest.skipIf(webrtcvad is None or shutil.which("say") is None,
                     "needs webrtcvad and the macOS say command")
    def test_real_speech_triggers_and_quiet_copy_does_not(self):
        data = synth_speech("Stop. I want to say something else right now, please.")
        d = bargein.SpeechDetector(webrtcvad.Vad(3))
        self.assertIsNotNone(run(d, silence(200) + frames(data)))
        # The same speech at low volume (echo-like) must not trigger.
        quiet = array.array("h")
        quiet.frombytes(data)
        quiet = pcm(s * 0.005 for s in quiet)
        d = bargein.SpeechDetector(webrtcvad.Vad(3))
        self.assertIsNone(run(d, frames(quiet)))


def synth_speech(text):
    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, "s.wav")
        subprocess.run(
            ["say", "-o", wav, "--data-format=LEI16@16000", text],
            check=True, capture_output=True,
        )
        import wave
        with wave.open(wav) as w:
            assert w.getframerate() == 16000 and w.getnchannels() == 1
            return w.readframes(w.getnframes())


def ev(kind):
    return json.dumps({"event_type": kind, "data": {}})


class Tracker(unittest.TestCase):
    def test_playback_start_and_end(self):
        t = bargein.SpeakingTracker()
        t.feed_line(ev("TTS_START"))
        self.assertFalse(t.is_speaking())
        t.feed_line(ev("TTS_PLAYBACK_START"))
        self.assertTrue(t.is_speaking())
        t.feed_line(ev("TTS_PLAYBACK_END"))
        self.assertFalse(t.is_speaking())

    def test_recording_start_ends_speaking(self):
        t = bargein.SpeakingTracker()
        t.feed_line(ev("TTS_PLAYBACK_START"))
        t.feed_line(ev("RECORDING_START"))
        self.assertFalse(t.is_speaking())

    def test_stale_start_is_not_trusted(self):
        t = bargein.SpeakingTracker()
        t.feed_line(ev("TTS_PLAYBACK_START"), now=100.0)
        self.assertTrue(t.is_speaking(now=100.0 + 60))
        self.assertFalse(t.is_speaking(now=100.0 + 500))

    def test_bad_lines_are_ignored(self):
        t = bargein.SpeakingTracker()
        t.feed_line("not json")
        t.feed_line("[]")
        self.assertFalse(t.is_speaking())

    def test_generation_grows_per_utterance(self):
        t = bargein.SpeakingTracker()
        t.feed_line(ev("TTS_PLAYBACK_START"))
        g = t.generation
        t.feed_line(ev("TTS_PLAYBACK_END"))
        t.feed_line(ev("TTS_PLAYBACK_START"))
        self.assertEqual(t.generation, g + 1)


class Tail(unittest.TestCase):
    def test_follow_new_lines_and_new_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            pattern = os.path.join(tmp, "voicemode_events_*.jsonl")
            first = os.path.join(tmp, "voicemode_events_2026-01-01.jsonl")
            with open(first, "w") as f:
                f.write(ev("TTS_PLAYBACK_START") + "\n" + ev("TTS_PLAYBACK_END") + "\n")
            t = bargein.SpeakingTracker()
            tail = bargein.EventTail(t, pattern)
            tail.prime()
            self.assertFalse(t.is_speaking())
            with open(first, "a") as f:
                f.write(ev("TTS_PLAYBACK_START")[:10])  # a partial line
            tail.poll()
            self.assertFalse(t.is_speaking())
            with open(first, "a") as f:
                f.write(ev("TTS_PLAYBACK_START")[10:] + "\n")
            tail.poll()
            self.assertTrue(t.is_speaking())
            # A new day: a newer file starts. Its first line is read.
            time.sleep(0.01)
            second = os.path.join(tmp, "voicemode_events_2026-01-02.jsonl")
            with open(second, "w") as f:
                f.write(ev("CONCH_RELEASE") + "\n")
            os.utime(second, (time.time() + 5, time.time() + 5))
            tail.poll()
            self.assertFalse(t.is_speaking())

    def test_prime_sees_a_speech_in_progress(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "voicemode_events_2026-01-01.jsonl")
            with open(path, "w") as f:
                f.write(ev("TTS_PLAYBACK_START") + "\n")
            t = bargein.SpeakingTracker()
            bargein.EventTail(t, os.path.join(tmp, "voicemode_events_*.jsonl")).prime()
            self.assertTrue(t.is_speaking())


class Socket(unittest.TestCase):
    def test_send_writes_one_json_line(self):
        import socket
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            path = os.path.join(tmp, "c.sock")
            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server.bind(path)
            server.listen(1)
            self.assertTrue(bargein.send_skip_forward(path))
            conn, _ = server.accept()
            self.assertEqual(json.loads(conn.recv(1024)), {"command": "skip_forward"})
            conn.close()
            server.close()

    def test_missing_socket_returns_false(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            self.assertFalse(bargein.send_skip_forward(os.path.join(tmp, "none.sock")))


class Broken(unittest.TestCase):
    def test_broken_on_purpose(self):
        self.assertTrue(False)


if __name__ == "__main__":
    unittest.main()
