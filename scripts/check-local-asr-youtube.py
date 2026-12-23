"""Optional real YouTube download + ASR smoke test; uses no subtitle endpoint."""
import argparse
import json
import sys
import time
from pathlib import Path

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "local-asr"))
from server import JobManager

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("video_id")
parser.add_argument("--model", default="tiny")
args = parser.parse_args()
manager = JobManager(root / ".local-asr-data", device="cpu", whisper_model=args.model)
try:
    job = manager.create({"videoId": args.video_id, "engine": "faster-whisper", "language": "en"})
    deadline, previous = time.monotonic() + 300, None
    while time.monotonic() < deadline:
        job = manager.get(job["id"])
        status = (job["status"], int(job["progress"]) // 10)
        if status != previous:
            print(f"{job['status']}: {job['progress']}%", flush=True)
            previous = status
        if job["status"] == "done":
            output = root / ".local-asr-data/verification/youtube-model.json"
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(json.dumps(job, ensure_ascii=False, indent=2), "utf-8")
            print(json.dumps({"ok": True, "cues": len(job["cues"]), "text": " ".join(cue["sourceText"] for cue in job["cues"])}, ensure_ascii=False))
            break
        if job["status"] in {"error", "cancelled"}:
            raise RuntimeError(job.get("error") or job["message"])
        time.sleep(0.5)
    else:
        manager.cancel(job["id"])
        raise TimeoutError("YouTube smoke test exceeded five minutes")
finally:
    manager.close()
