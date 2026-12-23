"""Run a real local engine against an audio file; no API or recognition mocks."""
import argparse
import json
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "local-asr"))
from engines import EnginePool

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audio", type=Path)
parser.add_argument("--engine", choices=["faster-whisper", "parakeet", "qwen3-asr"], default="faster-whisper")
parser.add_argument("--whisper-model", default="tiny")
parser.add_argument("--device", default="cpu")
parser.add_argument("--language", default="en")
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--expect", action="append", default=[])
args = parser.parse_args()
pool = EnginePool(args.device, args.whisper_model)
cues = pool.transcribe(args.engine, args.audio, args.language, threading.Event(),
    lambda status, progress, message: print(f"{status}: {progress:.0f}%", flush=True))
text = " ".join(cue["sourceText"] for cue in cues)
for expected in args.expect:
    if expected.casefold() not in text.casefold():
        raise AssertionError(f"Expected {expected!r} in real transcript: {text}")
args.output.parent.mkdir(parents=True, exist_ok=True)
args.output.write_text(json.dumps({"engine": args.engine, "model": pool.models[args.engine], "cues": cues}, ensure_ascii=False, indent=2), "utf-8")
print(json.dumps({"ok": True, "cues": len(cues), "text": text}, ensure_ascii=False))
