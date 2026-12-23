"""Lazy, optional local ASR engines. The HTTP service itself uses only stdlib."""
from __future__ import annotations

import gc
import importlib.util
import math
import os
import re
import wave
from pathlib import Path

MODELS = {
    "parakeet": "nvidia/parakeet-tdt-0.6b-v3",
    "qwen3-asr": "Qwen/Qwen3-ASR-1.7B",
    "faster-whisper": "large-v3",
}
MODULES = {"parakeet": "nemo", "qwen3-asr": "qwen_asr", "faster-whisper": "faster_whisper"}
LANGUAGES = {"en": "English", "zh": "Chinese", "ja": "Japanese", "ko": "Korean",
             "de": "German", "fr": "French", "es": "Spanish"}
PARAKEET_LANGUAGES = {"en", "de", "fr", "es"}


class Cancelled(Exception):
    pass


def check_cancel(event):
    if event.is_set():
        raise Cancelled("任务已取消")


def installed(engine):
    try:
        return importlib.util.find_spec(MODULES[engine]) is not None
    except (ImportError, ValueError):
        return False


def cue(start, end, text):
    """Engine times are seconds; the extension protocol is milliseconds."""
    start, end = float(start), float(end)
    text = re.sub(r"\s+", " ", str(text)).strip()
    if not text or not math.isfinite(start) or not math.isfinite(end) or start < 0 or end <= start:
        return None
    return {"startMs": round(start * 1000), "endMs": max(round(start * 1000) + 1, round(end * 1000)),
            "sourceText": text}


def aligned_cues(stamps, offset=0):
    """Group aligned words/characters without inventing uniform timestamps."""
    output, text, start, end = [], "", None, 0.0
    for item in stamps:
        word, left, right = str(item.text).strip(), float(item.start_time), float(item.end_time)
        if not word or not math.isfinite(left) or not math.isfinite(right) or left < 0 or right <= left:
            continue
        if text and (left - end > 0.8 or right - start > 7 or len(text) + len(word) > 110):
            output.append(cue(start + offset, end + offset, text))
            text, start = "", None
        if start is None:
            start = left
        separator = " " if text and text[-1].isascii() and word[0].isascii() and word[0].isalnum() else ""
        text += separator + word
        end = right
    if text:
        output.append(cue(start + offset, end + offset, text))
    return [item for item in output if item]


def wav_chunks(audio, directory, seconds=30):
    # Bound memory on long lectures and check cancellation between chunks.
    with wave.open(str(audio), "rb") as source:
        rate = source.getframerate()
        frames = source.getnframes()
        size = seconds * rate
        for position in range(0, frames, size):
            chunk = Path(directory) / "chunk.wav"
            with wave.open(str(chunk), "wb") as target:
                target.setparams(source.getparams())
                target.writeframes(source.readframes(size))
            yield chunk, position / rate, min(frames, position + size) / frames * 100


class EnginePool:
    """One worker calls this pool; switching models releases the old model."""
    def __init__(self, device="auto", whisper_model="large-v3", cache_dir=None):
        self.device = device
        self.cache_dir = Path(cache_dir) if cache_dir else Path(__file__).resolve().parent.parent / ".local-asr-data" / "models"
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        # Scope caches to this service process, including installations with an
        # inaccessible system-wide HF cache. No global environment is changed.
        os.environ["HF_HOME"] = str(self.cache_dir / "huggingface")
        os.environ["HF_HUB_CACHE"] = str(self.cache_dir / "huggingface" / "hub")
        os.environ["NEMO_CACHE_DIR"] = str(self.cache_dir / "nemo")
        os.environ["TORCH_HOME"] = str(self.cache_dir / "torch")
        self.models = {**MODELS, "faster-whisper": whisper_model}
        self.engine = None
        self.model = None
        self.model_name = None

    def load(self, engine, model_name=None):
        model_name = model_name or self.models[engine]
        if self.engine == engine and self.model_name == model_name:
            return self.model
        self.model = None
        self.engine = None
        gc.collect()
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except ImportError:
            pass
        if engine == "faster-whisper":
            from faster_whisper import WhisperModel
            # CTranslate2 auto selects a supported device. CPU int8 is portable.
            self.model = WhisperModel(model_name, device=self.device,
                                      compute_type="int8" if self.device == "cpu" else "default",
                                      download_root=str(self.cache_dir / "whisper"))
        else:
            import torch
            device = ("cuda" if torch.cuda.is_available() else "cpu") if self.device == "auto" else self.device
            if engine == "parakeet":
                import nemo.collections.asr as nemo_asr
                self.model = nemo_asr.models.ASRModel.from_pretrained(model_name=model_name)
                self.model.to(device)
                self.model.eval()
            elif engine == "qwen3-asr":
                from qwen_asr import Qwen3ASRModel
                dtype = torch.float16 if device == "cuda" else torch.float32
                self.model = Qwen3ASRModel.from_pretrained(
                    model_name, device_map=device, dtype=dtype, cache_dir=str(self.cache_dir / "huggingface" / "hub"), max_inference_batch_size=1,
                    max_new_tokens=1024, forced_aligner="Qwen/Qwen3-ForcedAligner-0.6B",
                    forced_aligner_kwargs={"device_map": device, "dtype": dtype,
                                           "cache_dir": str(self.cache_dir / "huggingface" / "hub")})
            else:
                raise ValueError("不支持的识别引擎")
        self.engine = engine
        self.model_name = model_name
        return self.model

    def transcribe(self, engine, audio, language, event, report, model_name=None):
        check_cancel(event)
        report("loading", 0, "正在加载识别模型（首次使用会下载模型）…")
        model = self.load(engine, model_name)
        check_cancel(event)
        report("transcribing", 0, "正在本地识别音频…")
        result = []
        if engine == "faster-whisper":
            import numpy as np
            # The downloader already normalizes to PCM. Feeding samples avoids
            # redundant decoding and PyAV API differences between releases.
            with wave.open(str(audio), "rb") as wav:
                if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
                    raise RuntimeError("Whisper 输入必须是单声道 16kHz PCM16 WAV。")
                samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
            segments, info = model.transcribe(samples, language=language, beam_size=5,
                                              vad_filter=True, word_timestamps=False)
            for segment in segments:
                check_cancel(event)
                item = cue(segment.start, segment.end, segment.text)
                if item:
                    result.append(item)
                report("transcribing", min(99, segment.end / max(info.duration, 1) * 100), "正在本地识别音频…")
        else:
            for chunk, offset, progress in wav_chunks(audio, Path(audio).parent):
                check_cancel(event)
                if engine == "parakeet":
                    outputs = model.transcribe([str(chunk)], timestamps=True)
                    for stamp in outputs[0].timestamp.get("segment", []):
                        item = cue(offset + stamp["start"], offset + stamp["end"], stamp["segment"])
                        if item:
                            result.append(item)
                else:
                    outputs = model.transcribe(audio=str(chunk), language=LANGUAGES[language], return_time_stamps=True)
                    for output in outputs:
                        if output.text.strip() and output.time_stamps is None:
                            raise RuntimeError("Qwen 没有返回对齐时间戳，请检查 ForcedAligner 安装。")
                        result.extend(aligned_cues(output.time_stamps or [], offset))
                report("transcribing", progress, "正在本地识别音频…")
        check_cancel(event)
        result.sort(key=lambda item: item["startMs"])
        if not result:
            raise RuntimeError("没有识别到语音，请检查源语言、音轨或换一个识别引擎。")
        for index, item in enumerate(result):
            item["id"] = f"asr:{index}"
        return result
