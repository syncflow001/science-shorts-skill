// 직접 녹음한 내레이션을 문장별로 나누고 단어 시각을 붙여 Yuna 음성 대신 쓰게 하는 모듈
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildTimeline, lineText } from './timeline.mjs';
import { run } from './util.mjs';

const RATE = 48000;
const HOP = 0.01; // 10ms마다 소리 크기를 잰다.
const VOICE_DB = 18; // 바닥 소음보다 이만큼 크면 말소리로 본다.
const PAD = { before: 0.02, after: 0.06 }; // Yuna 음성의 앞뒤 여백(trimRange)과 같다.

/** 10ms마다 소리 크기(dB)를 잰다. */
export function levels(samples, rate) {
  const hop = Math.round(rate * HOP);
  return Array.from({ length: Math.floor(samples.length / hop) }, (_, k) => {
    let sum = 0;
    for (let i = k * hop; i < (k + 1) * hop; i++) sum += samples[i] * samples[i];
    return 10 * Math.log10(sum / hop + 1e-12);
  });
}

/** 말소리가 나는 구간 [시작초, 끝초] 목록. 0.12초보다 짧은 소리(입술 소리, 부딪힘)는 버린다. */
export function voicedRegions(db) {
  // 편집으로 완전한 무음이 들어간 녹음도 방 소음 기준으로 재도록 바닥을 -70dB 아래로 두지 않는다.
  const sorted = [...db].sort((a, b) => a - b);
  const floor = Math.max(-70, sorted[Math.floor(db.length * 0.05)]);
  // 잡음을 지운 녹음은 바닥이 아주 낮아 숨소리까지 말로 잡힌다. 큰 말소리보다 30dB 넘게 작은 소리는 말로 보지 않는다.
  const threshold = Math.max(floor + VOICE_DB, sorted[Math.floor(db.length * 0.95)] - 30);
  const regions = [];
  db.forEach((value, k) => {
    if (value < threshold) return;
    const last = regions.at(-1);
    if (last && k * HOP - last[1] <= 0.15) last[1] = (k + 1) * HOP;
    else regions.push([k * HOP, (k + 1) * HOP]);
  });
  return regions.filter(([a, b]) => b - a >= 0.12);
}

/** 말소리 구간 사이의 쉼이 긴 곳 count-1군데를 골라 문장 count개로 나눈다. */
export function splitSentences(regions, count) {
  if (regions.length < count) throw new Error(`녹음에서 문장 ${count}개를 찾지 못했습니다. 말소리 덩어리가 ${regions.length}개뿐입니다.`);
  const gaps = regions.slice(1).map((region, i) => ({ after: i, size: region[0] - regions[i][1] })).sort((a, b) => b.size - a.size);
  const cuts = new Set(gaps.slice(0, count - 1).map((gap) => gap.after));
  const sentences = [[]];
  regions.forEach((region, i) => {
    sentences.at(-1).push(region);
    if (cuts.has(i)) sentences.push([]);
  });
  return {
    sentences: sentences.map((parts) => ({ start: parts[0][0], end: parts.at(-1)[1], parts })),
    shortestBreak: gaps[count - 2]?.size ?? Infinity,
    longestInside: gaps[count - 1]?.size ?? 0,
  };
}

