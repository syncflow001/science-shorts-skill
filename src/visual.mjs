// 주제 전용 장면 코드를 만들고 자동 검사와 화면 검수를 거쳐 완성하는 모듈
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SFX_TYPES } from './audio.mjs';
import { checkText, inspect, openStage } from './stage.mjs';
import { FPS, H, ROOT, W, log, run } from './util.mjs';

const MAX_REVIEWS = 4;
const MAX_FIXES = 5; // 화면 검수 한 번 전에 자동 검사 문제를 고칠 수 있는 횟수
const STEP = 0.25;
const SHEET = { columns: 4, rows: 2 };

const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'issues'],
  properties: {
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['severity', 'time', 'problem', 'fix'],
        properties: { severity: { type: 'string', enum: ['blocker', 'major', 'minor'] }, time: { type: 'string' }, problem: { type: 'string' }, fix: { type: 'string' } },
      },
    },
  },
};

const BUILDER = `너는 제품 광고와 과학 다큐의 매크로 촬영을 좋아하는 모션 그래픽 감독이자 three.js 전문가다.
작업 폴더의 scene.mjs만 쓰고 고친다. 화면이 실제로 어떻게 보이는지 꼼꼼히 따지고, 검사에서 나온 문제는 겉만 가리지 않고 원인을 고친다.`;

const CRITIC = `너는 쇼츠 화면을 검수하는 까다로운 아트 디렉터이자 과학 감수자다. 제작자의 의도가 아니라 화면에 실제로 보이는 것만으로 판단한다. 좋게 봐주지 않되 취향 차이를 문제로 삼지 않는다.`;

function storyboard(timeline) {
  return timeline.scenes.map((scene) => {
    const lines = scene.lines.map((line) => `  - ${line.phrases.map((p) => p.words.map((w) => `${w.text}@${w.start.toFixed(2)}`).join(' ')).join(' / ')}`);
    return `### ${scene.id} (${scene.role}, ${scene.start.toFixed(2)}~${scene.end.toFixed(2)}초, 표시: ${scene.disclosure})\n${scene.visual}\n말(단어@시작 초):\n${lines.join('\n')}`;
  }).join('\n\n');
}

