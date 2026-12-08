// 장면 코드를 불러 시각 t의 프레임을 그리고, 자막과 글자 위치 검사를 맡는 엔진
import { createKit, H, W } from '/web/kit.js';

const CAPTION = { y: 1385, size: 88, maxWidth: 840 };
const DISCLOSURE = { reenactment: '실험 재현 그래픽', schematic: '모식도 · 실제 크기와 다름' };
export const SAFE = { left: 56, right: 1024, top: 220, bottom: 1290 };

const canvas = document.getElementById('main');
const ctx = canvas.getContext('2d');
let timeline;
let program;
let owner = 'engine'; // 지금 글자를 쓰는 주체. 장면이 쓴 글자만 안전 영역을 검사한다.
let drawn = [];

function record(context, content, x, y) {
  if (owner !== 'scene' || !String(content).trim()) return;
  if (context.canvas !== canvas) { drawn.push({ text: String(content), offscreen: true }); return; }
  if (context.globalAlpha < 0.08) return;
  const m = context.measureText(content);
  const matrix = context.getTransform();
  const xs = [x - m.actualBoundingBoxLeft, x + m.actualBoundingBoxRight];
  const ys = [y - m.actualBoundingBoxAscent, y + m.actualBoundingBoxDescent];
  const points = xs.flatMap((px) => ys.map((py) => matrix.transformPoint({ x: px, y: py })));
  drawn.push({
    text: String(content),
    size: Math.round(parseFloat(context.font.match(/([\d.]+)px/)[1]) * Math.hypot(matrix.a, matrix.b)),
    left: Math.min(...points.map((p) => p.x)), right: Math.max(...points.map((p) => p.x)),
    top: Math.min(...points.map((p) => p.y)), bottom: Math.max(...points.map((p) => p.y)),
  });
}
for (const type of [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D]) {
  for (const name of ['fillText', 'strokeText']) {
    const original = type.prototype[name];
    type.prototype[name] = function patched(content, x, y, ...rest) {
      record(this, content, x, y);
      return original.call(this, content, x, y, ...rest);
    };
  }
}

/** 이번 프레임에서 장면이 쓴 글자의 잘림, 자막 침범, 겹침, 너무 작은 글자를 찾는다. */
function textProblems() {
  const problems = [];
  const boxes = [...new Map(drawn.map((box) => [`${box.text}|${Math.round(box.left)}|${Math.round(box.top)}`, box])).values()];
  for (const box of boxes) {
    if (box.offscreen) { problems.push(`"${box.text}": 글자는 메인 캔버스에 K.text로만 쓸 수 있음`); continue; }
    if (box.left < SAFE.left || box.right > SAFE.right || box.top < SAFE.top || box.bottom > SAFE.bottom)
      problems.push(`"${box.text}": 안전 영역을 벗어남 (x ${Math.round(box.left)}~${Math.round(box.right)}, y ${Math.round(box.top)}~${Math.round(box.bottom)})`);
    if (box.size < 40) problems.push(`"${box.text}": 글자가 ${box.size}px로 작음 (최소 40px)`);
  }
  const visible = boxes.filter((box) => !box.offscreen);
  visible.forEach((a, i) => visible.slice(i + 1).forEach((b) => {
    const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    const smaller = Math.min((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
    if (a.text !== b.text && width > 0 && height > 0 && width * height > smaller * 0.1) problems.push(`"${a.text}"와 "${b.text}"가 겹침`);
  }));
  return problems;
}

function drawCaption(t) {
  const caption = timeline.captions.find((c) => t >= c.start && t < c.end);
  if (!caption) return;
  ctx.save();
  ctx.font = `900 ${CAPTION.size}px P`;
  const scale = Math.min(1, CAPTION.maxWidth / ctx.measureText(caption.text).width);
  const pop = 0.94 + 0.06 * Math.min(1, (t - caption.start) / 0.1);
  ctx.translate(W / 2, CAPTION.y);
  ctx.scale(scale * pop, scale * pop);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const left = -ctx.measureText(caption.text).width / 2;
  Object.assign(ctx, { lineJoin: 'round', lineWidth: 22, strokeStyle: 'rgba(8,12,20,0.92)', shadowColor: 'rgba(0,0,0,0.45)', shadowBlur: 24 });
  ctx.strokeText(caption.text, left, 0);
  ctx.shadowColor = 'transparent';
  let cursor = left;
  caption.words.forEach((word, i) => {
    const speaking = t >= word.start && t < (caption.words[i + 1]?.start ?? caption.end);
    ctx.fillStyle = speaking ? timeline.accent : '#ffffff';
    ctx.fillText(word.text, cursor, 0);
    cursor += ctx.measureText(`${word.text} `).width;
  });
  ctx.restore();
}

function drawDisclosure(t) {
  const label = DISCLOSURE[timeline.scenes.find((s) => t >= s.start && t < s.end)?.disclosure];
  if (!label) return;
  ctx.save();
  ctx.font = '700 34px P';
  const width = ctx.measureText(label).width + 44;
  ctx.fillStyle = 'rgba(8,12,20,0.6)';
  ctx.beginPath();
  ctx.roundRect(56, 140, width, 60, 30);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 78, 171);
  ctx.restore();
}

function drawFrame(t) {
  drawn = [];
  ctx.reset();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  owner = 'scene';
  try { program.draw(t); } finally { owner = 'engine'; }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  Object.assign(ctx, { globalAlpha: 1, globalCompositeOperation: 'source-over', filter: 'none', shadowColor: 'transparent' });
  const problems = textProblems();
  drawDisclosure(t);
  drawCaption(t);
  return problems;
}

async function jpeg(quality) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return bytes.toBase64();
}

