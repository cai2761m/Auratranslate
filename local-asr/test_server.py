import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from engines import EnginePool, aligned_cues, check_cancel, cue, wav_chunks
from server import JobManager, make_server, service_error, validate_request


class ProtocolTests(unittest.TestCase):
    def test_authentication_barriers_have_actionable_errors(self):
        self.assertIn("--cookies-file", service_error(RuntimeError("Sign in to confirm you're not a bot")))

    def test_only_youtube_ids_and_supported_languages(self):
        good = {"videoId": "abcdefghijk", "engine": "qwen3-asr", "language": "zh"}
        self.assertEqual(validate_request(good)["language"], "zh")
        for bad in [{**good, "videoId": "https://evil.test"}, {**good, "engine": "shell"},
                    {**good, "language": "../../"}, {**good, "engine": "parakeet"}, []]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_request(bad)

    def test_alignment_preserves_real_times_and_language_spacing(self):
        stamps = [SimpleNamespace(text="Hello", start_time=1.25, end_time=1.7),
                  SimpleNamespace(text="world", start_time=1.8, end_time=2.2),
                  SimpleNamespace(text="你", start_time=4, end_time=4.2),
                  SimpleNamespace(text="好", start_time=4.2, end_time=4.4)]
        cues = aligned_cues(stamps, 30)
        self.assertEqual([(c["startMs"], c["endMs"], c["sourceText"]) for c in cues],
                         [(31250, 32200, "Hello world"), (34000, 34400, "你好")])
        self.assertIsNone(cue(float("nan"), 1, "bad"))

    def test_audio_chunks_cover_entire_timeline(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.wav"
            with wave.open(str(source), "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                wav.writeframes(b"\x00\x00" * (61 * 16000))
            offsets, frames = [], 0
            for chunk, offset, progress in wav_chunks(source, directory):
                offsets.append(offset)
                with wave.open(str(chunk), "rb") as wav:
                    frames += wav.getnframes()
            self.assertEqual(offsets, [0, 30, 60])
            self.assertEqual(frames, 61 * 16000)
            self.assertEqual(progress, 100)

    def test_optional_model_adapters_keep_chunk_offsets(self):
        with tempfile.TemporaryDirectory() as directory:
            audio = Path(directory) / "source.wav"
            with wave.open(str(audio), "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                wav.writeframes(b"\x00\x00" * (31 * 16000))
            for engine in ["parakeet", "qwen3-asr"]:
                with self.subTest(engine=engine):
                    model = SimpleNamespace(transcribe=lambda *args, **kwargs: [
                        SimpleNamespace(timestamp={"segment": [{"start": 0.1, "end": 0.7, "segment": "Hello."}]},
                            text="Hello", time_stamps=[SimpleNamespace(text="Hello", start_time=0.1, end_time=0.7)])])
                    pool = EnginePool(cache_dir=Path(directory) / "models")
                    with patch.object(pool, "load", return_value=model):
                        cues = pool.transcribe(engine, audio, "en", threading.Event(), lambda *args: None)
                    self.assertEqual([item["startMs"] for item in cues], [100, 30100])
                    self.assertEqual([item["endMs"] for item in cues], [700, 30700])


class JobTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.manager = JobManager(self.temp.name)
        self.ready = patch("server.installed", return_value=True)
        self.ready.start()
        self.download = patch("server.download_audio", return_value=Path(self.temp.name) / "audio.wav")
        self.download.start()
        self.spec = {"videoId": "abcdefghijk", "engine": "faster-whisper", "language": "en"}

    def tearDown(self):
        self.manager.close()
        self.download.stop()
        self.ready.stop()
        # Windows filesystem scanners can briefly retain a just-written cache
        # directory after the worker closes; keep cleanup bounded and strict.
        for attempt in range(3):
            try:
                self.temp.cleanup()
                break
            except OSError as error:
                if getattr(error, "winerror", None) != 145 or attempt == 2:
                    raise
                time.sleep(0.05)

    def finish(self, job):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            result = self.manager.get(job["id"])
            if self.manager.jobs[job["id"]]["finished"]:
                return result
            time.sleep(0.005)
        self.fail("worker did not finish")

    def test_cache_isolated_by_engine_model_language_and_version(self):
        with patch.object(self.manager.pool, "transcribe", return_value=[cue(1, 2, "Hello.")]) as transcribe:
            self.assertEqual(self.finish(self.manager.create(self.spec))["status"], "done")
            self.assertTrue(self.finish(self.manager.create(self.spec))["cached"])
            self.assertEqual(transcribe.call_count, 1)
            for changed in [{"language": "zh"}, {"engine": "qwen3-asr"}, {"cacheVersion": "2"}]:
                result = self.finish(self.manager.create({**self.spec, **changed}))
                self.assertEqual(result["status"], "done")
                self.assertFalse(result.get("cached", False))
            self.manager.pool.models["faster-whisper"] = "tiny"
            self.finish(self.manager.create(self.spec))
            self.assertEqual(transcribe.call_count, 5)

    def test_cancel_drops_results_and_keeps_queue_bounded(self):
        began, release = threading.Event(), threading.Event()

        def transcribe(engine, audio, language, event, report, model_name=None):
            began.set()
            release.wait(3)
            check_cancel(event)
            return [cue(0, 1, "late")]

        with patch.object(self.manager.pool, "transcribe", side_effect=transcribe):
            first = self.manager.create(self.spec)
            self.assertTrue(began.wait(1))
            second = self.manager.create({**self.spec, "videoId": "lmnopqrstuv"})
            self.manager.cancel(first["id"])
            self.manager.cancel(second["id"])
            with self.assertRaises(ValueError):
                self.manager.create(self.spec)
            release.set()
            self.assertEqual(self.finish(first)["status"], "cancelled")
            self.assertEqual(self.finish(second)["status"], "cancelled")
            self.assertEqual(list(self.manager.cache.glob("*.json")), [])

    def test_engine_errors_can_retry(self):
        with patch.object(self.manager.pool, "transcribe", side_effect=RuntimeError("GPU unavailable")):
            failed = self.finish(self.manager.create(self.spec))
            self.assertEqual(failed["status"], "error")
            self.assertIn("GPU unavailable", failed["error"])
        with patch.object(self.manager.pool, "transcribe", return_value=[cue(0, 1, "recovered")]):
            self.assertEqual(self.finish(self.manager.create(self.spec))["status"], "done")


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.manager = JobManager(self.temp.name)
        self.server = make_server(self.manager, "test-local-token-123456", 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.manager.close()
        self.thread.join()
        self.temp.cleanup()

    def request(self, route="/health", headers=None, body=None):
        request = urllib.request.Request(self.base + route, data=body,
            headers={"Authorization": "Bearer test-local-token-123456", **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as error:
            with error:
                return error.code, json.load(error)

    def test_auth_host_origin_validation_and_health(self):
        self.assertEqual(self.request()[1]["service"], "auratranslate-local-asr")
        for headers, expected in [({"Authorization": ""}, 401), ({"Host": "evil.test"}, 403),
                                  ({"Origin": "https://www.youtube.com"}, 403),
                                  ({"Origin": "chrome-extension://test"}, 200)]:
            self.assertEqual(self.request(headers=headers)[0], expected)

    def test_bad_jobs_never_start_work(self):
        self.assertEqual(self.request("/jobs", body=b'{"videoId":"file:///private"}')[0], 400)
        self.assertEqual(self.request("/jobs", body=b"[1]")[0], 400)
        self.assertEqual(self.request("/jobs", body=b"not json")[0], 400)
        self.assertEqual(self.request("/jobs/" + "a" * 32)[0], 404)
        self.assertEqual(len(self.manager.jobs), 0)


if __name__ == "__main__":
    unittest.main()