const builderPrompt = (script, timeline) => `아래 과학 쇼츠의 화면 전체를 만드는 scene.mjs를 작업 폴더에 써라(Write 도구 사용). 좌표를 머릿속에서 오래 검산하지 말고 모든 장면이 담긴 첫 버전을 완성한다. 다 쓰면 한 문장으로만 답한다. 프로그램이 직접 실행해 오류와 실제 화면을 여러 번 보여주므로 그때 정확히 고칠 수 있다.

제목: ${script.title}
질문: ${script.question}
답: ${script.answer}
분위기: ${script.style.concept}
색: ${script.style.palette.join(', ')} / 강조색 ${script.style.accent}
전체 길이: ${timeline.duration.toFixed(2)}초, ${W}×${H}, 30fps

${storyboard(timeline)}

## 코드 규칙
\`\`\`js
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'; // 필요할 때만. three와 three/addons만 쓸 수 있다.
export default async function (K) {
  // 물체, 재질, 조명은 여기서 한 번만 만든다.
  return {
    draw(t) { /* 시각 t(초)의 화면 전체를 K.ctx(2D 캔버스)에 그린다. */ },
    sfx: [{ t: K.word('s1', '단어'), type: 'pop', gain: 0.8 }],
  };
}
\`\`\`
- **draw(t)는 t만으로 화면이 정해지는 순수 함수다.** 프레임을 건너뛰거나 거꾸로 그려도 같은 화면이 나와야 한다. 이전 프레임의 값을 쌓지 말고, Date, performance, Math.random, requestAnimationFrame도 쓰지 않는다. 난수는 만들 때 K.random(seed)로 정해 둔다. draw에서 바꾸는 속성(보임, 위치, 색, 투명도 등)은 매번 다시 정한다.
- 네트워크, 외부 이미지, 외부 글꼴은 쓸 수 없다. 한 프레임은 150ms 안에 그린다. K.studio()는 최대 3개까지만 만들고 장면끼리 같이 쓴다(장면별 그룹의 visible을 바꾸면 된다). draw 안에서 지오메트리나 재질을 새로 만들지 않는다.
- 움직임의 시각은 K.scene(id).start/end와 K.word(id, '단어의 앞부분')로 정한다. 초를 직접 적지 않는다. 결과를 보여주는 동작은 그 결과를 말하기 **직전에** 시작해 말하는 동안 또렷이 보이게 한다.
- 글자는 K.text로 메인 캔버스에만 쓴다(3D 텍스처에 글자를 넣지 않는다). 안전 영역은 x 56~1024, y 220~1290이고 최소 크기는 40px이다. 자막과 "실험 재현 그래픽/모식도" 표시는 엔진이 그리므로 직접 그리지 않는다. 자막은 y 1300~1470에 나온다. 자막과 같은 문장을 화면에 또 쓰지 않는다. 이름표는 무엇을 가리키는지 분명해야 하고 배경과 확실히 구분되어야 한다.
- sfx type은 ${SFX_TYPES.join(', ')} 중 하나이고 gain은 0.3~1이다. 화면의 동작과 정확히 맞는 6~12개만 쓴다. 첫 장면에도 하나 넣는다.

## 화면 기준
- 기본은 **실물 같은 3D 매크로 촬영**이다. 물체를 화면에 크게 채우고, 중요한 물체는 y 250~1250 안에 둔다. 아래쪽 y 1500 이후는 앱 버튼에 가려지므로 배경만 둔다. 바닥과 배경 경계가 딱딱한 선으로 보이지 않게 한다(안개, 곡면 배경, 같은 색).
- 첫 프레임(t=0)이 곧 썸네일이다. 페이드인 없이 이상한 장면이 완성된 상태로 움직이고 있어야 한다. 첫 2초 동안 카메라와 물체가 모두 눈에 띄게 움직인다.
- hook 장면에는 시청자가 "나"라고 느낄 사람이 등장해 그 상황을 겪는다. 사람은 둥근 머리, 몸통, 팔다리로 만든 귀엽고 단순한 3D 캐릭터로 하고, 표정(웃음, 찡그림, 놀람)은 얼굴에 큼직하게 그려 썸네일에서도 읽히게 한다. 사람 손이나 물건이 그 사람 몸에 실제로 닿아야 하면 닿는 모습이 보여야 한다. hook의 질문이 끝나는 순간 화면 가운데에 큰 물음표(K.text, 200px 이상)가 튀어나오듯 떴다가 다음 장면 전에 사라진다.
- 첫 화면은 작은 썸네일(폭 270px)로 줄여도 이상한 점이 바로 보여야 한다. 핵심 물체가 y 250~1250을 대부분 채우고, 비교할 것이 둘이면 둘이 함께 화면 폭을 거의 채운다. 핵심 물체는 배경보다 확실히 밝거나 확실히 어둡게 하고, 이상한 점(물방울, 변화, 차이)은 크게 과장해도 과학적으로 틀리지 않는 범위에서 가장 크고 선명하게 보여준다. 전체가 어둡고 가라앉은 화면은 피한다.
- 액체는 배경과 다른 밝기나 색으로 그려 수면과 양이 한눈에 보이게 한다. 빈 그릇처럼 보이면 안 된다.
- 장면이 바뀔 때마다 거리와 각도를 크게 바꾼다. 한 장면 안에서도 1~2초마다 의미 있는 변화가 있어야 한다. 카메라만 천천히 움직여 시간을 때우지 않는다. 딱 잘라 바꾸기를 기본으로 하고, 확대해 들어가기처럼 이야기가 이어질 때만 연결 효과를 쓴다.
- 시험 장면에서는 비교할 것을 나란히 크게 보여주고, 차이가 3초 안에 눈에 들어오게 한다. 결과는 색, 크기, 움직임처럼 글자 없이도 알 수 있는 것으로 보여준다.
- 물체의 크기, 접촉, 중력, 그림자, 액체 높이, 겹치는 순서가 자연스러워야 한다. 물체가 떠 있거나 서로 뚫고 지나가면 안 된다. 같은 물체는 모든 장면에서 같은 모양과 색이어야 한다.
- 액체나 물방울처럼 작은 물체가 많으면 크기와 위치를 불규칙하게 하고 InstancedMesh를 쓴다. 완벽한 공처럼 보이지 않게 표면에 붙은 모양으로 만들고, 커지거나 합쳐지거나 흘러내리는 과정도 t의 함수로 계산한다.
- transmission 재질끼리는 서로 비쳐 보이지 않는다. 유리 안에 담긴 것(액체, 얼음 등)은 불투명하거나 transmission 0인 재질로 만든다. 투명한 물체는 배경과 밝기 차이, 테두리 빛, 반사가 있어야 보인다.
- 분자나 공기처럼 보이지 않는 것을 그릴 때는 실제 물체 장면과 확실히 다르게 표현하고 양, 방향, 움직임이 과학적으로 맞게 한다.
- 후처리는 3D를 그린 다음 K.bloom, K.vignette 순서로 은은하게 쓰고 글자는 맨 나중에 그린다. 그림자는 castShadow와 receiveShadow를 켜야 나온다.

## K의 소스 (이 파일의 함수를 그대로 쓸 수 있다)
\`\`\`js
${readFileSync(path.join(ROOT, 'web/kit.js'), 'utf8')}
\`\`\``;