const small = new OffscreenCanvas(54, 96);
const smallCtx = small.getContext('2d', { willReadFrequently: true });
/** 프레임 비교용 축소판(회색조 54×96, 자막 영역 제외). */
function thumbnail() {
  smallCtx.drawImage(canvas, 0, 0, 54, 96);
  const { data } = smallCtx.getImageData(0, 0, 54, 64);
  return Array.from({ length: 54 * 64 }, (_, i) => Math.round((data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3));
}

window.stage = {
  async load(data, sceneUrl) {
    timeline = data;
    await Promise.all([700, 800, 900].map((weight) => document.fonts.load(`${weight} 40px P`, '가A')));
    if (!document.fonts.check('900 40px P', '가')) throw new Error('한글 글꼴을 불러오지 못했습니다.');
    const module = await import(sceneUrl);
    program = await module.default(createKit(canvas, timeline));
    if (typeof program?.draw !== 'function') throw new Error('default 함수가 { draw, sfx }를 돌려줘야 합니다.');
    return (program.sfx ?? []).map(({ t, type, gain = 1 }) => ({ t, type, gain }));
  },
  /** 이미지를 뽑지 않고 글자 위치만 검사한다. 문제가 있는 시각만 돌려준다. */
  checkText(times) { return times.map((t) => [t, drawFrame(t)]).filter(([, problems]) => problems.length); },
  async frame(t, quality = 0.95) { drawFrame(t); return jpeg(quality); },
  /** 검수용: 여러 프레임을 시각과 함께 한 장으로 이어 붙인다. */
  async sheet(cells, columns) {
    const [cw, ch, bar] = [432, 768, 36];
    const board = new OffscreenCanvas(cw * columns, (ch + bar) * Math.ceil(cells.length / columns));
    const board2d = board.getContext('2d');
    for (const [i, cell] of cells.entries()) {
      const x = (i % columns) * cw;
      const y = Math.floor(i / columns) * (ch + bar);
      const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(cell.image)], { type: 'image/jpeg' }));
      board2d.drawImage(bitmap, x, y + bar, cw - 4, ch);
      Object.assign(board2d, { fillStyle: '#fff', font: '700 26px P', textBaseline: 'middle' });
      board2d.fillText(cell.label, x + 10, y + bar / 2);
    }
    const blob = await board.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return new Uint8Array(await blob.arrayBuffer()).toBase64();
  },
  async inspect(t) { const problems = drawFrame(t); return { problems, thumb: thumbnail(), image: await jpeg(0.85) }; },
};
window.stageReady = true;