/** 말하는 글자 수 비율로 단어 시작을 정하되, 문장 안에서 쉰 시간은 건너뛴다. parts는 문장 시작 기준 초. */
export function spreadWords(text, parts, duration) {
  const words = text.split(/\s+/).filter(Boolean);
  const weights = words.map((word) => word.replace(/[^가-힣A-Za-z0-9]/g, '').length || 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const voiced = parts.reduce((sum, [a, b]) => sum + b - a, 0);
  const at = (fraction) => {
    let left = fraction * voiced;
    for (const [a, b] of parts) {
      if (left < b - a) return a + left;
      left -= b - a;
    }
    return parts.at(-1)[1];
  };
  let before = 0;
  const starts = weights.map((weight) => {
    const start = at(before / total);
    before += weight;
    return start;
  });
  return words.map((word, i) => ({ text: word, start: starts[i], end: starts[i + 1] ?? duration }));
}

/** 바뀐 문장의 단어마다 원래 대본에서 같은 자리였던 단어(was)를 붙인다. 이미 만든 화면 코드는 원래 단어로 시각을 찾는다. */
export function matchOldWords(oldText, words) {
  const old = oldText.split(/\s+/).filter(Boolean);
  // 단어 단위 편집 거리. 같거나 바뀐 자리는 짝을 짓고, 끼워 넣거나 뺀 단어는 짝이 없다.
  const cost = Array.from({ length: old.length + 1 }, (_, i) => Array.from({ length: words.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= old.length; i++) {
    for (let j = 1; j <= words.length; j++) {
      cost[i][j] = Math.min(cost[i - 1][j] + 1, cost[i][j - 1] + 1, cost[i - 1][j - 1] + (old[i - 1] === words[j - 1].text ? 0 : 1));
    }
  }
  const was = new Array(words.length).fill(null);
  for (let i = old.length, j = words.length; i > 0 && j > 0;) {
    if (cost[i][j] === cost[i - 1][j - 1] + (old[i - 1] === words[j - 1].text ? 0 : 1)) was[--j] = old[--i];
    else if (cost[i][j] === cost[i][j - 1] + 1) j--;
    else i--;
  }
  return words.map((word, i) => (was[i] && was[i] !== word.text ? { ...word, was: was[i] } : word));
}

/** 첫 소리 트랙을 48kHz 모노로 읽는다. 최대 음량이 0.9를 넘으면 낮춘다. */
export async function decode(file) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-']);
  const samples = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength));
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  return peak > 0.9 ? samples.map((value) => (value * 0.9) / peak) : samples;
}

/** 대사 파일은 한 줄에 한 문장이다. " / "로 자막 끊는 곳을 정한다. 빈 줄과 #으로 시작하는 줄은 무시한다. */
export function readLines(file, script) {
  const lines = readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  const count = script.scenes.reduce((sum, scene) => sum + scene.lines.length, 0);
  if (lines.length !== count) throw new Error(`${path.basename(file)}에 문장이 ${lines.length}개 있습니다. 대본과 같은 ${count}개여야 합니다.`);
  return lines.map((line) => line.split(/\s+\/\s+/).map((phrase) => phrase.trim()).filter(Boolean));
}

/** 녹음과 대사 파일로 문장별 음성과 타임라인을 만든다. 장면 구성과 쉼은 원래 대본을 따른다. */
export async function useRecording(script, { audio, lines }) {
  const phrases = readLines(lines, script);
  const samples = await decode(audio);
  const { sentences, shortestBreak, longestInside } = splitSentences(voicedRegions(levels(samples, RATE)), phrases.length);
  if (shortestBreak - longestInside < 0.1) {
    throw new Error(`문장 사이 쉼(${shortestBreak.toFixed(2)}초)과 문장 안 쉼(${longestInside.toFixed(2)}초)이 비슷해 문장을 확실히 나눌 수 없습니다. 문장마다 1초쯤 쉬어 다시 녹음해 주세요.`);
  }
  const speed = sentences.map((s, i) => phrases[i].join('').replace(/[^가-힣A-Za-z0-9]/g, '').length / (s.end - s.start));
  const middle = [...speed].sort((a, b) => a - b)[Math.floor(speed.length / 2)];
  const odd = speed.findIndex((value) => value < middle / 2 || value > middle * 2);
  if (odd >= 0) throw new Error(`${odd + 1}번 문장의 길이가 글자 수에 비해 이상합니다. 다시 읽은 부분이 섞였거나 대사 파일과 녹음이 다른지 확인해 주세요.`);

  let index = 0;
  const oldLines = script.scenes.flatMap((scene) => scene.lines);
  const spoken = { ...script, scenes: script.scenes.map((scene) => ({ ...scene, lines: scene.lines.map((line) => ({ ...line, phrases: phrases[index++] })) })) };
  const clips = sentences.map((sentence, i) => {
    const from = Math.max(0, sentence.start - PAD.before);
    const to = Math.min(sentences[i + 1]?.start ?? samples.length / RATE, sentence.end + PAD.after);
    const parts = sentence.parts.map(([a, b]) => [a - from, b - from]);
    const words = spreadWords(phrases[i].join(' '), parts, to - from);
    return {
      samples: samples.subarray(Math.round(from * RATE), Math.round(to * RATE)),
      sampleRate: RATE,
      duration: to - from,
      words: matchOldWords(lineText(oldLines[i]), words),
    };
  });
  return { clips, timeline: buildTimeline(spoken, clips), breaks: { shortestBreak, longestInside } };
}