const criticPrompt = (script, timeline, images) => `아래 이미지를 **모두** Read로 열어 쇼츠 화면을 검수해라.
sheet-*.jpg는 시간순으로 이어 붙인 화면이고 칸 위에 시각이 적혀 있다(sheet-00은 처음 2초를 더 촘촘히 보여준다). full-*.jpg는 장면마다 한 장씩 뽑은 원본 크기다. 이어진 칸을 비교해 움직임까지 판단해라.
${images.map((image) => `- ${image}`).join('\n')}

질문: ${script.question}
답: ${script.answer}

${storyboard(timeline)}

## 확인할 것
1. 첫 2초를 sheet-00에서 따로 판단한다. 다음 중 하나라도 아니면 major다.
   - 작은 썸네일로 줄여도 첫 프레임의 이상한 점이 바로 보인다.
   - 상황을 겪는 사람이 보이고 표정이 읽힌다. 질문이 끝날 때 화면 가운데 큰 물음표가 보인다.
   - 핵심 물체(비교 대상이 둘이면 둘을 합쳐서)가 자막 위 영역을 크게 채운다. 위아래로 빈 배경이 넓지 않다.
   - 핵심 물체와 배경의 밝기 차이가 뚜렷하고, 화면 전체가 어둡거나 칙칙하지 않다.
   - 0초부터 1.5초 사이에 칸마다 눈에 띄는 변화가 있다.
2. 시험 장면은 소리를 꺼도 비교 대상과 차이, 결과를 알 수 있는가. 결과가 말과 맞는 때에 보이는가.
3. 과학적으로 틀린 모습이 있는가(방향, 양, 원인과 결과, 상태 변화, 장면끼리 모순). 모식도가 오해를 주는가.
4. 물체가 무엇인지 알아볼 수 있는가. 떠 있음, 뚫고 지나감, 이상한 크기, 깨진 재질, 너무 어두움이나 밝음, 낮은 대비, 어설픈 모양이 있는가. 같은 물체가 장면마다 달라 보이는가.
5. 화면 글자가 잘 보이고 올바른 대상을 가리키는가. 글자나 자막이 중요한 물체를 가리는가.
6. 오래 멈춰 있거나 비슷한 화면이 이어지는가. 마지막에 첫 장면으로 돌아와 답을 분명히 보여주는가.

심각도
- blocker: 틀린 과학을 보여준다, 시험 결과를 알아볼 수 없다, 화면이 깨졌다, 핵심 물체를 알아볼 수 없다.
- major: 일반 시청자도 바로 알아챌 만큼 어색하거나, 첫 2초가 약하거나, 이해를 뚜렷이 방해한다.
- minor: 있으면 더 좋은 개선이다.
문제마다 시각과 화면에서 보이는 모습, 구체적인 수정 방법을 적는다. major 이상이 없으면 없다고 판단해도 된다.`;

const difference = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;

