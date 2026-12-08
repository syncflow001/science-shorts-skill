// 내레이션, 직접 합성한 효과음·배경음을 섞어 쇼츠용 음량으로 맞추는 모듈
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from './util.mjs';

const RATE = 48000;
const TAU = Math.PI * 2;
const sine = (frequency, time) => Math.sin(TAU * frequency * time);

function noiseSource(seed) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2147483648 - 1; };
}

/** 주파수가 from→to로 바뀌는 소리. 위상을 쌓아 잡음 없이 이어지게 한다. */
function sweep(length, from, to, speed, envelope) {
  let phase = 0;
  return Float32Array.from({ length: Math.round(length * RATE) }, (_, i) => {
    const time = i / RATE;
    phase += (TAU * (to + (from - to) * Math.exp(-time * speed))) / RATE;
    return Math.sin(phase) * envelope(time);
  });
}

/** 저역 필터를 거친 바람 소리. cutoff(time)은 0~1이다. */
function wind(length, cutoff, envelope) {
  const next = noiseSource(7);
  let low = 0;
  return Float32Array.from({ length: Math.round(length * RATE) }, (_, i) => {
    const time = i / RATE;
    low += (next() - low) * cutoff(time);
    return low * envelope(time);
  });
}

const tone = (length, partials) => Float32Array.from({ length: Math.round(length * RATE) }, (_, i) => {
  const time = i / RATE;
  return partials.reduce((sum, [frequency, gain, decay]) => sum + sine(frequency, time) * gain * Math.exp(-time * decay), 0) * Math.min(1, time * 800);
});

const SOUNDS = {
  pop: () => sweep(0.16, 260, 780, 45, (t) => Math.min(1, t * 600) * Math.exp(-t * 34) * 0.8),
  drip: () => sweep(0.28, 620, 1500, 22, (t) => Math.min(1, t * 900) * Math.exp(-t * 20) * 0.6),
  whoosh: () => wind(0.55, (t) => 0.04 + 0.22 * Math.sin((Math.PI * t) / 0.55), (t) => Math.sin((Math.PI * t) / 0.55) ** 2 * 1.5),
  clink: () => tone(0.7, [[2350, 0.28, 11], [3910, 0.2, 15], [5630, 0.12, 22], [7120, 0.06, 30]]),
  thud: () => sweep(0.35, 150, 48, 28, (t) => Math.min(1, t * 500) * Math.exp(-t * 13)),
  tick: () => tone(0.06, [[1900, 0.5, 90], [3100, 0.25, 130]]),
  riser: () => wind(1.0, (t) => 0.02 + 0.25 * t * t, (t) => t * t * Math.min(1, (1 - t) * 20) * 1.1),
  shimmer: () => tone(1.3, [[1046.5, 0.2, 4], [1318.5, 0.16, 4.5], [1568, 0.14, 5], [2093, 0.1, 6]]),
};
export const SFX_TYPES = Object.keys(SOUNDS);

function mixInto(track, sound, at, gain) {
  const start = Math.round(at * RATE);
  for (let i = 0; i < sound.length && start + i < track.length; i++) track[start + i] += sound[i] * gain;
}

export function effectsTrack(sfx, duration) {
  const track = new Float32Array(Math.ceil(duration * RATE));
  for (const { t, type, gain } of sfx) mixInto(track, SOUNDS[type](), t, gain * 0.4);
  return track;
}

/** 호기심을 이어 가는 잔잔한 마림바풍 배경음. 마지막에는 으뜸화음으로 끝난다. */
export function musicTrack(duration) {
  const track = new Float32Array(Math.ceil(duration * RATE));
  const chords = [[220, 261.63, 329.63, 493.88], [174.61, 261.63, 329.63, 440], [261.63, 329.63, 392, 587.33], [196, 246.94, 392, 440]];
  const pattern = [0, 2, 1, 3, 2, 1, 3, 2];
  const step = 0.3;
  const ending = duration - 2;
  for (let i = 0; i * step < ending; i++) {
    const chord = chords[Math.floor(i / 8) % chords.length];
    const frequency = chord[pattern[i % 8]];
    mixInto(track, tone(0.6, [[frequency, 0.5, 8], [frequency * 4, 0.1, 22]]), i * step, i % 4 === 0 ? 0.5 : 0.3);
    if (i % 8 === 0) mixInto(track, tone(2.2, [[chord[0] / 2, 0.5, 1.6]]), i * step, 0.45);
  }
  for (const frequency of [130.81, 261.63, 329.63, 392, 523.25]) mixInto(track, tone(2, [[frequency, 0.4, 2], [frequency * 4, 0.04, 12]]), ending, 0.4);
  return track;
}

/** 문장 음성을 타임라인 위치에 놓은 내레이션 트랙을 만든다. */
export function narrationTrack(timeline, clips) {
  const { sampleRate } = clips[0];
  const samples = new Float32Array(Math.ceil(timeline.duration * sampleRate));
  for (const scene of timeline.scenes) for (const line of scene.lines) samples.set(clips[line.clip].samples, Math.round(line.start * sampleRate));
  return { samples, sampleRate };
}

const save = (file, samples) => writeFileSync(file, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));

export async function measureLoudness(file) {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']);
  return JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
}

export async function mixAudio({ timeline, clips, sfx, dir }) {
  const file = (name) => path.join(dir, name);
  const voice = narrationTrack(timeline, clips);
  save(file('voice.f32'), voice.samples);
  save(file('sfx.f32'), effectsTrack(sfx, timeline.duration));
  save(file('music.f32'), musicTrack(timeline.duration));
  const raw = (name, rate) => ['-f', 'f32le', '-ar', String(rate), '-ac', '1', '-i', file(name)];
  const graph = [
    `[0]aresample=${RATE},highpass=f=80,equalizer=f=260:t=q:w=1:g=-2,equalizer=f=3200:t=q:w=1:g=3,acompressor=threshold=0.12:ratio=3:attack=5:release=80:makeup=2,asplit[voice][key]`,
    '[1]volume=0.16[music]',
    '[music][key]sidechaincompress=threshold=0.03:ratio=5:attack=15:release=350[bed]',
    '[voice][bed][2]amix=inputs=3:normalize=0:duration=first,alimiter=limit=0.8:level=0,aformat=channel_layouts=stereo[out]',
  ].join(';');
  await run('ffmpeg', ['-y', '-v', 'error', ...raw('voice.f32', voice.sampleRate), ...raw('music.f32', RATE), ...raw('sfx.f32', RATE),
    '-filter_complex', graph, '-map', '[out]', '-ar', String(RATE), '-c:a', 'pcm_f32le', file('mix.wav')]);
  const m = await measureLoudness(file('mix.wav'));
  const normalize = `loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  await run('ffmpeg', ['-y', '-v', 'error', '-i', file('mix.wav'), '-af', normalize, '-ar', String(RATE), '-c:a', 'pcm_s16le', file('final.wav')]);
  return { mix: file('final.wav'), voice };
}
