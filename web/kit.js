// 장면 코드가 쓰는 도구 모음(K): 시간, 난수, 글자, 3D 스튜디오, 재질, 후처리
import * as THREE from 'three';

export const W = 1080;
export const H = 1920;

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const lerp = (a, b, k) => a + (b - a) * k;
const ease = {
  linear: (k) => k,
  in: (k) => k ** 3,
  out: (k) => 1 - (1 - k) ** 3,
  inOut: (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2),
  back: (k) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2,
};
/** t가 a→b로 가는 동안 0→1. */
const prog = (t, a, b, curve = ease.inOut) => curve(clamp((t - a) / (b - a)));

/** 같은 seed면 늘 같은 수열을 내는 난수 함수(mulberry32). */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** 부드러운 1차원 노이즈(-1~1). 손떨림, 아지랑이, 떠다니는 움직임에 쓴다. */
function noise(x, seed = 0) {
  const at = (n) => random((n * 374761393 + seed * 668265263) | 0)() * 2 - 1;
  const base = Math.floor(x);
  const f = x - base;
  return lerp(at(base), at(base + 1), f * f * (3 - 2 * f));
}

function softbox(scene, color, intensity, position, size) {
  const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide });
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(...size), material);
  panel.position.set(...position);
  panel.lookAt(0, 0, 0);
  scene.add(panel);
}

/** 촬영 스튜디오처럼 소프트박스 반사와 부드러운 그림자를 갖춘 3D 무대. */
function studio({
  fov = 28, background = null, exposure = 1, width = W, height = H, shadowSize = 6,
  ambient = '#3a4250', keyColor = '#fff4e6', fillColor = '#bcd7ff', rimColor = '#ffffff',
  key = 3, fill = 1, rim = 2, envIntensity = 1,
} = {}) {
  const canvas = new OffscreenCanvas(width, height);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height, false);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const room = new THREE.Scene();
  room.background = new THREE.Color(ambient);
  softbox(room, keyColor, 9 * key / 3, [-5, 6, 5], [4, 6]);
  softbox(room, fillColor, 3.5 * fill, [7, 2, 3], [3, 7]);
  softbox(room, rimColor, 5 * rim / 2, [3, 5, -7], [6, 3]);
  softbox(room, rimColor, 4 * rim / 2, [-6, 1, -5], [1.2, 8]);
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(room, 0.02).texture;
  scene.environmentIntensity = envIntensity;
  if (background) scene.background = new THREE.Color(background);

  const keyLight = new THREE.DirectionalLight(keyColor, key);
  keyLight.position.set(-4, 8, 5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.radius = 6;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.02;
  Object.assign(keyLight.shadow.camera, { left: -shadowSize, right: shadowSize, top: shadowSize, bottom: -shadowSize, near: 0.1, far: 40 });
  const rimLight = new THREE.DirectionalLight(rimColor, rim);
  rimLight.position.set(4, 5, -6);
  scene.add(keyLight, keyLight.target, rimLight);

  const camera = new THREE.PerspectiveCamera(fov, width / height, 0.05, 200);
  return {
    scene, camera, renderer, canvas, keyLight, rimLight,
    /** 3D 화면을 그려 ctx의 (x, y, w, h)에 붙인다. */
    render(ctx, x = 0, y = 0, w = W, h = H) {
      renderer.render(scene, camera);
      ctx.drawImage(canvas, x, y, w, h);
    },
    /** 3D 좌표가 화면의 어느 픽셀인지 구한다. 라벨과 화살표를 물체에 붙일 때 쓴다. */
    project(vector) {
      camera.updateMatrixWorld();
      const p = vector.clone().project(camera);
      return { x: ((p.x + 1) / 2) * W, y: ((1 - p.y) / 2) * H, visible: p.z < 1 };
    },
  };
}