/** 축소 화면을 비교해 1.5초 넘게 거의 움직이지 않는 구간과 빈 화면을 찾는다. */
export function motionProblems(samples) {
  const problems = [];
  let still = 0;
  samples.forEach(({ t, thumb }, i) => {
    const mean = thumb.reduce((sum, v) => sum + v, 0) / thumb.length;
    if (Math.sqrt(thumb.reduce((sum, v) => sum + (v - mean) ** 2, 0) / thumb.length) < 3) problems.push(`${t.toFixed(2)}초: 화면이 거의 한 가지 색으로 비어 있음`);
    still = i > 0 && difference(thumb, samples[i - 1].thumb) < 0.12 ? still + 1 : 0;
    if (still === 6) problems.push(`${(t - 1.5).toFixed(2)}초부터 1.5초 넘게 화면이 거의 멈춰 있음`);
  });
  return problems;
}

/** 장면 코드를 실행해 자동 검사 결과와 검수용 이미지를 만든다. */
async function examine(timeline, sceneFile, outDir) {
  if (!existsSync(sceneFile)) return { problems: ['scene.mjs가 없다. Write 도구로 작업 폴더에 만들어라.'] };
  // 브라우저의 문법 오류에는 줄 번호가 없어, 실행하지 않고 문법만 먼저 확인한다.
  try { await run(process.execPath, ['--check', sceneFile]); } catch (error) { return { problems: [`문법 오류: ${error.message}`] }; }
  let stage;
  try { stage = await openStage(timeline, sceneFile); } catch (error) { return { problems: [`실행 오류: ${error.message}`] }; }
  try {
    const problems = stage.sfx
      .filter((s) => !SFX_TYPES.includes(s.type) || !(s.t >= 0 && s.t <= timeline.duration) || !(s.gain > 0 && s.gain <= 1))
      .map((s) => `잘못된 효과음: ${JSON.stringify(s)}`);
    const samples = [];
    const found = new Map();
    const note = (t, list) => list.forEach((problem) => {
      const key = problem.replace(/\(.*\)/, '');
      if (!found.has(key)) found.set(key, `${t.toFixed(2)}초: ${problem}`);
    });
    const started = Date.now();
    for (let t = 0; t < timeline.duration; t += STEP) {
      const sample = { t, ...(await inspect(stage, t)) };
      note(t, sample.problems);
      samples.push(sample);
    }
    const perFrame = (Date.now() - started) / samples.length;
    // 잠깐 움직이는 글자도 놓치지 않게 실제로 출력할 모든 프레임을 본다. 커지며 나타나는 글자는 잠시 작을 수 있어 크기는 위에서만 검사한다.
    const times = Array.from({ length: Math.ceil(timeline.duration * FPS) }, (_, i) => i / FPS);
    for (let i = 0; i < times.length; i += 10) {
      for (const [t, list] of await checkText(stage, times.slice(i, i + 10))) note(t, list.filter((problem) => !problem.includes('최소 40px')));
    }
    if (perFrame > 600) problems.push(`한 프레임에 ${Math.round(perFrame)}ms가 걸린다. 150ms 안에 그리도록 가볍게 만들어라.`);
    problems.push(...found.values(), ...motionProblems(samples));
    for (const index of [0.8, 0.1, 0.45].map((k) => Math.floor((samples.length - 1) * k))) {
      const again = await inspect(stage, samples[index].t);
      if (difference(again.thumb, samples[index].thumb) > 0.3) problems.push(`${samples[index].t.toFixed(2)}초: 다시 그리면 다른 화면이 나온다. draw(t)가 이전 프레임에 영향받지 않게 고쳐라.`);
    }
    problems.push(...new Set(stage.errors));
    const images = problems.length ? [] : await saveImages(stage, timeline, samples, outDir);
    return { problems: problems.slice(0, 25), images, sfx: stage.sfx };
  } catch (error) {
    // 브라우저가 꺼진 것은 장면 코드의 잘못이 아니다. Claude에게 없는 오류를 고치게 하지 않는다.
    if (/has been closed/.test(error.message)) throw error;
    return { problems: [`그리는 중 오류: ${error.message}`, ...new Set(stage.errors)].slice(0, 25) };
  } finally {
    await stage.close();
  }
}

