// 자막 시각 계산과 추가 과금 차단을 확인하는 테스트
import assert from 'node:assert/strict';
import test from 'node:test';
import { billingProblem, subscriptionEnv } from '../src/claude.mjs';
import { alignWords, buildTimeline, GAP, toSrt, trimRange } from '../src/timeline.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test('앞뒤 무음을 잘라낸다', () => {
  const samples = new Float32Array(1000);
  samples.fill(0.5, 400, 600);
  assert.deepEqual(trimRange(samples, 1000), [380, 659]);
  assert.deepEqual(trimRange(new Float32Array(10), 1000), [0, 10]);
});

test('단어 시각에서 잘라낸 앞부분을 빼고, 마커가 없는 단어는 사이를 채운다', () => {
  const words = alignWords('가나 다라 마바', [{ index: 0, time: 0.1 }, { index: 6, time: 1.1 }], 0.1, 1.5);
  assert.deepEqual(words.map((w) => w.text), ['가나', '다라', '마바']);
  [0, 0.5, 1].forEach((start, i) => near(words[i].start, start));
  near(words[2].end, 1.5);
});

test('장면은 빈틈없이 이어지고 자막은 첫 단어 시각에 시작한다', () => {
  const script = {
    title: 't', style: { accent: '#fff' },
    scenes: [
      { id: 'a', lines: [{ phrases: ['하나 둘', '셋'], pause_after: 1 }] },
      { id: 'b', lines: [{ phrases: ['넷'] }] },
    ],
  };
  const clips = [
    { duration: 3, words: [{ text: '하나', start: 0, end: 1 }, { text: '둘', start: 1, end: 2 }, { text: '셋', start: 2, end: 3 }] },
    { duration: 1, words: [{ text: '넷', start: 0, end: 1 }] },
  ];
  const { scenes, captions, duration } = buildTimeline(script, clips);
  assert.equal(scenes[0].start, 0);
  assert.equal(scenes[0].end, scenes[1].start);
  assert.equal(scenes[1].end, duration);
  near(captions[1].start, GAP.lead + 2);
  near(captions[0].end, captions[1].start);
  near(captions[1].end, GAP.lead + 3.3); // 쉬는 동안에는 자막을 오래 남기지 않는다.
  near(duration, GAP.lead + 3 + 1 + GAP.scene + 1 + GAP.tail);
  assert.match(toSrt(captions), /^1\n00:00:00,080 --> 00:00:02,080\n하나 둘\n/);
});

test('API 키와 상위 세션 변수는 넘기지 않고 구독 토큰은 남긴다', () => {
  const env = subscriptionEnv({ PATH: 'p', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 't' });
  assert.deepEqual(env, { PATH: 'p', CLAUDE_CODE_OAUTH_TOKEN: 't' });
});

test('추가 과금 신호를 알아챈다', () => {
  assert.ok(billingProblem({ type: 'rate_limit_event', rate_limit_info: { isUsingOverage: true } }));
  assert.ok(billingProblem({ type: 'system', subtype: 'init', apiKeySource: 'ANTHROPIC_API_KEY' }));
  assert.equal(billingProblem({ type: 'system', subtype: 'init', apiKeySource: 'none' }), null);
  assert.equal(billingProblem({ type: 'rate_limit_event', rate_limit_info: { isUsingOverage: false } }), null);
});
