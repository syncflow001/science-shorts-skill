// 완성된 MP4에서 규격, 한글 자막, 음성 시차, 음량을 다시 재는 모듈
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { measureLoudness } from './audio.mjs';
import { FPS, H, W, run, swiftTool } from './util.mjs';
import { LIMIT } from './voice.mjs';

const OCR_IMAGES = ['pad', 'small', 'ink'];
// 흰 글자와 강조색 글자를 모두 검은색으로 바꾼다. 색이 섞인 자막을 Vision이 통째로 놓치는 일을 막는다.
const BRIGHTEST = 'max(r(X,Y),max(g(X,Y),b(X,Y)))';
const INK = `format=gbrp,geq=r='${BRIGHTEST}':g='${BRIGHTEST}':b='${BRIGHTEST}',lutrgb=${['r', 'g', 'b'].map((c) => `${c}='if(gt(val,205),0,255)'`).join(':')}`;
const hangul = (value) => value.replace(/[^가-힣]/g, '');

/** 두 문자열이 얼마나 같은지 0~1로 나타낸다(편집 거리). */
export function similarity(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length, 1);
}

async function probe(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]);
  const { streams, format } = JSON.parse(stdout);
  const video = streams.find((s) => s.codec_type === 'video') ?? {};
  const audio = streams.find((s) => s.codec_type === 'audio') ?? {};
  return {
    width: video.width, height: video.height, videoCodec: video.codec_name, pixelFormat: video.pix_fmt, frameRate: video.avg_frame_rate,
    audioCodec: audio.codec_name, sampleRate: audio.sample_rate, channels: audio.channels,
    duration: Number(format.duration), videoDuration: Number(video.duration), audioDuration: Number(audio.duration),
    sizeMB: Number((format.size / 1e6).toFixed(1)),
  };
}

/** 작업을 최대 limit개씩 동시에 처리한다. */
async function pool(items, limit, work) {
  const queue = [...items.entries()];
  await Promise.all(Array.from({ length: limit }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await work(next[1], next[0]);
  }));
}

/** 자막이 바뀌기 직전과 직후, 끝나기 직전 프레임을 OCR로 읽어 글자와 바뀌는 때를 확인한다. */
async function checkCaptions(file, captions, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const wanted = captions.flatMap((caption) => {
    const first = Math.ceil(caption.start * FPS - 1e-6);
    const last = Math.ceil(caption.end * FPS - 1e-6) - 1;
    return [first - 1, Math.min(first + 3, last), last];
  });
  // Vision은 멀쩡한 글자도 통째로 놓칠 때가 있어 세 가지로 바꿔 읽는다. 실제로 잘린 글자는 셋 다 읽지 못한다.
  const names = (i) => OCR_IMAGES.map((kind) => path.join(dir, `${String(i).padStart(3, '0')}-${kind}.png`));
  await pool(wanted, 6, (frame, i) => run('ffmpeg', ['-y', '-v', 'error',
    '-ss', Math.max(0, (frame - 0.5) / FPS).toFixed(4), '-i', file, '-filter_complex',
    `[0:v]crop=${W}:190:0:1295,split=3[a][b][c];[a]pad=${W}:590:0:200:white[pad];[b]scale=540:-1[small];[c]${INK},pad=${W}:590:0:200:white[ink]`,
    ...OCR_IMAGES.flatMap((kind, k) => ['-map', `[${kind}]`, '-frames:v', '1', names(i)[k]])]));
  const { stdout } = await run(await swiftTool('ocr'), wanted.flatMap((_, i) => names(i)));
  const read = JSON.parse(stdout).map((lines) => hangul(lines.join('')));
  return captions.map((caption, i) => {
    const expected = hangul(caption.text);
    const best = (frame) => read.slice(frame * OCR_IMAGES.length, (frame + 1) * OCR_IMAGES.length)
      .map((seen) => ({ seen, score: similarity(expected, seen) })).sort((a, b) => b.score - a.score)[0];
    const [before, after, end] = [0, 1, 2].map((k) => best(i * 3 + k));
    return {
      text: caption.text, start: caption.start, read: after.seen, match: Math.min(after.score, end.score),
      beforeMatch: i === 0 || hangul(captions[i - 1].text) === expected ? 0 : before.score,
    };
  });
}

/** 원본 내레이션과 MP4 소리를 ±0.2초 범위에서 맞춰 보고 가장 비슷한 시차(ms)를 구한다. */
export function findLag(reference, actual, rate, range = 0.2) {
  let best = { lag: 0, score: -Infinity };
  const limit = Math.round(range * rate);
  for (let lag = -limit; lag <= limit; lag++) {
    let score = 0;
    for (let i = limit; i < Math.min(reference.length, actual.length) - limit; i++) score += reference[i] * actual[i + lag];
    if (score > best.score) best = { lag, score };
  }
  return (best.lag / rate) * 1000;
}

async function audioLag(file, voice) {
  const rate = 4000;
  const decode = async (args, input) => {
    const { stdout } = await run('ffmpeg', ['-v', 'error', ...args, '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { input });
    return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength));
  };
  const { samples, sampleRate } = voice;
  const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  return findLag(await decode(['-f', 'f32le', '-ar', String(sampleRate), '-ac', '1', '-i', '-'], bytes), await decode(['-i', file]), rate);
}

export async function verify({ file, timeline, voice, dir }) {
  const media = await probe(file);
  const captions = await checkCaptions(file, timeline.captions, dir);
  const lagMs = await audioLag(file, voice);
  const loudness = await measureLoudness(file);
  const unreadable = captions.filter((c) => c.match < 0.75);
  const early = captions.filter((c) => c.beforeMatch > 0.75);
  const checks = {
    '1080×1920 H.264 yuv420p 30fps': media.width === W && media.height === H && media.videoCodec === 'h264' && media.pixelFormat === 'yuv420p' && media.frameRate === `${FPS}/1`,
    'AAC 48kHz 스테레오': media.audioCodec === 'aac' && media.sampleRate === '48000' && media.channels === 2,
    [`길이 ${LIMIT.min}~${LIMIT.max}초`]: media.duration >= LIMIT.min && media.duration <= LIMIT.max,
    '영상과 소리 길이 차이 0.1초 이하': Math.abs(media.videoDuration - media.audioDuration) <= 0.1,
    [`자막 OCR 일치 (${captions.length - unreadable.length}/${captions.length})`]: unreadable.length === 0,
    [`자막이 단어보다 먼저 나오지 않음 (${captions.length - early.length}/${captions.length})`]: early.length === 0,
    '내레이션과 MP4 소리 시차 40ms 이하': Math.abs(lagMs) <= 40,
    '음량 -16~-12.5 LUFS, 최대 -0.5dBTP 이하': loudness.input_i >= -16 && loudness.input_i <= -12.5 && loudness.input_tp <= -0.5,
  };
  return {
    passed: Object.values(checks).every(Boolean), checks, media,
    audio: { lagMs: Number(lagMs.toFixed(2)), lufs: Number(loudness.input_i), truePeakDb: Number(loudness.input_tp) },
    captions: captions.map((c) => ({ ...c, match: Number(c.match.toFixed(2)), beforeMatch: Number(c.beforeMatch.toFixed(2)) })),
  };
}
