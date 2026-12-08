// YouTube 업로드 정보 초안과 확인 없이 올라가지 않게 막는 규칙을 확인하는 테스트
import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmProblem, draftMetadata, parseSchedule } from '../src/youtube.mjs';

const report = {
  title: '보고서 제목',
  question: '물은 어디서 왔을까요?',
  answer: '공기에서 왔어요.',
  sources: [{ url: 'https://a.example/1' }, { url: 'https://a.example/1' }, { url: 'https://b.example/2' }],
};

test('제목은 < >를 뺀 질문이고, 설명에는 출처 목록을 넣지 않는다', () => {
  const meta = draftMetadata({ ...report, question: '컵 <바깥>은 왜 젖을까?' }, { voice: 'clone' });
  assert.equal(meta.title, '컵 바깥은 왜 젖을까?');
  assert.doesNotMatch(meta.description, /example/);
  assert.match(meta.description, /#Shorts/);
  assert.equal(meta.madeForKids, false);
});

test('복제 목소리만 합성 콘텐츠로 표시하고, 직접 녹음과 Yuna는 표시하지 않는다', () => {
  assert.equal(draftMetadata(report, { voice: 'clone' }).syntheticMedia, true);
  assert.equal(draftMetadata(report, { voice: 'clone', narration: { audio: 'a.m4a' } }).syntheticMedia, false);
  assert.equal(draftMetadata(report, { voice: 'yuna' }).syntheticMedia, false);
});

test('미리보기를 보지 않았거나 영상이 바뀌었으면 --confirm으로도 올리지 않는다', () => {
  assert.match(confirmProblem(null, 'abc'), /미리보기를 보지 않았/);
  assert.match(confirmProblem({ sha256: 'old' }, 'new'), /영상이 바뀌었/);
  assert.equal(confirmProblem({ sha256: 'abc' }, 'abc'), null);
});

test('예약 시각은 읽을 수 있고 15분 뒤 이후여야 한다', () => {
  assert.throws(() => parseSchedule('내일 저녁'), /읽지 못했/);
  assert.throws(() => parseSchedule('2020-01-01 10:00'), /15분 뒤/);
  assert.match(parseSchedule('2099-01-01 18:00'), /^2099-01-01T/);
});

test('정해 둔 채널 핸들만 같은 채널로 본다', async () => {
  const { sameChannel } = await import('../src/youtube.mjs');
  assert.ok(sameChannel('@과학채널', '@과학채널'));
  assert.ok(sameChannel(encodeURIComponent('@과학채널'), '@과학채널'));
  assert.ok(sameChannel('@Abc', '@abc'));
  assert.ok(!sameChannel('@other-channel', '@과학채널'));
  assert.ok(!sameChannel(undefined, '@과학채널'));
});
