// 검토 페이지가 대기·완료 영상을 나누고, 승인·보류를 규칙대로 받는지 확인하는 테스트
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decide, reviewList } from '../src/review.mjs';

function runs(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-'));
  for (const [name, meta, hasVideo = true] of entries) {
    fs.mkdirSync(path.join(dir, name));
    if (hasVideo) fs.writeFileSync(path.join(dir, name, 'final.mp4'), 'x');
    if (meta) fs.writeFileSync(path.join(dir, name, 'upload.json'), JSON.stringify(meta));
  }
  return dir;
}

test('미리보기만 있는 영상은 확인 대기, uploaded가 있으면 올린 영상, final.mp4가 없으면 뺀다', () => {
  const dir = runs([['a', { title: '대기' }], ['b', { title: '올림', uploaded: { url: 'u' } }], ['c', null], ['d', { title: '영상 없음' }, false]]);
  const { pending, done } = reviewList(dir);
  assert.deepEqual(pending.map((i) => i.name), ['a']);
  assert.deepEqual(done.map((i) => i.name), ['b']);
});

test('승인은 미리보기 때 영상과 같을 때만, 보류는 사유가 있을 때만 받는다', () => {
  const now = new Date('2026-12-04T01:00:00Z');
  const dir = runs([['a', { title: 't', sha256: 'abc', publishAt: '2026-12-04T02:30:00Z' }], ['b', { uploaded: { url: 'u' }, sha256: 'x' }]]);
  assert.match(decide(dir, 'a', { action: 'approve', sha: 'old' }, now).error, /바뀌었/);
  assert.match(decide(dir, 'b', { action: 'approve', sha: 'x' }, now).error, /대기 중인 영상이 아니/);
  assert.match(decide(dir, 'a', { action: 'hold', reason: '  ' }, now).error, /사유/);
  assert.equal(decide(dir, 'a', { action: 'hold', reason: '자막이 늦어요' }, now).meta.review.reason, '자막이 늦어요');
  const ok = decide(dir, 'a', { action: 'approve', sha: 'abc' }, now).meta;
  assert.equal(ok.review.status, 'approved');
  assert.equal(ok.publishAt, '2026-12-04T02:30:00Z');
});

test('예약 시각이 1분 안이거나 지났으면 승인할 때 바로 공개로 바꾼다', () => {
  const dir = runs([['a', { sha256: 'abc', publishAt: '2026-12-04T02:30:00Z' }]]);
  const meta = decide(dir, 'a', { action: 'approve', sha: 'abc' }, new Date('2026-12-04T02:29:30Z')).meta;
  assert.equal(meta.publishAt, null);
  assert.match(meta.review.note, /바로 공개/);
});

test('지금 공개는 대기 영상이면 예약을 지우고 승인, 예약 업로드된 영상이면 바로 공개로 넘긴다', () => {
  const now = new Date('2026-12-04T01:00:00Z');
  const dir = runs([
    ['a', { sha256: 'abc', publishAt: '2026-12-05T02:30:00Z' }],
    ['b', { publishAt: '2026-12-05T02:30:00Z', uploaded: { url: 'u', privacy: 'private' } }],
    ['c', { publishAt: null, uploaded: { url: 'u', privacy: 'public' } }],
  ]);
  assert.match(decide(dir, 'a', { action: 'now', sha: 'old' }, now).error, /바뀌었/);
  const a = decide(dir, 'a', { action: 'now', sha: 'abc' }, now).meta;
  assert.equal(a.publishAt, null);
  assert.equal(a.review.status, 'approved');
  assert.match(a.review.note, /바로 공개/);
  assert.equal(decide(dir, 'b', { action: 'now' }, now).publishNow, true);
  assert.match(decide(dir, 'c', { action: 'now' }, now).error, /이미 공개/);
  assert.match(decide(dir, 'b', { action: 'approve', sha: 'x' }, now).error, /대기 중인 영상이 아니/);
});
