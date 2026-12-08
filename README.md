# 과학 쇼츠 제작기 (science-shorts-skill)

주제 한 줄만 넣으면 한국어 과학 쇼츠 한 편이 나옵니다.

```sh
./shorts "양파를 썰면 왜 눈물이 날까?"
```

**근거 조사 → 대본 → 사실 확인 → 내레이션 → 3D 장면 제작 → 화면 검수 → MP4 출력 → 완성본 검사**를 차례로 이어서 처리합니다. 결과물은 1080×1920, 40~90초(최대 3분) 영상이고 한국어 내레이션과 한글 자막이 들어갑니다.
조사·대본·장면 코드는 [Claude Code](https://claude.com/claude-code)가 쓰고, 나머지는 모두 이 Mac 안에서 처리합니다.

AI 에이전트(Claude Code 등)에게 맡기려면 [`skills/science-shorts/SKILL.md`](skills/science-shorts/SKILL.md)를 스킬로 설치하세요. 설치하면 "이 주제로 쇼츠 만들어 줘" 한마디로 제작, 검수, 업로드 대기열 등록까지 같은 방식으로 진행합니다.

> English: a macOS pipeline that turns one Korean science question into a narrated, captioned 3D YouTube Short (research → script → fact-check → TTS → three.js scenes → QA → MP4). An agent skill is in `skills/science-shorts/`.

## 영상 한 편이 만들어지는 방식
- **도입:** 제목 질문을 첫 말로 그대로 묻습니다. 화면에서는 시청자가 "나"라고 느낄 사람이 그 상황을 겪고, 질문이 끝나면 화면 가운데에 큰 "?"가 뜹니다.
- **시험:** 두 가지를 나란히 비교하는 3D 재현 장면입니다. 화면에 "실험 재현 그래픽"이라고 표시합니다.
- **원리:** 모식도로 이유를 설명합니다.
- **소리:** 배경음과 효과음은 코드로 직접 합성하므로 외부 음원을 쓰지 않습니다. 음량은 -14 LUFS에 맞춥니다.

## 준비물
- Apple Silicon Mac (macOS의 음성 합성, OCR, AAC 인코더를 씁니다)
- Node.js 22 이상, Xcode Command Line Tools (`xcode-select --install`), ffmpeg (`brew install ffmpeg`)
- Claude Code와 Claude 구독 로그인 (`claude auth login`). API 키로는 돌지 않습니다(아래 '비용과 안전' 참고).
- 목소리는 둘 중 하나를 씁니다.
  - **macOS Yuna 음성:** 설치만 하면 됩니다. 시스템 설정 → 손쉬운 사용 → 읽기 및 말하기 → 시스템 음성에서 한국어 Yuna(가능하면 고음질)를 받으세요.
  - **내 목소리 복제(선택):** [`voice/README.md`](voice/README.md)를 따라 설치하면 그때부터 기본 목소리가 됩니다.

## 설치 (처음 한 번)
```sh
git clone https://github.com/syncflow001/science-shorts-skill.git
cd science-shorts-skill
npm install
npm run setup   # 렌더링용 Chromium 설치
npm test
```

## AI 에이전트에게 맡기기
**Claude Code:** 스킬을 연결한 뒤 저장소 폴더에서 `claude`를 열고 "양파 주제로 쇼츠 만들어 줘"라고 말하면 됩니다.
```sh
mkdir -p ~/.claude/skills && ln -s "$PWD/skills/science-shorts" ~/.claude/skills/science-shorts
```
**다른 에이전트(Codex 등):** 저장소의 `AGENTS.md`가 같은 스킬 문서를 가리킵니다. 저장소 폴더에서 에이전트를 열기만 하면 됩니다.

에이전트는 스킬 문서에 적힌 순서대로 진행합니다.
1. 주제를 고릅니다.
2. 영상을 만듭니다.
3. 도입부(제목 질문, 사람, 가운데 "?")를 눈으로 확인하고, 어긋났으면 고칩니다.
4. 제목과 설명을 씁니다.
5. 업로드 미리보기를 만듭니다.

실제 업로드는 사람이 확인한 뒤에만 합니다.

## 실행
```sh
./shorts "양파를 썰면 왜 눈물이 날까?"
```
한 편에 Claude 구독 사용량을 꽤 쓰고 시간은 한 시간 안팎 걸립니다.

| 옵션 | 설명 |
|---|---|
| `--source URL` | 먼저 읽을 참고자료. 없으면 프로그램이 직접 찾습니다 |
| `--voice clone\|yuna` | `clone`은 복제한 내 목소리, `yuna`는 macOS Yuna 음성. 기본값은 `voice/`를 설치했으면 clone, 아니면 yuna입니다 |
| `--out 경로.mp4` | 저장할 파일. 기본값은 `output/final.mp4`이며 **이미 있으면 덮어씁니다** |
| `--model 모델명` | 사용할 Claude 모델. 기본값은 `claude-opus-5-5` |
| `--resume runs/폴더` | 멈춘 작업을 이어서 합니다. 끝난 대본과 화면은 다시 만들지 않습니다 |

### 다 만든 영상의 목소리만 바꾸기
작업 폴더에 있는 대본과 화면은 그대로 두고 목소리만 바꿉니다. Claude는 부르지 않습니다.
```sh
./shorts --resume runs/<작업폴더> --clean                                  # 잡음과 방 울림 정리 (voice/ 설치 필요)
./shorts --resume runs/<작업폴더> --narration 녹음.m4a --lines 대사.txt    # 직접 녹음한 목소리로 바꾸기
./shorts --resume runs/<작업폴더> --voice yuna                             # 다른 목소리로 바꾸기
```
- **녹음:** m4a, qta, wav 모두 됩니다. 문장마다 1초쯤 쉬어 주세요. 가장 긴 쉼 자리에서 문장을 나눕니다.
- **대사 파일:** 실제로 읽은 문장을 한 줄에 하나씩 적고, 개수는 대본과 같아야 합니다. 앞뒤를 띄운 ` / `가 자막을 끊는 자리이고, `#`으로 시작하는 줄은 무시합니다.
- 결과는 새 작업 폴더와 `output/<원래 이름>-<바꾼 내용>.mp4`에 저장합니다. 원래 작업 폴더와 완성본은 건드리지 않습니다.

### 대본이나 장면을 손봐서 다시 만들기
`runs/<작업폴더>/script.json`(대사)이나 `runs/<작업폴더>/scene/scene.mjs`(장면 코드)를 고친 뒤 `./shorts --resume runs/<작업폴더>`를 실행합니다. 음성, 렌더링, 검사를 다시 하며 몇 분이면 끝납니다.

## 결과물
- `output/final.mp4`: 자막이 들어간 완성본
- `output/final.srt`: 업로드용 자막 파일
- `output/final.report.json`: 출처, 사실 확인 결과, 남은 화면 의견, 사용 모델, 소요 시간, 완성본 검사 결과
- `runs/<날짜-주제>/`: 대본, 장면 코드, 검수 이미지, 로그

## 완성본 검사
저장된 MP4를 다시 열어 아래 8가지를 잽니다. 하나라도 통과하지 못하면 `--out` 위치에 저장하지 않고 이유를 알려줍니다.
1. 규격: 1080×1920 H.264 30fps
2. 소리 규격: AAC 48kHz 스테레오
3. 길이: 30~180초
4. 영상과 소리의 길이 차이
5. 자막 글자 (macOS OCR로 읽어 대본과 비교)
6. 자막이 말보다 먼저 나오지 않는지
7. 내레이션과 소리 시차
8. 음량: -16~-12.5 LUFS, 최대 -0.5dBTP

## YouTube 업로드 (선택)
업로드는 반드시 미리보기를 거칩니다. `--confirm`을 붙이거나 '올려'를 입력하기 전에는 올리지 않습니다.
1. Google Cloud에서 프로젝트를 만들고 **YouTube Data API v3**를 켭니다.
2. OAuth 동의 화면을 만들고 본인 계정을 테스트 사용자로 넣습니다. 테스트 모드에서는 로그인이 7일마다 풀립니다. 계속 쓰려면 앱을 프로덕션으로 바꾸세요.
3. OAuth 클라이언트 ID를 **데스크톱 앱** 유형으로 만들어 JSON을 받고 `~/.config/science-shorts/client_secret.json`에 저장합니다. 이 파일은 저장소에 넣지 마세요.
4. 올릴 채널 핸들을 알려줍니다. `export SHORTS_CHANNEL=@내채널`. 로그인한 채널이 이 핸들과 다르면 올리지 않습니다.

```sh
./shorts upload runs/<작업폴더> --privacy public --at "2026-12-09 16:30"   # 미리보기만, upload.json 생성
# runs/<작업폴더>/upload.json의 title·description을 고친 뒤 다시 실행하면 미리보기가 새로 고쳐집니다
./shorts upload runs/<작업폴더> --confirm                                   # 실제로 올리기 (예약 공개)
./shorts upload runs/<작업폴더> --now                                       # 예약해 둔 영상을 지금 공개
```

### 휴대폰으로 확인하고 승인하기 (선택)
`node src/review.mjs`를 실행하면 127.0.0.1:8790에 검토 페이지가 열립니다. 이 페이지에는 미리보기(upload.json)를 만든 영상이 모입니다. 페이지에서 고를 수 있는 것은 아래 세 가지입니다.
- **승인:** 예약 시각 전이면 예약 공개로 올리고, 이미 지났으면 바로 공개합니다.
- **지금 바로 공개:** 예약을 기다리지 않고 바로 공개합니다.
- **보류:** 이유를 적어 남깁니다.

휴대폰에서 보려면 [Tailscale](https://tailscale.com)을 켜고 `tailscale serve --bg --https=8443 http://127.0.0.1:8790`를 실행하세요. 내 tailnet 기기에서만 열립니다. 인터넷 전체에 여는 `funnel`은 쓰지 마세요. 업로드 버튼이 있는 페이지라 누구나 열 수 있게 되면 위험합니다.

## 비용과 안전
- Claude를 부를 때 API 키와 클라우드 과금 환경변수를 지우고, 구독 로그인이 아니면 시작하지 않습니다. 초과 과금 신호가 오면 그 자리에서 멈춥니다.
- 프로그램이 부르는 Claude에게는 명령 실행 도구를 주지 않습니다. 장면 코드를 쓰는 세션은 해당 작업 폴더 안의 파일만 고칠 수 있습니다.
- 장면 코드는 샌드박스를 켠 Chromium에서 실행합니다. 화면 제작에 필요한 파일만 읽을 수 있고 외부 네트워크는 막혀 있습니다.
- 사실 확인도 AI가 합니다. 공개하기 전에 `report.json`의 출처와 남은 의견을 한 번 읽어 보세요.

## 폴더 구성
| 경로 | 하는 일 |
|---|---|
| `src/script.mjs` | 조사, 대본, 대본 검사, 사실 확인 |
| `src/voice.*`, `src/recording.mjs`, `src/timeline.mjs` | 음성 합성, 녹음 나누기, 단어 시각과 자막 타임라인 |
| `src/visual.mjs`, `web/` | Claude가 쓴 three.js·Canvas 장면 실행, 화면 검수 |
| `src/audio.mjs`, `src/encode.mjs` | 배경음·효과음 합성, 음량 맞춤, MP4 출력 |
| `src/qa.mjs` | 완성본 검사 |
| `src/youtube.mjs`, `src/review.mjs` | YouTube 업로드, 휴대폰 검토 페이지 |
| `voice/` | 내 목소리 복제·잡음 정리 도구 (선택) |
| `skills/science-shorts/` | AI 에이전트용 스킬 |

## 라이선스
MIT
