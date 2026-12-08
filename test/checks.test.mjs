// 대본 규칙, 정지 화면, 음성 시차, 파일 접근 제한을 확인하는 테스트
import assert from 'node:assert/strict';
import test from 'node:test';
import { effectsTrack, musicTrack, SFX_TYPES } from '../src/audio.mjs';
import { findLag, similarity } from '../src/qa.mjs';
import { lintScript } from '../src/script.mjs';
import { resolveRequest } from '../src/stage.mjs';
import { motionProblems } from '../src/visual.mjs';

const roles = ['hook', 'question', 'test', 'reveal', 'answer'];
const goodScript = () => ({
  style: { palette: ['#112233'], accent: '#FFD60A' },
  claims: [{ url: 'https://a.org', quote: 'q' }, { url: 'https://b.org', quote: 'q' }],
  scenes: roles.map((role, i) => ({
    id: `s${i + 1}`, role, disclosure: ['test', 'reveal'].includes(role) ? 'reenactment' : 'none',
    lines: [{ phrases: ['짧은 문장이에요.'], pause_after: 0 }],
  })),
});

test('올바른 대본은 통과하고 어긴 규칙은 각각 잡아낸다', () => {
  assert.deepEqual(lintScript(goodScript()), []);
  const bad = goodScript();
  bad.scenes[0].lines[0].phrases = ['이 구절은 너무 길어서 잘려요', '온도 3도'];
  bad.scenes[2].disclosure = 'none';
  bad.scenes[3].role = 'principle';
  const text = lintScript(bad).join('\n');
  for (const expected of ['너무 길어서', '온도 3도', 's3의 disclosure', 'reveal 장면이 없다']) assert.match(text, new RegExp(expected));
});

test('멈춘 화면과 빈 화면을 찾는다', () => {
  const frame = (shift) => Array.from({ length: 100 }, (_, i) => ((i + shift) % 10) * 20);
  const moving = Array.from({ length: 12 }, (_, i) => ({ t: i * 0.25, thumb: frame(i) }));
  assert.deepEqual(motionProblems(moving), []);
  assert.match(motionProblems(moving.map((s) => ({ ...s, thumb: frame(0) }))).join(), /멈춰/);
  assert.match(motionProblems([{ t: 0, thumb: Array(100).fill(9) }]).join(), /비어/);
});

test('장면 코드는 허용한 파일만 읽을 수 있다', () => {
  assert.equal(resolveRequest('http://stage.local/scene.mjs', '/x/scene.mjs'), '/x/scene.mjs');
  assert.match(resolveRequest('http://stage.local/web/kit.js', ''), /web\/kit\.js$/);
  for (const url of ['https://example.com/a.js', 'http://stage.local/package.json', 'http://stage.local/web/..%2fpackage.json', 'http://stage.local/web/%2e%2e/src/main.mjs', 'http://stage.local/%'])
    assert.equal(resolveRequest(url, ''), null, url);
});

test('소리 시차의 방향과 크기를 구한다', () => {
  const rate = 1000;
  const source = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i * i * 0.0007));
  const late = new Float32Array(4000);
  late.set(source.subarray(0, 3950), 50);
  assert.equal(findLag(source, late, rate), 50);
  assert.equal(findLag(source, source, rate), 0);
});

test('OCR 결과와 자막이 얼마나 같은지 구한다', () => {
  assert.equal(similarity('물방울', '물방울'), 1);
  assert.ok(similarity('물방울', '물방을') > 0.6);
  assert.equal(similarity('물방울', ''), 0);
});

test('효과음과 배경음은 길이가 맞고 잘못된 값이 없다', () => {
  for (const track of [effectsTrack(SFX_TYPES.map((type, i) => ({ t: i * 0.2, type, gain: 1 })), 3), musicTrack(6)]) {
    assert.ok(track.every((v) => Number.isFinite(v) && Math.abs(v) < 3));
    assert.ok(track.some((v) => Math.abs(v) > 0.01));
  }
});
