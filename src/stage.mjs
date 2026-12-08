// 격리된 브라우저에서 장면 코드를 실행해 검사용 화면과 최종 프레임을 얻는 모듈
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { FPS, H, ROOT, W, log } from './util.mjs';

const ORIGIN = 'http://stage.local';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.woff2': 'font/woff2' };
const LOAD_MS = 90_000;
const FRAME_MS = 20_000;
// route는 HTTP와 WebSocket만 막는다. WebRTC(UDP)와 이름 조회는 브라우저 설정으로 따로 막는다.
const ISOLATION = ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp', '--host-resolver-rules=MAP * ~NOTFOUND'];
const PUBLIC = ['web/', 'node_modules/three/', 'node_modules/pretendard/'];

/** 장면 코드가 볼 수 있는 파일만 실제 경로로 바꾼다. 그 밖의 요청은 null(차단)이다. */
export function resolveRequest(url, sceneFile) {
  const { origin, pathname } = new URL(url);
  if (origin !== ORIGIN) return null;
  if (pathname === '/scene.mjs') return sceneFile;
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; } // '/%'처럼 잘못된 주소
  const relative = path.posix.normalize(decoded).slice(1);
  return PUBLIC.some((prefix) => relative.startsWith(prefix)) ? path.join(ROOT, relative) : null;
}

/** page.evaluate에는 제한 시간이 없어, 장면 코드의 무한 반복으로 프로그램이 멈추지 않게 한다. */
function withDeadline(promise, ms, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: ${ms / 1000}초 안에 끝나지 않음(무한 반복이나 너무 무거운 코드인지 확인)`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export async function openStage(timeline, sceneFile) {
  const browser = await chromium.launch({
    channel: 'chromium', chromiumSandbox: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--force-color-profile=srgb', ...ISOLATION],
  });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: W, height: H }, serviceWorkers: 'block' });
    await context.addInitScript(() => {
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) delete globalThis[name];
    });
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const file = resolveRequest(route.request().url(), sceneFile);
      const body = file && await readFile(file).catch(() => null);
      if (body) return route.fulfill({ body, contentType: TYPES[path.extname(file)] ?? 'application/octet-stream' });
      if (!route.request().url().endsWith('/favicon.ico')) errors.push(`차단되었거나 없는 파일: ${route.request().url()}`);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);
    page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`${ORIGIN}/web/stage.html`);
    await page.waitForFunction(() => window.stageReady);
    const sfx = await withDeadline(
      page.evaluate(([data, url]) => window.stage.load(data, url), [timeline, `${ORIGIN}/scene.mjs`]), LOAD_MS, '장면 불러오기');
    return { page, sfx, errors, close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw new Error([error.message, ...errors].join('\n'));
  }
}

export const inspect = (stage, t) =>
  withDeadline(stage.page.evaluate((time) => window.stage.inspect(time), t), FRAME_MS, `${t.toFixed(2)}초 화면`);

/** 이미지를 뽑지 않고 여러 시각의 글자 위치만 빠르게 검사한다. 결과는 [시각, 문제 목록] 배열이다. */
export const checkText = (stage, times) =>
  withDeadline(stage.page.evaluate((list) => window.stage.checkText(list), times), FRAME_MS, `${times[0].toFixed(2)}초부터 글자 검사`);

/** 모든 프레임을 차례로 그려 JPEG Buffer로 내보낸다. */
export async function* frames(stage, duration) {
  const total = Math.ceil(duration * FPS);
  for (let i = 0; i < total; i++) {
    if (i % 150 === 0) log(`렌더링 ${i}/${total} 프레임`);
    const frame = stage.page.evaluate((t) => window.stage.frame(t), i / FPS);
    yield Buffer.from(await withDeadline(frame, FRAME_MS, `${i}번 프레임`), 'base64');
  }
  if (stage.errors.length) throw new Error(`렌더링 중 오류:\n${stage.errors.slice(0, 5).join('\n')}`);
}
