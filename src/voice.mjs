// 내 목소리(복제), Yuna 음성, 잡음 정리 도구를 불러 문장별 음성과 단어 시각을 준비하는 모듈
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { decode, levels, spreadWords, voicedRegions } from './recording.mjs';
import { alignWords, buildTimeline, lineText, trimRange } from './timeline.mjs';
import { ROOT, run, swiftTool } from './util.mjs';

// 대본을 쓸 때의 목표 길이. 과학 채널이라 원리를 충분히 설명하도록 1분을 넘겨도 된다(2026-12-03 결정).
export const TARGET = { min: 40, max: 90 };
// 완성본이 지켜야 할 길이. YouTube Shorts는 3분까지 올릴 수 있다.
export const LIMIT = { min: 30, max: 180 };
export const VOICES = { clone: '내 목소리(복제)', yuna: 'Yuna' };
const RATES = [0.54, 0.53, 0.55, 0.52, 0.56]; // 듣기 편한 범위 안에서 0.54에 가까운 값부터 시도한다.
const VOICE_DIR = process.env.SHORTS_VOICE_DIR ?? path.join(ROOT, 'voice');

/** 복제 목소리 도구를 설치했으면 clone, 아니면 macOS Yuna 음성을 기본으로 쓴다. */
export const defaultVoice = () => (existsSync(path.join(VOICE_DIR, '.venv/bin/python')) ? 'clone' : 'yuna');

/** voice/ 폴더의 Python 도구를 실행한다. 도구가 없으면 무엇을 해야 하는지 알려준다. */
async function voiceTool(venv, script, args, input) {
  const python = path.join(VOICE_DIR, venv, 'bin/python');
  if (!existsSync(python)) throw new Error(`목소리 도구가 없습니다: ${python}\nYuna 음성으로 만들려면 --voice yuna를 붙여 주세요.`);
  const { stdout } = await run(python, [path.join(VOICE_DIR, script), ...args], { input, env: { ...process.env, HF_HUB_OFFLINE: '1' } });
  return stdout.toString().trim().split('\n');
}

/** 방 울림과 잡음을 줄인 WAV 경로들을 돌려준다(첫 편에서 고른 '강하게' 설정). */
export async function cleanVoice(files, dir) {
  const lines = await voiceTool('.venv-clean', 'clean_voice.py', [path.join(dir, 'clean'), ...files]);
  // 라이브러리가 표준 출력에 다른 줄을 섞어도 문장 순서가 어긋나지 않게, 만든 WAV 경로만 골라 개수를 확인한다.
  const cleaned = lines.filter((line) => line.endsWith('.wav') && existsSync(line));
  if (cleaned.length !== files.length) throw new Error(`잡음 정리 결과가 ${files.length}개여야 하는데 ${cleaned.length}개입니다.\n${lines.join('\n')}`);
  return cleaned;
}

async function synthesizeYuna(texts, rate, dir) {
  mkdirSync(dir, { recursive: true });
  const { stdout } = await run(await swiftTool('voice'), [String(rate), dir], { input: JSON.stringify(texts) });
  const { voice, lines } = JSON.parse(stdout);
  const clips = lines.map((line, i) => {
    const bytes = readFileSync(line.file);
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const [from, to] = trimRange(samples, line.sampleRate);
    const duration = (to - from) / line.sampleRate;
    return {
      samples: samples.subarray(from, to),
      sampleRate: line.sampleRate,
      duration,
      words: alignWords(texts[i], line.words, from / line.sampleRate, duration),
    };
  });
  return { voice, clips };
}

/** 끝 0.08초를 줄여 소리가 남은 채 멈춘 문장도 툭 끊기지 않게 한다. 이미 잦아든 문장은 거의 그대로다. */
export function fadeOut(clip, sampleRate, seconds = 0.08) {
  const length = Math.min(clip.length, Math.round(seconds * sampleRate));
  for (let i = 0; i < length; i++) clip[clip.length - 1 - i] *= i / length;
  return clip;
}

/** 내 목소리로 문장마다 따로 합성한다. 단어 시각은 녹음과 같은 방식(소리 나는 시간을 글자 수로 나눔)으로 정한다. */
async function synthesizeClone(texts, dir, clean) {
  const output = await voiceTool('.venv', 'make_voice.py', ['--batch', dir], JSON.stringify(texts));
  const files = JSON.parse(output.at(-1)).map((line) => line.file);
  const sources = clean ? await cleanVoice(files, dir) : files;
  return Promise.all(sources.map(async (file, i) => {
    const samples = await decode(file);
    const [from, to] = trimRange(samples, 48000);
    const clip = fadeOut(samples.slice(from, to), 48000);
    const duration = clip.length / 48000;
    const parts = voicedRegions(levels(clip, 48000));
    return { samples: clip, sampleRate: 48000, duration, words: spreadWords(texts[i], parts.length ? parts : [[0, duration]], duration) };
  }));
}

const fitsTarget = (timeline) => timeline.duration >= TARGET.min && timeline.duration <= TARGET.max;

/** 대본을 읽은 음성과 타임라인을 만든다. 내 목소리는 속도를 바꾸지 않고, Yuna는 목표 길이에 맞는 속도를 찾는다. */
export async function narrate(script, dir, { voice = 'clone', clean = false } = {}) {
  const texts = script.scenes.flatMap((scene) => scene.lines.map(lineText));
  if (voice === 'clone') {
    const clips = await synthesizeClone(texts, dir, clean);
    const timeline = buildTimeline(script, clips);
    return { voice: VOICES.clone, rate: null, clips, timeline, fits: fitsTarget(timeline) };
  }
  if (clean) throw new Error('Yuna 음성은 잡음이 없어 정리하지 않습니다.');
  let fallback;
  for (const rate of RATES) {
    const { voice: name, clips } = await synthesizeYuna(texts, rate, dir);
    const timeline = buildTimeline(script, clips);
    const result = { voice: name, rate, clips, timeline, fits: fitsTarget(timeline) };
    if (result.fits) return result;
    fallback ??= result;
  }
  return fallback;
}
