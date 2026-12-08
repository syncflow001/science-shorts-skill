// 직접 녹음을 문장으로 나누고 단어 시각과 원래 단어를 붙이는 계산을 확인하는 테스트
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchOldWords, splitSentences, spreadWords, voicedRegions } from '../src/recording.mjs';

test('조용한 곳은 소리 구간에서 빼고, 아주 짧은 소리는 버린다', () => {
  const db = [...Array(20).fill(-60), ...Array(30).fill(-20), ...Array(20).fill(-60), -20, ...Array(20).fill(-60)];
  assert.deepEqual(voicedRegions(db).map((r) => r.map((t) => Number(t.toFixed(2)))), [[0.2, 0.5]]);
});

test('잡음을 지운 녹음에서는 큰 말소리보다 30dB 넘게 작은 숨소리를 말로 보지 않는다', () => {
  const db = [...Array(40).fill(-68), ...Array(30).fill(-10), ...Array(20).fill(-48), ...Array(30).fill(-10)];
  assert.equal(voicedRegions(db).length, 2);
});

test('가장 긴 쉼에서 문장을 나누고, 문장 안의 쉼은 남긴다', () => {
  const regions = [[0, 1], [1.3, 2], [3, 4], [5.2, 6]];
  const { sentences, shortestBreak, longestInside } = splitSentences(regions, 3);
  assert.deepEqual(sentences.map((s) => [s.start, s.end]), [[0, 2], [3, 4], [5.2, 6]]);
  assert.deepEqual(sentences[0].parts, [[0, 1], [1.3, 2]]);
  assert.equal(shortestBreak, 1);
  assert.ok(Math.abs(longestInside - 0.3) < 1e-9);
  assert.throws(() => splitSentences(regions, 5), /문장 5개/);
});

test('단어 시각은 글자 수 비율로 나누되 문장 안의 쉼을 건너뛴다', () => {
  const words = spreadWords('가나 다라마, 바', [[0, 1], [1.5, 2]], 2.1);
  assert.deepEqual(words.map((w) => w.text), ['가나', '다라마,', '바']);
  assert.deepEqual(words.map((w) => Number(w.start.toFixed(2))), [0, 0.5, 1.75]);
  assert.equal(words[2].end, 2.1);
});

test('바뀐 단어에는 원래 단어를 붙이고, 새로 넣은 단어에는 붙이지 않는다', () => {
  const words = '공기에는 물, 즉 수증기가 있습니다.'.split(' ').map((text) => ({ text, start: 0, end: 0 }));
  const matched = matchOldWords('공기에는 물, 수증기가 있어요.', words);
  assert.deepEqual(matched.map((w) => w.was ?? null), [null, null, null, null, '있어요.']);
});

test('복제 목소리 문장 끝은 0으로 줄어들고, 앞부분은 그대로다', async () => {
  const { fadeOut } = await import('../src/voice.mjs');
  const clip = fadeOut(new Float32Array(1000).fill(0.5), 1000, 0.1);
  assert.equal(clip[0], 0.5);
  assert.equal(clip[899], 0.5);
  assert.equal(clip[999], 0);
  assert.ok(clip[950] > 0 && clip[950] < 0.5);
});
