// 올리기 전 영상과 제목·설명을 아이폰에서 보고 승인·보류하는 검토 페이지 서버 (127.0.0.1에서만 열림, 휴대폰에서는 Tailscale serve로 본다)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const RUNS = path.join(ROOT, 'runs');
const running = new Set();

const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const kst = (iso) => new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** 미리보기를 만든(upload.json이 있는) 작업 폴더를 확인 대기 → 최근 업로드 순으로 돌려준다. 영상은 실제로 올라갈 final.mp4다. */
export function reviewList(runsDir = RUNS) {
  const items = fs.readdirSync(runsDir).flatMap((name) => {
    const metaFile = path.join(runsDir, name, 'upload.json');
    const meta = read(metaFile);
    const video = path.join(runsDir, name, 'final.mp4');
    if (!meta || !fs.existsSync(video)) return [];
    return [{ name, meta, video, mtime: fs.statSync(metaFile).mtimeMs }];
  });
  const when = (i) => (i.meta.publishAt ? Date.parse(i.meta.publishAt) : i.mtime);
  const pending = items.filter((i) => !i.meta.uploaded).sort((a, b) => when(a) - when(b));
  const done = items.filter((i) => i.meta.uploaded).sort((a, b) => b.mtime - a.mtime).slice(0, 4);
  return { pending, done };
}

/** 승인·보류·지금 공개를 upload.json에 남긴다. 승인은 미리보기 때의 영상(sha256)과 같을 때만 받는다. */
export function decide(runsDir, name, { action, sha, reason }, now = new Date()) {
  const { pending, done } = reviewList(runsDir);
  const item = pending.find((i) => i.name === name);
  if (!item) {
    // 예약 공개로 이미 올린 영상은 '지금 공개'만 받는다(upload --now)
    const up = action === 'now' && done.find((i) => i.name === name);
    if (!up) return { error: '확인 대기 중인 영상이 아니에요.' };
    if (!scheduled(up.meta)) return { error: '이미 공개된 영상이에요.' };
    return { item: up, publishNow: true };
  }
  if (action === 'hold') {
    const text = String(reason ?? '').trim().slice(0, 2000);
    if (!text) return { error: '보류 사유를 적어 주세요.' };
    return { item, meta: { ...item.meta, review: { status: 'held', reason: text, at: now.toISOString() } } };
  }
  if (action !== 'approve' && action !== 'now') return { error: '알 수 없는 요청이에요.' };
  if (sha !== item.meta.sha256) return { error: '미리보기 뒤에 영상이 바뀌었어요. 페이지를 새로 고쳐 다시 확인해 주세요.' };
  // '지금 공개'이거나, 예약 시각이 1분 안으로 다가왔거나 지났으면(YouTube가 예약을 받지 않음) 바로 공개한다.
  const late = item.meta.publishAt && (action === 'now' || Date.parse(item.meta.publishAt) - now.getTime() < 60000);
  return { item, meta: { ...item.meta, ...(late && { publishAt: null }), review: { status: 'approved', at: now.toISOString(), ...(late && { note: action === 'now' ? '지금 바로 공개' : '예약 시각이 지나 바로 공개' }) } } };
}

const scheduled = (m) => Boolean(m.uploaded && m.publishAt && m.uploaded.privacy !== 'public');

function startUpload(item, flag = '--confirm') {
  running.add(item.name);
  const dir = path.join(RUNS, item.name);
  const logFile = fs.openSync(path.join(dir, 'upload.log'), 'w');
  const child = spawn(process.execPath, [path.join(ROOT, 'src/main.mjs'), 'upload', dir, flag], { cwd: ROOT, stdio: ['ignore', logFile, logFile] });
  child.on('close', () => { running.delete(item.name); fs.closeSync(logFile); });
}

function status(i) {
  const m = i.meta;
  if (running.has(i.name)) return '⏳ 올리는 중이에요. 잠시 뒤 새로 고쳐 주세요.';
  if (m.uploaded) return `${scheduled(m) ? `🕒 ${esc(kst(m.publishAt))} 공개 예약됨` : '✅ 공개됨'} · <a href="${esc(m.uploaded.url)}">${esc(m.uploaded.url)}</a>`;
  if (m.review?.status === 'approved') {
    const tail = (fs.readFileSync(path.join(RUNS, i.name, 'upload.log'), { encoding: 'utf8', flag: 'a+' }).trim().split('\n').pop() ?? '');
    return `⚠️ 업로드 실패 · ${esc(tail)}`;
  }
  if (m.review?.status === 'held') return `⏸ 보류 · ${esc(m.review.reason)}`;
  return '';
}

function nowForm(i, sha = '') {
  return `<form method="post" action="/decide" onsubmit="return confirm('예약을 풀고 지금 바로 공개할까요?')">
<input type="hidden" name="name" value="${esc(i.name)}"><input type="hidden" name="sha" value="${esc(sha)}">
<button name="action" value="now" class="now">지금 바로 공개</button></form>`;
}

