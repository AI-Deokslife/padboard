// 줌 렌즈의 자리와 배율 계산. main.js, 렌즈 창, 패드가 함께 쓴다.
// 자리와 크기는 PC 화면을 1로 본 비율이다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Lens = factory();
})(globalThis, () => {
  const ZOOMS = [1.5, 2, 3, 4];
  const SIZES = [0.25, 0.35, 0.5]; // 화면 폭에 견준 렌즈 폭
  const DEFAULT = { zoom: 1, size: 1, x: null, y: null };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // aspect: 화면의 가로 ÷ 세로. 렌즈는 눈으로 볼 때 3:2다.
  function rect(s, aspect) {
    const w = SIZES[s.size];
    const h = Math.min(0.8, (w * aspect * 2) / 3);
    return { x: clamp(s.x ?? (1 - w) / 2, 0, 1 - w), y: clamp(s.y ?? (1 - h) / 2, 0, 1 - h), w, h, z: ZOOMS[s.zoom] };
  }

  function change(s, m, aspect) {
    if (m.a === 'move') return { ...s, x: m.x, y: m.y };
    if (m.a === 'in') return { ...s, zoom: Math.min(ZOOMS.length - 1, s.zoom + 1) };
    if (m.a === 'out') return { ...s, zoom: Math.max(0, s.zoom - 1) };
    if (m.a !== 'size') return s;
    // 크기를 바꿔도 보던 곳이 가운데 남게 한다
    const old = rect(s, aspect);
    const next = { ...s, size: (s.size + 1) % SIZES.length };
    const now = rect(next, aspect);
    return { ...next, x: old.x + (old.w - now.w) / 2, y: old.y + (old.h - now.h) / 2 };
  }

  // 렌즈에 담을 화면 영역. 렌즈를 모서리에 붙이면 화면 모서리까지 보인다.
  function source(r) {
    const w = r.w / r.z;
    const h = r.h / r.z;
    return { x: (r.x / (1 - r.w)) * (1 - w), y: (r.y / (1 - r.h)) * (1 - h), w, h };
  }

  // 렌즈 안 영상 전체를 어디에 얼마나 크게 놓을지. W, H: 화면 전체를 1배로 그린 크기
  function fill(video, r, W, H) {
    const s = source(r);
    video.style.width = `${W * r.z}px`;
    video.style.height = `${H * r.z}px`;
    video.style.transform = `translate(${-s.x * W * r.z}px, ${-s.y * H * r.z}px)`;
  }

  return { ZOOMS, SIZES, DEFAULT, rect, change, source, fill };
});
