// 주제 한 줄을 받아 조사부터 검사까지 거쳐 MP4를 만드는 명령줄 프로그램
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { mixAudio } from './audio.mjs';
import { assertSubscription, Claude } from './claude.mjs';
import { encode } from './encode.mjs';
import { verify } from './qa.mjs';
import { useRecording } from './recording.mjs';
import { writeScript } from './script.mjs';
import { openStage } from './stage.mjs';
import { toSrt } from './timeline.mjs';
import { ROOT, log, run } from './util.mjs';
import { buildVisual } from './visual.mjs';
import { uploadCommand } from './youtube.mjs';
import { cleanVoice, defaultVoice, LIMIT, narrate, VOICES } from './voice.mjs';

const USAGE = `사용법: ./shorts "주제" [--source 참고자료URL] [--voice clone|yuna] [--out output/final.mp4] [--model claude-opus-5-5]
  --voice: clone은 내 목소리(복제, voice/ 설치 시 기본값), yuna는 macOS Yuna 음성
이어서 만들기: ./shorts --resume runs/<작업폴더>
만든 영상의 목소리만 바꿔 다시 만들기 (대본과 화면은 그대로, 새 작업 폴더에 저장):
  잡음과 울림 정리: ./shorts --resume runs/<작업폴더> --clean
  직접 녹음 사용:   ./shorts --resume runs/<작업폴더> --narration 녹음.m4a --lines 대사.txt [--clean]
  다른 목소리:      ./shorts --resume runs/<작업폴더> --voice yuna
YouTube 업로드 (미리보기를 보고 '올려'를 입력하거나 --confirm을 붙여야 올라감):
  ./shorts upload runs/<작업폴더> [--privacy public|unlisted|private] [--at "2026-12-03 18:00"] [--confirm]
  공개 예약으로 올린 영상을 지금 공개: ./shorts upload runs/<작업폴더> --now`;

const timestamp = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[T:]/g, '-');

