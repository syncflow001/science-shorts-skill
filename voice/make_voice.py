# 내 목소리 참조 녹음으로 새 한국어 대본을 WAV로 만드는 프로그램 (Mac 안에서만 실행)
import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"  # 이미 받아둔 모델만 쓰고 인터넷에 연결하지 않는다.
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

import mlx.core as mx
import numpy as np
from huggingface_hub import snapshot_download
from mlx_audio.audio_io import write as write_audio
from mlx_audio.tts.utils import load_model

ROOT = Path(__file__).resolve().parent
MODEL = "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit"
REVISION = "e7dd0585652209fa0d7783659aad4e8a324de11c"  # 편마다 목소리가 달라지지 않도록 모델 버전을 고정한다.
LANGUAGE = "korean"  # "ko"는 이 모델이 알아듣지 못하고 조용히 무시한다.
# 분위기마다 고른 내 목소리 참조(wav + 원문 txt). 녹음은 이 컴퓨터에만 두고 Git에 올리지 않는다.
MOODS = ROOT / "reference/moods"


def mood(text: str) -> str:
    """문장 끝 부호로 참조 분위기를 고른다. 질문은 묻는 말투, 느낌표는 신난 말투, 나머지는 차분한 설명."""
    end = text.rstrip()[-1:]
    return "question" if end == "?" else "excited" if end == "!" else "calm"


def read_script(value: str) -> str:
    path = Path(value).expanduser()
    try:
        is_file = path.is_file()
    except OSError:  # 대본이 길면 파일 이름으로 확인할 수 없다.
        is_file = False
    text = path.read_text(encoding="utf-8") if is_file else value
    text = " ".join(text.split())  # 줄바꿈마다 따로 합성하면 말투가 끊긴다.
    if not text:
        sys.exit("대본이 비어 있습니다.")
    return text


def load():
    return load_model(snapshot_download(MODEL, revision=REVISION, local_files_only=True))


def synthesize(model, text: str, seed: int) -> tuple[np.ndarray, int]:
    mx.random.seed(seed)
    # 문장만 주면 모델이 마지막 소리가 잦아들기 전에 멈춰 끝이 툭 끊긴다. 뒤에 " ..."을 붙이면
    # 같은 말을 읽고 소리가 자연스럽게 줄어든 뒤 끝난다(2026-12-03 세 문장으로 확인, 받아쓰기 동일).
    ref = MOODS / mood(text)
    parts = list(model.generate(
        text=f"{text} ...", ref_audio=str(ref.with_suffix(".wav")), ref_text=ref.with_suffix(".txt").read_text(encoding="utf-8").strip(),
        lang_code=LANGUAGE,
    ))
    if not parts:
        sys.exit("음성이 만들어지지 않았습니다.")
    audio = np.concatenate([np.asarray(p.audio, dtype=np.float32).reshape(-1) for p in parts])
    if not np.isfinite(audio).all() or np.abs(audio).max() < 0.01:
        sys.exit("음성이 비어 있거나 잘못됐습니다. --seed 값을 바꿔 다시 해 보세요.")
    return audio, parts[0].sample_rate


def batch(folder: str, seed: int) -> None:
    """표준 입력의 JSON 문장 목록을 문장마다 WAV로 만든다. 쇼츠 프로그램이 부른다."""
    texts = json.load(sys.stdin)
    out = Path(folder).expanduser().resolve()
    out.mkdir(parents=True, exist_ok=True)
    model = load()
    result = []
    for i, text in enumerate(texts):
        audio, rate = synthesize(model, " ".join(text.split()), seed)
        file = out / f"{i + 1:03d}.wav"
        write_audio(str(file), audio, rate)
        result.append({"file": str(file), "duration": len(audio) / rate})
    print(json.dumps(result, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="새 대본을 내 목소리 WAV로 만듭니다.")
    parser.add_argument("script", nargs="?", help="대본 문장 또는 대본이 든 텍스트 파일(.txt)")
    parser.add_argument("output", nargs="?", default="output/voice.wav", help="저장할 WAV (기본: output/voice.wav)")
    parser.add_argument("--seed", type=int, default=7, help="말투가 마음에 들지 않으면 다른 숫자로 바꿔 보세요 (기본: 7)")
    parser.add_argument("--batch", metavar="폴더", help="표준 입력의 JSON 문장 목록을 폴더에 001.wav부터 하나씩 만든다")
    args = parser.parse_args()
    if args.batch:
        return batch(args.batch, args.seed)
    if not args.script:
        parser.error("대본 문장이나 대본 파일을 넣어 주세요.")
    output = Path(args.output).expanduser()
    output = output if output.is_absolute() else ROOT / output
    if output.suffix.lower() != ".wav":
        sys.exit("저장할 파일 이름은 .wav로 끝나야 합니다.")
    text = read_script(args.script)
    output.parent.mkdir(parents=True, exist_ok=True)

    audio, rate = synthesize(load(), text, args.seed)
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / "raw.wav"
        write_audio(str(raw), audio, rate)
        # 쇼츠 음성에 맞는 크기로 맞춘다. 소리가 깨지지 않도록 최대 음량도 제한한다.
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(raw), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
                        "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", str(output)], check=True)
    print(f"완성: {output} ({len(audio) / rate:.2f}초)")


if __name__ == "__main__":
    main()