const mat = {
  /** 속이 비치는 유리. 다른 transmission 재질은 이 유리 너머로 보이지 않는다. */
  glass: (options = {}) => new THREE.MeshPhysicalMaterial({
    transmission: 1, roughness: 0.03, thickness: 0.15, ior: 1.5, color: '#ffffff', specularIntensity: 1, envMapIntensity: 1.3, ...options,
  }),
  /** 유리 안에 담아도 보이는 액체(투명도 대신 불투명 색 + 윤기). */
  liquid: (color = '#4aa8ff', options = {}) => new THREE.MeshPhysicalMaterial({
    color, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.05, ...options,
  }),
  /** 뒤가 휘어 보이는 물방울. 겉면에 맺힌 방울에 쓴다. */
  droplet: (options = {}) => new THREE.MeshPhysicalMaterial({
    transmission: 1, roughness: 0, thickness: 0.12, ior: 1.33, specularIntensity: 1, envMapIntensity: 2, ...options,
  }),
  matte: (color = '#dddddd', options = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...options }),
  satin: (color = '#dddddd', options = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.3, ...options }),
  metal: (color = '#c9ced6', options = {}) => new THREE.MeshStandardMaterial({ color, metalness: 1, roughness: 0.28, ...options }),
  glow: (color = '#ffffff', power = 1.5) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), toneMapped: false }),
};

export function createKit(canvas, timeline) {
  const ctx = canvas.getContext('2d');
  const buffer = new OffscreenCanvas(W / 4, H / 4);
  const bufferCtx = buffer.getContext('2d');

  /** 긴 글자는 maxWidth에 맞게 줄여 쓴다. y는 글자 세로 중심이다. */
  function text(content, x, y, {
    size = 64, weight = 900, color = '#fff', align = 'center', maxWidth = 900, alpha = 1, stroke = null, strokeWidth = 12, shadow = null,
  } = {}) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.font = `${weight} ${size}px P`;
    const fitted = Math.min(size, (size * maxWidth) / ctx.measureText(content).width);
    ctx.font = `${weight} ${fitted}px P`;
    if (shadow) Object.assign(ctx, { shadowColor: shadow, shadowBlur: fitted * 0.3, shadowOffsetY: fitted * 0.06 });
    if (stroke) {
      Object.assign(ctx, { lineJoin: 'round', strokeStyle: stroke, lineWidth: strokeWidth });
      ctx.strokeText(content, x, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = color;
    ctx.fillText(content, x, y);
    ctx.restore();
  }

  /** 밝은 곳이 은은하게 번지게 한다. 모든 그림을 그린 뒤, 글자를 쓰기 전에 부른다. */
  function bloom(strength = 0.25, blur = 10) {
    bufferCtx.globalCompositeOperation = 'copy';
    bufferCtx.filter = `brightness(0.75) contrast(2.2) blur(${blur}px)`;
    bufferCtx.drawImage(canvas, 0, 0, W / 4, H / 4);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = strength;
    ctx.drawImage(buffer, 0, 0, W, H);
    ctx.restore();
  }

  function vignette(strength = 0.35) {
    const gradient = ctx.createRadialGradient(W / 2, H * 0.45, H * 0.25, W / 2, H * 0.45, H * 0.75);
    gradient.addColorStop(0, 'rgba(0,0,0,0)');
    gradient.addColorStop(1, `rgba(0,0,0,${strength})`);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  const scene = (id) => {
    const found = timeline.scenes.find((s) => s.id === id);
    if (!found) throw new Error(`없는 장면 id: ${id}`);
    return found;
  };
  /** 장면 id 안에서 해당 글자로 시작하는 단어를 말하는 시각(초). */
  function word(id, prefix) {
    const words = scene(id).lines.flatMap((line) => line.phrases.flatMap((phrase) => phrase.words));
    // 녹음에 맞춰 대사를 바꾼 경우 was에 원래 대본의 단어가 있다. 화면 코드는 원래 단어로 찾는다.
    const found = words.find((w) => w.text.startsWith(prefix)) ?? words.find((w) => w.was?.startsWith(prefix));
    if (!found) throw new Error(`장면 ${id}에 "${prefix}"(으)로 시작하는 단어가 없습니다: ${words.map((w) => w.text).join(' ')}`);
    return found.start;
  }

  return { THREE, W, H, canvas, ctx, timeline, scene, word, clamp, lerp, ease, prog, random, noise, studio, mat, text, bloom, vignette };
}
