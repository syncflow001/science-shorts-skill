// 완성본을 YouTube에 올리는 명령. 미리보기를 먼저 보여 주고, 사용자가 확인했을 때만 올린다.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { log, run } from './util.mjs';

const CONFIG = process.env.SHORTS_CONFIG_DIR ?? path.join(os.homedir(), '.config/science-shorts');
// 올리기와, 올리기 전에 로그인한 채널이 맞는지 보는 읽기 권한만 받는다.
// youtube(관리) 권한은 올린 영상의 예약을 풀고 바로 공개할 때 쓴다(upload --now)
const SCOPE = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube';
// 이 채널이 아니면 올리지 않는다. Google 계정에 채널이 여럿이면 엉뚱한 채널에 올라가기 쉬워서 둔 안전장치다.
export const CHANNEL = process.env.SHORTS_CHANNEL;
const SCIENCE_CATEGORY = '28'; // 과학기술
export const PRIVACY = { public: '공개', unlisted: '일부 공개', private: '비공개' };

const clean = (text) => text.replace(/[<>]/g, '');
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * 업로드 정보 초안. 올리기 전에 Claude가 사용자의 규칙대로 다시 쓴다(2026-12-03 결정).
 * 제목은 누르고 싶게 궁금증을 일으키는 질문, 설명은 출처 없이 공감 가는 짧은 글에 내 이야기 한 스푼.
 */
export function draftMetadata(report, job) {
  const description = [report.question, '', '#Shorts #과학 #과학상식'].join('\n');
  return {
    title: clean(report.question).slice(0, 100),
    description: clean(description),
    tags: ['과학', '과학상식', '쇼츠'],
    categoryId: SCIENCE_CATEGORY,
    privacy: 'public',
    publishAt: null,
    madeForKids: false,
    // 사람 목소리를 복제해 내레이션을 만들었으면 YouTube의 '변경되거나 합성된 콘텐츠'로 표시한다.
    syntheticMedia: !job.narration && job.voice === 'clone',
  };
}

/** 미리보기를 본 영상 그대로일 때만 --confirm으로 올릴 수 있다. */
export function confirmProblem(saved, hash) {
  if (!saved) return '아직 미리보기를 보지 않았습니다. --confirm 없이 먼저 실행해 미리보기를 확인해 주세요.';
  if (saved.sha256 !== hash) return '미리보기를 본 뒤 영상이 바뀌었습니다. --confirm 없이 다시 실행해 미리보기를 확인해 주세요.';
  return null;
}

/** 채널 핸들이 같은지 본다. YouTube는 핸들을 소문자나 URL 인코딩으로 줄 수 있다. */
export function sameChannel(handle, expected = CHANNEL) {
  const normalize = (value) => decodeURIComponent(value ?? '').trim().toLowerCase().replace(/^@?/, '@');
  return normalize(handle) === normalize(expected);
}

/** "2026-12-03 18:00"처럼 이 Mac 시각으로 적은 예약 시각을 ISO 문자열로 바꾼다. */
export function parseSchedule(value) {
  const time = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(time.getTime())) throw new Error(`예약 시각을 읽지 못했습니다: ${value} (예: "2026-12-03 18:00")`);
  if (time.getTime() < Date.now() + 15 * 60000) throw new Error('예약 시각은 지금부터 15분 뒤 이후여야 합니다.');
  return time.toISOString();
}

function preview(meta, file) {
  const when = meta.publishAt ? `${new Date(meta.publishAt).toLocaleString('ko-KR')} 예약 공개` : PRIVACY[meta.privacy];
  return [
    '━━━━━━━━ YouTube 업로드 미리보기 ━━━━━━━━',
    `채널: ${CHANNEL} (올리기 직전에 로그인한 채널이 맞는지 확인)`,
    `영상: ${file}`,
    `제목: ${meta.title}`,
    `공개 범위: ${when}`,
    `아동용: ${meta.madeForKids ? '예' : '아니요'}   합성 콘텐츠 표시: ${meta.syntheticMedia ? '예 (복제 목소리)' : '아니요'}`,
    `태그: ${meta.tags.join(', ')}`,
    '설명:',
    ...meta.description.split('\n').map((line) => `  ${line}`),
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
  ].join('\n');
}

