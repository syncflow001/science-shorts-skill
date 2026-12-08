# 녹음이나 합성 음성의 방 울림과 잡음을 줄이는 프로그램 (Mac 안에서만 실행, 첫 편에서 고른 '강하게' 설정)
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from df.enhance import enhance, init_df
from nara_wpe.utils import istft, stft
from nara_wpe.wpe import wpe

RATE = 48000
ATTEN_DB = 24  # 잡음을 최대 24dB까지 줄인다. 더 줄이면 숨소리 자음이 뭉개진다.


def read(file: Path) -> np.ndarray:
    """채널을 그대로 둔 48kHz 소리 (샘플, 채널). 정리하면서 커지지 않게 3dB 낮춘다."""
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "in.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(file), "-map", "0:a:0", "-ar", str(RATE),
                        "-af", "volume=-3dB", "-c:a", "pcm_f32le", str(wav)], check=True)
        audio, _ = sf.read(wav, always_2d=True)
    return audio


def dereverb(audio: np.ndarray) -> np.ndarray:
    """WPE로 방 울림을 줄이고 채널을 하나로 합친다. 스테레오 녹음이면 두 채널을 함께 쓴다."""
    spec = stft(audio.T, size=1536, shift=384).transpose(2, 0, 1)
    clean = wpe(spec, taps=10, delay=3, iterations=3, statistics_mode="full").transpose(1, 2, 0)
    return istft(clean, size=1536, shift=384)[:, : audio.shape[0]].mean(0)


def main(out_dir: str, files: list[str]) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    model, state, _ = init_df(log_level="ERROR")
    for name in files:
        voice = torch.from_numpy(dereverb(read(Path(name))).astype(np.float32))[None]
        clean = enhance(model, state, voice, atten_lim_db=ATTEN_DB)[0].numpy()
        target = out / f"{Path(name).stem}.wav"
        sf.write(target, clean, RATE, subtype="PCM_16")
        print(target)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("사용법: clean_voice.py 저장할폴더 소리파일...")
    main(sys.argv[1], sys.argv[2:])
