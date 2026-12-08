// 대본과 음성 단어 시각으로 장면·자막 타임라인을 만드는 순수 함수 모음
export const GAP = { lead: 0.08, line: 0.16, scene: 0.3, tail: 1.3, sceneCut: 0.12 };
const SILENCE = 0.008;

/** 문장 앞뒤 무음을 잘라낸 구간 [시작, 끝) 샘플 번호를 구한다. */
export function trimRange(samples, sampleRate) {
  let first = samples.findIndex((value) => Math.abs(value) > SILENCE);
  if (first < 0) return [0, samples.length];
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) <= SILENCE) last--;
  return [
    Math.max(0, first - Math.round(0.02 * sampleRate)),
    Math.min(samples.length, last + Math.round(0.06 * sampleRate)),
  ];
}

/** 띄어쓰기 단위마다 음성 마커 시각을 붙인다. 마커가 없는 단어는 앞뒤 사이를 글자 수로 나눈다. */
export function alignWords(text, markers, offset, duration) {
  const words = [...text.matchAll(/\S+/g)].map((match) => {
    const marker = markers.find((m) => m.index >= match.index && m.index < match.index + match[0].length);
    return { text: match[0], index: match.index, start: marker ? Math.max(0, marker.time - offset) : null };
  });
  const starts = words.map((word, i) => {
    if (word.start !== null) return word.start;
    const before = words.slice(0, i).findLast((w) => w.start !== null) ?? { index: 0, start: 0 };
    const after = words.slice(i + 1).find((w) => w.start !== null) ?? { index: text.length, start: duration };
    return before.start + ((after.start - before.start) * (word.index - before.index)) / (after.index - before.index);
  });
  return words.map((word, i) => ({ text: word.text, start: starts[i], end: starts[i + 1] ?? duration }));
}

/** clips[i] = { duration, words } (문장 순서대로). 초 단위 절대 시각의 타임라인을 만든다. */
export function buildTimeline(script, clips) {
  let cursor = GAP.lead;
  let clipIndex = 0;
  const scenes = script.scenes.map((scene, sceneIndex) => {
    if (sceneIndex > 0) cursor += GAP.scene;
    const lines = scene.lines.map((line, lineIndex) => {
      if (lineIndex > 0) cursor += GAP.line;
      const clip = clips[clipIndex];
      const start = cursor;
      const words = clip.words.map((w) => ({ ...w, start: start + w.start, end: start + w.end }));
      let used = 0;
      const phrases = line.phrases.map((phrase) => {
        const count = phrase.trim().split(/\s+/).length;
        const own = words.slice(used, used + count);
        used += count;
        return { text: phrase.trim(), start: own[0].start, end: own.at(-1).end, words: own };
      });
      cursor = start + clip.duration + (line.pause_after ?? 0);
      return { clip: clipIndex++, start, end: start + clip.duration, text: lineText(line), phrases };
    });
    return { ...scene, lines };
  });
  const duration = cursor + GAP.tail;
  const starts = scenes.map((scene, i) => (i === 0 ? 0 : scene.lines[0].start - GAP.sceneCut));
  const timed = scenes.map((scene, i) => ({ ...scene, start: starts[i], end: starts[i + 1] ?? duration }));
  return { title: script.title, accent: script.style.accent, duration, scenes: timed, captions: buildCaptions(timed, duration) };
}

export const lineText = (line) => line.phrases.map((p) => p.trim()).join(' ');

/** 자막은 첫 단어와 함께 나타나고, 다음 자막이 곧 이어지면 그때까지 남는다. */
function buildCaptions(scenes, duration) {
  const phrases = scenes.flatMap((scene) => scene.lines.flatMap((line) => line.phrases));
  return phrases.map((phrase, i) => {
    const next = phrases[i + 1]?.start ?? duration;
    return { ...phrase, end: next - phrase.end < 0.5 ? next : phrase.end + 0.3 };
  });
}

export function toSrt(captions) {
  const stamp = (seconds) => {
    const ms = Math.round(seconds * 1000);
    const part = (value, size = 2) => String(value).padStart(size, '0');
    return `${part(Math.floor(ms / 3600000))}:${part(Math.floor(ms / 60000) % 60)}:${part(Math.floor(ms / 1000) % 60)},${part(ms % 1000, 3)}`;
  };
  return captions.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n');
}
