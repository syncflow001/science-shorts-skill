# 내 목소리로 내레이션 만들기 (선택)

[Qwen3-TTS](https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit)로 짧은 참조 녹음만 가지고 내 목소리를 복제합니다. 학습(파인튜닝)은 하지 않습니다.
모델을 한 번 받아 두면 그다음부터는 인터넷을 쓰지 않습니다. **녹음은 이 Mac 밖으로 나가지 않으며, `.gitignore`가 `reference/`를 막아 두어 Git에도 올라가지 않습니다.**

## 1. 설치
```sh
cd voice
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.lock.txt
# 모델 받기 (처음 한 번, 약 2GB)
.venv/bin/python -c "from huggingface_hub import snapshot_download as d; d('mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit', revision='e7dd0585652209fa0d7783659aad4e8a324de11c')"
```

잡음·울림 정리(`./shorts ... --clean`)까지 쓰려면 Python 3.11 가상환경을 하나 더 만듭니다.
```sh
python3.11 -m venv .venv-clean
.venv-clean/bin/pip install -r requirements-clean.lock.txt
```

## 2. 참조 녹음 넣기
`voice/reference/moods/`에 분위기별로 녹음과 원문을 짝지어 넣습니다. 대본의 각 문장이 어떤 말투로 읽힐지는 문장 끝 부호로 정합니다.

| 파일 | 쓰는 문장 | 녹음할 내용 |
|---|---|---|
| `calm.wav` + `calm.txt` | 마침표로 끝나는 설명 | 차분하게 설명하는 말 |
| `question.wav` + `question.txt` | `?`로 끝나는 문장 | 궁금해서 묻는 말 |
| `excited.wav` + `excited.txt` | `!`로 끝나는 문장 | 놀라거나 신난 말 |

- 녹음은 하나에 10~20초면 됩니다. 조용한 방에서 입과 마이크 거리를 일정하게 두고 녹음하세요. 아이폰 음성 메모로 녹음해도 됩니다.
- wav로 바꿀 때는 `ffmpeg -i 녹음.m4a -ac 1 -ar 24000 calm.wav`를 쓰세요.
- `.txt`에는 녹음에서 실제로 한 말을 글자 그대로 적습니다. 원문이 녹음과 다르면 복제 품질이 크게 떨어집니다. **wav를 바꾸면 txt도 함께 바꿔야 합니다.**

## 3. 확인
```sh
./make-voice "양파를 썰면 왜 눈물이 날까요?" output/test.wav
```
말투가 마음에 들지 않으면 `--seed 8`처럼 다른 숫자를 붙여 보세요.

`voice/.venv`가 있으면 `./shorts`의 기본 목소리가 복제 목소리로 바뀝니다. 다른 곳에 설치했다면 `SHORTS_VOICE_DIR`로 그 경로를 알려 주세요.

## 쇼츠 프로그램이 부르는 방식
- **문장별 합성:** `echo '["첫 문장.", "둘째 문장."]' | ./make-voice --batch 폴더`를 실행하면 `001.wav`부터 문장마다 파일이 하나씩 생깁니다. 같은 문장과 seed로 합성하면 매번 같은 소리가 나옵니다.
- **문장 끝 처리:** 합성할 때 문장 뒤에 ` ...`을 붙입니다. 붙이지 않으면 끝소리가 잦아들기 전에 툭 끊깁니다.
- **잡음·울림 정리:** `.venv-clean/bin/python clean_voice.py 저장할폴더 파일...`을 실행하면 WPE로 방 울림을 줄이고 DeepFilterNet으로 잡음을 최대 24dB 줄입니다.
