"""Loopback-only, authenticated YouTube audio -> timed subtitles service."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import importlib.util
import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from engines import Cancelled, EnginePool, LANGUAGES, MODULES, PARAKEET_LANGUAGES, check_cancel, installed

MAX_DURATION = 3 * 60 * 60
TERMINAL = {"done", "error", "cancelled"}


def service_error(error):
    detail = str(error)
    if "not a bot" in detail.lower() or "sign in to confirm" in detail.lower():
        return "YouTube 要求登录或反机器人验证。请按本地服务说明手动提供授权 Cookie 文件（--cookies-file），再重新识别。"
    if "private video" in detail.lower() or "sign in" in detail.lower():
        return "该视频要求登录或没有访问权限，请使用有权访问的 Cookie 文件启动本地服务。"
    return detail[:1000]


def ffmpeg_path():
    binary = shutil.which("ffmpeg")
    if binary:
        return binary
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError):
        return None


def validate_request(payload):
    if not isinstance(payload, dict) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", str(payload.get("videoId", ""))):
        raise ValueError("仅支持有效的 YouTube 视频 ID。")
    engine, language = payload.get("engine"), payload.get("language", "en")
    if engine not in MODULES or language not in LANGUAGES:
        raise ValueError("识别引擎或源语言无效。")
    if engine == "parakeet" and language not in PARAKEET_LANGUAGES:
        raise ValueError("Parakeet 不支持所选语言；中文、日文或韩文请使用 Qwen3-ASR / Whisper。")
    version = str(payload.get("cacheVersion", "1"))
    if len(version) > 100:
        raise ValueError("缓存版本无效。")
    spec = {"videoId": payload["videoId"], "engine": engine, "language": language, "cacheVersion": version}
    if engine == "faster-whisper" and payload.get("model"):
        if payload["model"] not in {"tiny", "base", "small", "medium", "large-v3", "turbo"}:
            raise ValueError("Whisper 模型无效。")
        spec["model"] = payload["model"]
    return spec


def download_audio(spec, directory, event, report, cookies_file=None):
    import yt_dlp
    binary = ffmpeg_path()
    if not binary:
        raise RuntimeError("未找到 FFmpeg，请安装服务 requirements.txt。")

    def progress(data):
        check_cancel(event)
        total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
        percent = min(99, data.get("downloaded_bytes", 0) / total * 100) if total else 0
        report("downloading", percent, "正在获取视频音频…")

    def match_filter(info, *, incomplete=False):
        check_cancel(event)
        if info.get("is_live") or info.get("live_status") == "is_live":
            return "本地整片转写暂不支持直播，请等待直播结束。"
        if (info.get("duration") or 0) > MAX_DURATION:
            return "视频超过 3 小时，请先分段处理。"
        return None

    options = {"format": f"bestaudio[language^={spec['language']}]/bestaudio/best", "outtmpl": str(Path(directory) / "audio.%(ext)s"),
               "noplaylist": True, "quiet": True, "no_warnings": True, "socket_timeout": 15,
               "retries": 2, "fragment_retries": 2, "max_filesize": 250 * 1024 * 1024,
               "writesubtitles": False, "writeautomaticsub": False, "progress_hooks": [progress],
               "match_filter": match_filter}
    if shutil.which("node"):
        options["js_runtimes"] = {"node": {}}
    if cookies_file:
        options["cookiefile"] = str(cookies_file)
    report("downloading", 0, "正在获取视频音频…")
    with yt_dlp.YoutubeDL(options) as downloader:
        info = downloader.extract_info("https://www.youtube.com/watch?v=" + spec["videoId"], download=True)
        if not info:
            raise RuntimeError("视频不可用，或为直播 / 超过 3 小时的视频。")
        source = Path(downloader.prepare_filename(info))
    check_cancel(event)
    if not source.is_file():
        raise RuntimeError("音频下载未完成，视频可能受到登录或访问限制。")
    audio = Path(directory) / "speech.wav"
    with (Path(directory) / "ffmpeg.log").open("wb") as log:
        process = subprocess.Popen([binary, "-nostdin", "-y", "-i", str(source), "-vn", "-ac", "1",
                                    "-ar", "16000", "-c:a", "pcm_s16le", "-t", str(MAX_DURATION + 1), str(audio)],
                                   stdout=subprocess.DEVNULL, stderr=log,
                                   creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        deadline = time.monotonic() + 600
        try:
            while process.poll() is None:
                check_cancel(event)
                if time.monotonic() > deadline:
                    raise RuntimeError("音频转换超时。")
                event.wait(0.2)
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()
    if process.returncode:
        raise RuntimeError("FFmpeg 音频转换失败，请检查视频音频格式。")
    with wave.open(str(audio), "rb") as wav:
        if wav.getnframes() / wav.getframerate() > MAX_DURATION:
            raise RuntimeError("视频超过 3 小时，请先分段处理。")
    return audio


class JobManager:
    def __init__(self, data_dir, device="auto", whisper_model="large-v3", cookies_file=None):
        self.data_dir = Path(data_dir)
        self.cache = self.data_dir / "transcripts"
        self.cache.mkdir(parents=True, exist_ok=True)
        self.pool = EnginePool(device, whisper_model, self.data_dir / "models")
        self.cookies_file = cookies_file
        self.jobs = {}
        self.lock = threading.RLock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="local-asr")

    def health(self):
        return {"service": "auratranslate-local-asr", "version": 1, "device": self.pool.device,
                "downloaderReady": importlib.util.find_spec("yt_dlp") is not None and bool(ffmpeg_path()),
                "engines": [{"id": key, "model": model, "installed": installed(key)}
                            for key, model in self.pool.models.items()]}

    def create(self, payload):
        spec = validate_request(payload)
        if not installed(spec["engine"]):
            raise ValueError("所选识别引擎尚未安装，请按 local-asr/README.md 安装对应依赖。")
        spec.setdefault("model", self.pool.models[spec["engine"]])
        key = hashlib.sha256(json.dumps({"schema": 1, **spec}, sort_keys=True).encode()).hexdigest()
        with self.lock:
            if sum(not job["finished"] for job in self.jobs.values()) >= 2:
                raise ValueError("本地服务已有两个任务，请等待完成或取消任务。")
            while len(self.jobs) >= 40:
                old = next((key for key, value in self.jobs.items() if value["finished"]), None)
                if old is None:
                    break
                del self.jobs[old]
            job_id = uuid.uuid4().hex
            self.jobs[job_id] = {"id": job_id, "status": "queued", "progress": 0, "message": "正在排队…",
                                 "model": spec["model"], "event": threading.Event(), "spec": spec, "finished": False}
            self.executor.submit(self.run, job_id, key)
            return self.get(job_id)

    def get(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None:
                raise KeyError("识别任务已过期或服务已重启，请重新开始。")
            return {key: value for key, value in job.items() if key not in {"event", "spec", "finished"}}

    def cancel(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None:
                raise KeyError("识别任务不存在。")
            if job["status"] not in TERMINAL:
                job["event"].set()
                job.update(status="cancelled", message="已取消（当前识别片段结束后释放计算资源）。")
            return self.get(job_id)

    def run(self, job_id, key):
        job = self.jobs[job_id]
        event, spec = job["event"], job["spec"]

        def report(status, progress, message):
            check_cancel(event)
            with self.lock:
                job.update(status=status, progress=round(progress, 1), message=message)

        try:
            check_cancel(event)
            cache_file = self.cache / (key + ".json")
            try:
                cached = json.loads(cache_file.read_text("utf-8"))
                if cached.get("spec") == spec and cached.get("cues"):
                    check_cancel(event)
                    with self.lock:
                        job.update(status="done", progress=100, message="已读取本地识别缓存。",
                                   cached=True, cues=cached["cues"])
                    return
            except (OSError, ValueError, AttributeError):
                pass
            with tempfile.TemporaryDirectory(prefix="audio-", dir=self.data_dir) as directory:
                audio = download_audio(spec, directory, event, report, self.cookies_file)
                cues = self.pool.transcribe(spec["engine"], audio, spec["language"], event, report, model_name=spec["model"])
            check_cancel(event)
            temporary = cache_file.with_suffix(".tmp")
            temporary.write_text(json.dumps({"spec": spec, "cues": cues}, ensure_ascii=False), "utf-8")
            temporary.replace(cache_file)
            for old in sorted(self.cache.glob("*.json"), key=lambda item: item.stat().st_mtime, reverse=True)[40:]:
                old.unlink(missing_ok=True)
            with self.lock:
                check_cancel(event)
                job.update(status="done", progress=100, message="识别完成。", cues=cues)
        except Exception as error:
            with self.lock:
                if event.is_set() or isinstance(error, Cancelled):
                    job.update(status="cancelled", message="已取消本地识别。")
                else:
                    job.update(status="error", error=service_error(error), message="识别失败。")
        finally:
            with self.lock:
                job["finished"] = True

    def close(self):
        with self.lock:
            for job in self.jobs.values():
                job["event"].set()
        self.executor.shutdown(wait=True, cancel_futures=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "AuraTranslateLocalASR/1"

    def log_message(self, *_):
        pass  # Do not log Authorization, video IDs or local filesystem paths.

    def respond(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def authorized(self):
        self.connection.settimeout(10)
        # Host validation also prevents DNS rebinding through another hostname.
        if self.headers.get("Host", "") not in {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}:
            self.respond(403, {"error": "仅允许本机连接。"})
            return False
        origin = self.headers.get("Origin", "")
        if origin and not re.match(r"^(chrome-extension|moz-extension)://[^/]+$", origin):
            self.respond(403, {"error": "网页不能直接调用本地识别服务。"})
            return False
        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth.encode(), ("Bearer " + self.server.token).encode()):
            self.respond(401, {"error": "访问令牌不正确。"})
            return False
        return True

    def do_GET(self):
        if not self.authorized():
            return
        route = urlsplit(self.path).path
        if route == "/health":
            self.respond(200, self.server.manager.health())
        elif re.fullmatch(r"/jobs/[a-f0-9]{32}", route):
            try:
                self.respond(200, self.server.manager.get(route.rsplit("/", 1)[1]))
            except KeyError as error:
                self.respond(404, {"error": str(error)})
        else:
            self.respond(404, {"error": "接口不存在。"})

    def do_POST(self):
        if not self.authorized():
            return
        if self.path != "/jobs":
            self.respond(404, {"error": "接口不存在。"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 4096:
                raise ValueError("请求大小无效。")
            payload = json.loads(self.rfile.read(size))
            self.respond(202, self.server.manager.create(payload))
        except (ValueError, UnicodeError) as error:
            self.respond(400, {"error": str(error)})

    def do_DELETE(self):
        if not self.authorized():
            return
        if not re.fullmatch(r"/jobs/[a-f0-9]{32}", self.path):
            self.respond(404, {"error": "接口不存在。"})
            return
        try:
            self.respond(200, self.server.manager.cancel(self.path.rsplit("/", 1)[1]))
        except KeyError as error:
            self.respond(404, {"error": str(error)})


def make_server(manager, token, port=8765):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.manager, server.token = manager, token
    server.daemon_threads = True
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
    parser.add_argument("--whisper-model", default="large-v3")
    parser.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parent.parent / ".local-asr-data")
    parser.add_argument("--cookies-file", type=Path, help="Optional user-exported Netscape cookies; never read browser cookies automatically.")
    args = parser.parse_args()
    args.data_dir.mkdir(parents=True, exist_ok=True)
    token_file = args.data_dir / "token.txt"
    token = os.environ.get("AURATRANSLATE_ASR_TOKEN")
    if not token:
        if token_file.exists():
            token = token_file.read_text("utf-8").strip()
        else:
            token = secrets.token_urlsafe(32)
            token_file.write_text(token, "utf-8")
            token_file.chmod(0o600)
    if not token or len(token) < 16 or "\n" in token or "\r" in token:
        parser.error("访问令牌必须至少 16 个字符且不含换行。")
    manager = JobManager(args.data_dir, args.device, args.whisper_model, args.cookies_file)
    server = make_server(manager, token, args.port)
    print(f"AuraTranslate local ASR: http://127.0.0.1:{server.server_port}", flush=True)
    print(f"Access token (paste into extension settings): {token}", flush=True)
    print("Recognition starts only after clicking Generate local subtitles. Ctrl+C to stop.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        manager.close()


if __name__ == "__main__":
    main()