function parse() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      source: { type: 'string' }, out: { type: 'string' }, model: { type: 'string' }, resume: { type: 'string' }, voice: { type: 'string' },
      narration: { type: 'string' }, lines: { type: 'string' }, clean: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (values.help) { console.log(USAGE); process.exit(0); }
  if (values.voice && !VOICES[values.voice]) throw new Error(`--voice는 ${Object.keys(VOICES).join(' 또는 ')}입니다.`);
  if (values.resume) {
    const dir = path.resolve(values.resume);
    // 목소리 설정이 없는 예전 작업은 Yuna로 만들었다.
    const saved = { voice: 'yuna', ...JSON.parse(readFileSync(path.join(dir, 'job.json'), 'utf8')) };
    if (!values.narration && !values.voice && !values.clean) return { ...saved, dir };
    return revoicedJob(saved, dir, values);
  }
  if (values.narration || values.clean) throw new Error('--narration과 --clean은 이미 만든 작업 폴더와 함께 --resume으로 써 주세요.');
  const topic = positionals.join(' ').trim();
  if (!topic) throw new Error(USAGE);
  if (values.source && !/^https?:\/\//.test(values.source)) throw new Error('--source에는 http(s) 주소를 넣어 주세요.');
  const out = path.resolve(values.out ?? path.join(ROOT, 'output/final.mp4'));
  if (path.extname(out) !== '.mp4') throw new Error('--out은 .mp4로 끝나야 합니다.');
  const stamp = timestamp();
  const slug = topic.replace(/[^가-힣A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
  const dir = path.join(ROOT, 'runs', `${stamp}-${slug}`);
  const job = {
    topic, source: values.source ?? null, out, voice: values.voice ?? defaultVoice(), model: values.model ?? 'claude-opus-5-5',
    startedAt: new Date().toISOString(), resumes: 0, activeMs: 0, calls: [],
  };
  mkdirSync(dir, { recursive: true });
  return { ...job, dir };
}

/** 목소리만 바꿀 때는 대본과 화면 코드만 새 폴더로 복사한다. 원래 작업 폴더와 완성본은 그대로 둔다. */
function revoicedJob(saved, dir, values) {
  if (values.narration && values.voice) throw new Error('--narration(직접 녹음)과 --voice는 함께 쓸 수 없습니다. 하나만 골라 주세요.');
  // 정리는 이번에 --clean을 붙였을 때만 한다. 정리한 작업에서 목소리를 바꿔도 새 목소리를 저절로 정리하지 않는다.
  const changes = { clean: Boolean(values.clean) };
  if (values.narration) {
    if (!values.lines) throw new Error('--narration과 함께 대사 파일을 --lines로 넣어 주세요. 한 줄에 한 문장입니다.');
    changes.narration = { audio: path.resolve(values.narration), lines: path.resolve(values.lines) };
  } else if (values.voice) {
    changes.narration = null;
    changes.voice = values.voice;
  }
  const next = { ...saved, ...changes };
  if (next.clean && !next.narration && next.voice === 'yuna') throw new Error('Yuna 음성은 잡음이 없어 정리하지 않습니다.');
  const needed = ['script.json', 'visual.json', 'scene/scene.mjs'].map((name) => path.join(dir, name));
  for (const file of [...needed, ...Object.values(changes.narration ?? {})]) {
    if (!existsSync(file)) throw new Error(`파일이 없습니다: ${file}`);
  }
  const label = [values.narration ? '녹음' : values.voice ? (values.voice === 'clone' ? '내목소리' : values.voice) : '', values.clean ? '정리' : ''].filter(Boolean).join('-');
  const out = path.resolve(values.out ?? path.join(path.dirname(saved.out), `${path.basename(saved.out, '.mp4')}-${label}.mp4`));
  if (path.extname(out) !== '.mp4') throw new Error('--out은 .mp4로 끝나야 합니다.');
  const copy = `${dir}-${label}-${timestamp()}`;
  mkdirSync(path.join(copy, 'scene'), { recursive: true });
  for (const name of ['script.json', 'visual.json', 'scene/scene.mjs']) cpSync(path.join(dir, name), path.join(copy, name));
  return { ...next, out, from: path.basename(dir), startedAt: new Date().toISOString(), resumes: 0, activeMs: 0, calls: [], dir: copy };
}

async function main() {
  const started = Date.now();
  const { dir, ...job } = parse();
  const file = (name) => path.join(dir, name);
  const save = (name, data) => writeFileSync(file(name), JSON.stringify(data, null, 2));
  const load = (name) => JSON.parse(readFileSync(file(name), 'utf8'));
  /** 끝난 단계는 파일로 남겨 --resume 때 다시 하지 않는다. */
  const once = async (name, work) => {
    if (existsSync(file(name))) { log(`이미 끝난 단계: ${name}`); return load(name); }
    const result = await work();
    save(name, result);
    return result;
  };
  const resumes = job.resumes + (existsSync(file('job.json')) ? 1 : 0);
  const claude = new Claude({ model: job.model, logFile: file('claude.jsonl'), calls: job.calls, overage: job.overage });
  const activeMs = () => job.activeMs + Date.now() - started;
  // 실패해도 지금까지 쓴 시간과 호출 기록을 남겨, 이어서 만들 때 합산한다.
  const saveJob = () => save('job.json', { ...job, resumes, activeMs: activeMs(), calls: claude.calls, overage: claude.overage });
  process.on('exit', saveJob);
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => process.exit(code));
  saveJob();

  log(`주제: ${job.topic}`);
  log(`작업 폴더: ${path.relative(process.cwd(), dir)}`);
  await Promise.all(['ffmpeg', 'ffprobe'].map((tool) => run(tool, ['-version'])));
  const plan = await assertSubscription();

  const written = await once('script.json', () => writeScript(claude, { ...job, dir }));
  const { timeline, clips, voice, rate } = job.narration
    ? await recorded(written.script, job.narration, job.clean, file('voice'))
    : await narrate(written.script, file('voice'), { voice: job.voice, clean: job.clean });
  // 대본을 쓸 때는 TARGET을 맞추지만, 다 쓴 대본에 목소리만 새로 입힐 때는 완성본 기준(LIMIT)만 지키면 된다.
  if (timeline.duration < LIMIT.min || timeline.duration > LIMIT.max) throw new Error(`영상 길이가 ${timeline.duration.toFixed(1)}초로 ${LIMIT.min}~${LIMIT.max}초를 벗어났습니다.`);
  save('timeline.json', timeline);
  log(`음성 ${voice}${job.clean ? ' (잡음·울림 정리)' : ''}, 속도 ${rate ?? '그대로'}, 전체 ${timeline.duration.toFixed(1)}초, 자막 ${timeline.captions.length}개`);

  const visual = await once('visual.json', () => buildVisual(claude, { script: written.script, timeline, dir: file('scene') }));
  const stage = await openStage(timeline, file('scene/scene.mjs'));
  let audio;
  try {
    audio = await mixAudio({ timeline, clips, sfx: stage.sfx, dir });
    await encode({ stage, duration: timeline.duration, audio: audio.mix, output: file('final.mp4') });
  } finally {
    await stage.close();
  }

  log('완성본 검사');
  const qa = await verify({ file: file('final.mp4'), timeline, voice: audio.voice, dir: file('qa') });
  for (const [name, ok] of Object.entries(qa.checks)) log(`  ${ok ? '통과' : '실패'}: ${name}`);
  const { script, facts } = written;
  const report = {
    topic: job.topic, title: script.title, question: script.question, answer: script.answer,
    narration: timeline.scenes.flatMap((s) => s.lines.map((l) => l.text)),
    sources: script.claims, factCheck: facts, scriptRounds: written.rounds,
    visualReviews: visual.reviews.length, visualRemaining: visual.remaining,
    voice: { id: voice, rate, cleaned: Boolean(job.clean) }, models: [...new Set(claude.calls.flatMap((c) => c.models))], requestedModel: job.model, calls: claude.calls,
    elapsedMinutes: Number((activeMs() / 60000).toFixed(1)), resumes,
    billing: { plan: `Claude ${plan} 구독`, apiKeyUsed: false, overageDetected: claude.overage, note: '초과 과금 여부는 Claude가 호출 중에 보내는 신호로 판단한다. 실제 청구 내역을 조회한 값은 아니다.' },
    qa,
  };
  save('report.json', report);
  if (!qa.passed) throw new Error(`완성본 검사를 통과하지 못해 ${job.out}에는 저장하지 않았습니다. 확인할 파일: ${file('final.mp4')}`);

  const stem = job.out.slice(0, -4);
  mkdirSync(path.dirname(job.out), { recursive: true });
  copyFileSync(file('final.mp4'), job.out);
  writeFileSync(`${stem}.srt`, toSrt(timeline.captions));
  writeFileSync(`${stem}.report.json`, JSON.stringify(report, null, 2));
  log(`완성: ${job.out} (${qa.media.duration.toFixed(1)}초, ${qa.media.sizeMB}MB, 소요 ${report.elapsedMinutes}분)`);
}

async function recorded(script, narration, clean, dir) {
  const audio = clean ? (await cleanVoice([narration.audio], dir))[0] : narration.audio;
  const { clips, timeline, breaks } = await useRecording(script, { ...narration, audio });
  log(`녹음을 문장 ${clips.length}개로 나눔 (문장 사이 쉼 최소 ${breaks.shortestBreak.toFixed(2)}초, 문장 안 쉼 최대 ${breaks.longestInside.toFixed(2)}초)`);
  return { clips, timeline, voice: path.basename(narration.audio), rate: null };
}

function upload() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(3), allowPositionals: true,
    options: { privacy: { type: 'string' }, at: { type: 'string' }, confirm: { type: 'boolean' }, now: { type: 'boolean' } },
  });
  if (positionals.length !== 1) throw new Error(USAGE);
  return uploadCommand(path.resolve(positionals[0]), values);
}

(process.argv[2] === 'upload' ? Promise.resolve().then(upload) : main()).catch((error) => {
  console.error(`\n중단: ${error.message}`);
  process.exitCode = 1;
});