function page(message = '') {
  const { pending, done } = reviewList();
  const card = (i) => {
    const m = i.meta;
    const when = m.uploaded ? '' : m.publishAt ? `${kst(m.publishAt)} 공개 예정` : '승인하면 바로 공개';
    const canAct = !m.uploaded && !running.has(i.name);
    return `<section><h2>${esc(m.title)}</h2>
<p class="when">${esc(when)}</p>
<video controls playsinline preload="metadata" src="/v/${encodeURIComponent(i.name)}"></video>
<pre>${esc(m.description)}</pre>
${status(i) ? `<p class="status">${status(i)}</p>` : ''}
${canAct ? `<div class="act">
<form method="post" action="/decide" onsubmit="return confirm('이 영상의 업로드를 승인할까요?')">
<input type="hidden" name="name" value="${esc(i.name)}"><input type="hidden" name="sha" value="${esc(m.sha256)}">
<button name="action" value="approve" class="ok">승인</button></form>
${m.publishAt ? nowForm(i, m.sha256) : ''}
<details><summary>보류</summary>
<form method="post" action="/decide"><input type="hidden" name="name" value="${esc(i.name)}">
<textarea name="reason" required placeholder="어떤 점이 아쉬운지 적어 주세요"></textarea>
<button name="action" value="hold">제출</button></form></details></div>` : ''}
${scheduled(m) && !running.has(i.name) ? `<div class="act">${nowForm(i)}</div>` : ''}</section>`;
  };
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>쇼츠 영상 확인</title><style>
body{font-family:-apple-system,sans-serif;margin:0;padding:16px;background:#fff8ef;color:#2b1d0e}
h1{font-size:20px}h2{font-size:17px;margin:0 0 4px}section{background:#fff;border-radius:14px;padding:14px;margin:0 0 18px;box-shadow:0 1px 4px #0001}
video{width:100%;max-height:70vh;border-radius:10px;background:#000}pre{white-space:pre-wrap;font:14px/1.5 -apple-system,sans-serif}
.when{color:#b45a00;font-size:14px;margin:0 0 10px}.status{font-size:14px;background:#fff3e0;border-radius:8px;padding:8px}
.act{display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap}.act form{margin:0}
button,summary{font-size:16px;padding:10px 22px;border-radius:10px;border:1px solid #d9c3a5;background:#fff;color:#2b1d0e;cursor:pointer}
button.ok{background:#ff8a00;border-color:#ff8a00;color:#fff;font-weight:600}button.now{border-color:#ff8a00;color:#c25e00;font-weight:600}summary{list-style:none;display:inline-block}
details[open]{flex-basis:100%}details form{margin-top:10px}textarea{width:100%;box-sizing:border-box;min-height:90px;font-size:16px;border-radius:10px;border:1px solid #d9c3a5;padding:10px;margin-bottom:8px}
.msg{background:#2b1d0e;color:#fff;border-radius:10px;padding:10px 14px}</style></head><body>
${message ? `<p class="msg">${esc(message)}</p>` : ''}
<h1>🎬 확인 기다리는 영상 ${pending.length}개</h1>
${pending.map(card).join('') || '<p>지금은 확인할 영상이 없어요.</p>'}
${done.length ? `<h1>최근 올린 영상</h1>${done.map(card).join('')}` : ''}
</body></html>`;
}

/** Range 요청을 지원해야 아이폰 Safari에서 영상이 재생된다. */
function sendVideo(req, res, file) {
  const size = fs.statSync(file).size;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
  if (!m) {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    return fs.createReadStream(file).pipe(res);
  }
  const start = m[1] ? Number(m[1]) : size - Number(m[2]);
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start < 0 || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
  res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(file, { start, end }).pipe(res);
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 20000) req.destroy(); });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))));
    req.on('error', reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const html = (body, code = 200) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
  if (req.method === 'POST' && url.pathname === '/decide') {
    // 다른 사이트에서 몰래 보낸 요청을 막는다.
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return html('잘못된 요청', 403);
    const form = await readForm(req);
    const result = decide(RUNS, form.name, form);
    if (result.error) return html(page(result.error), 400);
    if (result.publishNow) { startUpload(result.item, '--now'); res.writeHead(303, { Location: '/' }); return res.end(); }
    fs.writeFileSync(path.join(RUNS, result.item.name, 'upload.json'), JSON.stringify(result.meta, null, 2));
    if (form.action !== 'hold') startUpload(result.item);
    res.writeHead(303, { Location: '/' });
    return res.end();
  }
  if (url.pathname === '/') return html(page());
  const name = url.pathname.startsWith('/v/') && decodeURIComponent(url.pathname.slice(3));
  const { pending, done } = reviewList();
  const item = name && [...pending, ...done].find((i) => i.name === name);
  if (!item) { res.writeHead(404); return res.end(); }
  sendVideo(req, res, item.video);
}

if (import.meta.main) {
  const port = Number(process.env.REVIEW_PORT ?? 8790);
  http.createServer((req, res) => handle(req, res).catch((error) => { console.error(error); res.writeHead(500); res.end(); }))
    .listen(port, '127.0.0.1', () => console.log(`검토 페이지: http://127.0.0.1:${port}`));
}