function client() {
  const file = path.join(CONFIG, 'client_secret.json');
  if (!existsSync(file)) throw new Error(`YouTube 연결 파일이 없습니다: ${file}\nREADME의 'YouTube 업로드'를 따라 OAuth 클라이언트 JSON을 넣어 주세요.`);
  const { installed } = JSON.parse(readFileSync(file, 'utf8'));
  if (!installed) throw new Error('OAuth 클라이언트 유형이 데스크톱 앱이 아닙니다.');
  return installed;
}

async function tokenRequest(params) {
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(params) });
  const data = await response.json();
  if (response.ok) return data;
  throw Object.assign(new Error(`Google 로그인 오류: ${data.error} ${data.error_description ?? ''}`), { code: data.error });
}

/** 브라우저로 Google 로그인을 받는다. 이 Mac의 127.0.0.1로만 돌아오고 PKCE로 가로채기를 막는다. */
async function login({ client_id, client_secret }) {
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  const params = {
    client_id, redirect_uri: redirect, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  log('브라우저가 열리면 YouTube 채널의 Google 계정으로 로그인해 주세요.');
  await run('open', [url.toString()]);
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('5분 안에 로그인을 마치지 않아 멈췄습니다.')), 5 * 60000);
    server.on('request', (request, response) => {
      const query = new URL(request.url, redirect).searchParams;
      if (!query.has('code') && !query.has('error')) return response.end(); // 브라우저가 따로 여는 아이콘 요청
      const ok = query.get('state') === state && query.get('code');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(ok ? '로그인 완료. 이 창을 닫아도 됩니다.' : '로그인 실패. 터미널을 확인해 주세요.');
      clearTimeout(timer);
      if (ok) resolve(query.get('code'));
      else reject(new Error(`로그인 실패: ${query.get('error') ?? '응답이 이 요청과 맞지 않습니다'}`));
    });
  }).finally(() => server.close());
  return tokenRequest({ code, client_id, client_secret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier });
}

/** 저장된 로그인으로 접근 토큰을 받는다. 만료됐으면(테스트 앱은 7일) 다시 로그인한다. */
async function accessToken() {
  const app = client();
  const file = path.join(CONFIG, 'youtube-token.json');
  if (existsSync(file)) {
    const { refresh_token, scope = '' } = JSON.parse(readFileSync(file, 'utf8'));
    if (SCOPE.split(' ').some((s) => !scope.split(' ').includes(s))) log('YouTube 권한이 바뀌어 다시 로그인합니다.');
    else try {
      return (await tokenRequest({ client_id: app.client_id, client_secret: app.client_secret, refresh_token, grant_type: 'refresh_token' })).access_token;
    } catch (error) {
      if (error.code !== 'invalid_grant') throw error;
      log('YouTube 로그인이 만료되어 다시 로그인합니다.');
    }
  }
  const token = await login(app);
  if (!token.refresh_token) throw new Error('Google이 갱신 토큰을 주지 않았습니다. 다시 시도해 주세요.');
  mkdirSync(CONFIG, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ refresh_token: token.refresh_token, scope: token.scope, savedAt: new Date().toISOString() }), { mode: 0o600 });
  return token.access_token;
}