async function saveImages(stage, timeline, samples, outDir) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const saved = [];
  const save = (name, base64) => { const file = path.join(outDir, name); writeFileSync(file, Buffer.from(base64, 'base64')); saved.push(file); };
  const perSheet = SHEET.columns * SHEET.rows;
  const opening = samples.filter((s) => s.t < 2);
  const rest = samples.filter((s, i) => i % 2 === 0);
  const groups = [opening, ...Array.from({ length: Math.ceil(rest.length / perSheet) }, (_, i) => rest.slice(i * perSheet, (i + 1) * perSheet))];
  for (const [i, group] of groups.entries()) {
    const cells = group.map(({ t, image }) => ({ image, label: `${t.toFixed(2)}s  ${timeline.scenes.find((s) => t < s.end)?.id ?? ''}` }));
    save(`sheet-${String(i).padStart(2, '0')}.jpg`, await stage.page.evaluate(([c, n]) => window.stage.sheet(c, n), [cells, SHEET.columns]));
  }
  for (const scene of timeline.scenes) {
    const t = scene.start + (scene.end - scene.start) * 0.65;
    save(`full-${scene.id}.jpg`, (await inspect(stage, t)).image);
  }
  return saved;
}

/** 검사를 통과한 장면 코드를 만든다. 심각한 문제가 남으면 멈추고, 그 아래 문제는 결과에 남긴다. */
export async function buildVisual(claude, { script, timeline, dir }) {
  mkdirSync(dir, { recursive: true });
  const sceneFile = path.join(dir, 'scene.mjs');
  const sessionFile = path.join(dir, 'session.txt');
  const base = { system: BUILDER, tools: ['Read', 'Write', 'Edit'], canEdit: true, cwd: dir };
  const build = async (options) => { writeFileSync(sessionFile, (await claude.ask({ ...base, ...options })).session); };
  const revise = (label, prompt) => build({ label, resume: readFileSync(sessionFile, 'utf8').trim(), prompt });
  if (existsSync(sceneFile) && existsSync(sessionFile)) log('만들던 장면 코드를 이어서 검사합니다.');
  // 화면을 보기 전에 오래 고민해도 효과가 작다. 첫 버전은 빨리 쓰고, 실제 화면을 보며 고치는 데 시간을 쓴다.
  else await build({ label: '장면 코드 작성', effort: 'medium', prompt: builderPrompt(script, timeline) });
  const reviews = [];

  for (let round = 1; ; round++) {
    let report = await examine(timeline, sceneFile, path.join(dir, `review-${round}`));
    for (let fix = 1; report.problems.length; fix++) {
      report.problems.forEach((problem) => log(`  자동 검사: ${problem.split('\n')[0]}`));
      if (fix > MAX_FIXES) throw new Error(`장면 코드가 자동 검사를 통과하지 못했습니다:\n- ${report.problems.join('\n- ')}`);
      await revise(`장면 오류 수정 ${round}-${fix}`, `자동 검사에서 나온 문제다. scene.mjs를 고치고 한 문장으로만 답해라.\n- ${report.problems.join('\n- ')}`);
      report = await examine(timeline, sceneFile, path.join(dir, `review-${round}`));
    }
    const { data: review } = await claude.ask({
      label: `화면 검수 ${round}`, system: CRITIC, schema: REVIEW_SCHEMA, tools: ['Read'], cwd: dir, prompt: criticPrompt(script, timeline, report.images),
    });
    reviews.push(review);
    log(`화면 검수 ${round}: ${review.summary}`);
    const serious = review.issues.filter((issue) => issue.severity !== 'minor');
    serious.forEach((i) => log(`  ${i.severity} ${i.time}: ${i.problem}`));
    if (!serious.length || round === MAX_REVIEWS) {
      const blockers = serious.filter((issue) => issue.severity === 'blocker');
      if (blockers.length) throw new Error(`화면에 심각한 문제가 남아 멈췄습니다:\n- ${blockers.map((b) => `${b.time}: ${b.problem}`).join('\n- ')}`);
      return { sfx: report.sfx, reviews, remaining: review.issues };
    }
    await revise(`화면 수정 ${round}`, `새로운 검수자가 실제 화면을 보고 찾은 문제다. 아래 이미지 가운데 관련된 것을 Read로 **직접 열어 확인한 뒤** scene.mjs에서 원인을 고쳐라. 잘된 부분은 망가뜨리지 않는다. 다 고치면 한 문장으로만 답해라.
${report.images.map((image) => `- ${image}`).join('\n')}

문제
${review.issues.map((i) => `- [${i.severity}] ${i.time}: ${i.problem} → ${i.fix}`).join('\n')}`);
  }
}