/** 로그인한 채널이 CHANNEL이 아니면 로그인 정보를 지우고 멈춘다. 다음 실행 때 채널을 다시 고르게 된다. */
async function checkChannel(token) {
  const response = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${token}` } });
  const data = await response.json();
  const channel = data.items?.[0]?.snippet;
  if (response.ok && sameChannel(channel?.customUrl)) return log(`채널 확인: ${channel.title} (${channel.customUrl})`);
  rmSync(path.join(CONFIG, 'youtube-token.json'), { force: true });
  const found = response.ok ? (channel ? `${channel.title} (${channel.customUrl})` : '채널 없음') : `확인 실패 ${response.status}: ${data.error?.message}`;
  throw new Error(`로그인한 채널이 ${CHANNEL}이 아니라서 올리지 않았습니다: ${found}\n다시 실행해 Google 로그인 화면에서 ${CHANNEL} 채널을 골라 주세요.`);
}

async function uploadVideo(file, meta) {
  const token = await accessToken();
  await checkChannel(token);
  const bytes = readFileSync(file);
  const resource = {
    snippet: { title: meta.title, description: meta.description, tags: meta.tags, categoryId: meta.categoryId, defaultLanguage: 'ko', defaultAudioLanguage: 'ko' },
    status: {
      privacyStatus: meta.publishAt ? 'private' : meta.privacy,
      ...(meta.publishAt && { publishAt: meta.publishAt }),
      selfDeclaredMadeForKids: meta.madeForKids,
      containsSyntheticMedia: meta.syntheticMedia,
    },
  };
  const start = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(bytes.length) },
    body: JSON.stringify(resource),
  });
  if (!start.ok) throw new Error(`업로드를 시작하지 못했습니다 (${start.status}): ${await start.text()}`);
  log(`영상 보내는 중 (${(bytes.length / 1e6).toFixed(1)}MB)`);
  const response = await fetch(start.headers.get('location'), { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: bytes });
  const data = await response.json();
  if (!response.ok) throw new Error(`업로드에 실패했습니다 (${response.status}): ${JSON.stringify(data.error ?? data)}`);
  return data;
}

/** 공개 예약으로 이미 올린 영상을 예약 시각을 기다리지 않고 지금 공개한다. */
async function publishNow(meta, metaFile) {
  const token = await accessToken();
  await checkChannel(token);
  const response = await fetch('https://www.googleapis.com/youtube/v3/videos?part=status', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ id: meta.uploaded.id, status: { privacyStatus: 'public', selfDeclaredMadeForKids: meta.madeForKids, containsSyntheticMedia: meta.syntheticMedia } }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`바로 공개하지 못했습니다 (${response.status}): ${JSON.stringify(data.error ?? data)}`);
  writeFileSync(metaFile, JSON.stringify({ ...meta, publishAt: null, uploaded: { ...meta.uploaded, privacy: data.status?.privacyStatus, publishedNowAt: new Date().toISOString() } }, null, 2));
  log(`지금 공개했습니다: ${meta.uploaded.url} (${PRIVACY[data.status?.privacyStatus] ?? data.status?.privacyStatus})`);
}

/** ./shorts upload runs/<폴더> [--privacy public|unlisted|private] [--at "2026-12-03 18:00"] [--confirm] [--now] */
export async function uploadCommand(dir, { privacy, at, confirm, now }) {
  if (!CHANNEL) throw new Error('올릴 채널 핸들을 SHORTS_CHANNEL에 넣어 주세요. 예: export SHORTS_CHANNEL=@내채널');
  const file = path.join(dir, 'final.mp4');
  const report = JSON.parse(readFileSync(path.join(dir, 'report.json'), 'utf8'));
  if (!existsSync(file) || !report.qa?.passed) throw new Error('완성본 검사를 통과한 final.mp4가 없는 작업 폴더입니다.');
  const job = JSON.parse(readFileSync(path.join(dir, 'job.json'), 'utf8'));
  const metaFile = path.join(dir, 'upload.json');
  const saved = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : null;
  if (saved?.uploaded) return now ? publishNow(saved, metaFile) : log(`이미 올렸습니다: ${saved.uploaded.url}`);
  if (privacy && !PRIVACY[privacy]) throw new Error(`--privacy는 ${Object.keys(PRIVACY).join(', ')} 중 하나입니다.`);
  if (confirm && (privacy || at)) throw new Error('--confirm과 함께 설정을 바꾸면 미리보기와 달라집니다. 설정을 바꾼 미리보기를 먼저 확인해 주세요.');

  const hash = sha256(file);
  const problem = confirm ? confirmProblem(saved, hash) : null;
  const meta = { ...(saved ?? draftMetadata(report, job)), ...(privacy && { privacy }), ...(at && { publishAt: parseSchedule(at) }) };
  writeFileSync(metaFile, JSON.stringify({ ...meta, sha256: hash }, null, 2));
  console.log(preview(meta, file));
  if (problem) throw new Error(problem);

  let approved = Boolean(confirm);
  if (!approved && process.stdin.isTTY) {
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    approved = (await prompt.question("올리려면 '올려'를 입력하세요 (다른 입력은 취소): ")).trim() === '올려';
    prompt.close();
  }
  if (!approved) return log(`올리지 않았습니다. 제목과 설명은 ${metaFile}에서 고칠 수 있습니다. 확인했으면 --confirm을 붙여 다시 실행하세요.`);

  const video = await uploadVideo(file, meta);
  const url = `https://www.youtube.com/shorts/${video.id}`;
  writeFileSync(metaFile, JSON.stringify({ ...meta, sha256: hash, uploaded: { id: video.id, url, privacy: video.status?.privacyStatus, at: new Date().toISOString() } }, null, 2));
  log(`올렸습니다: ${url} (${PRIVACY[video.status?.privacyStatus] ?? video.status?.privacyStatus})`);
}
