// 판서 그리기와 판서판 상태. PC 투명 창, 패드, 테스트가 함께 쓴다.
// 좌표는 화면 폭과 높이를 1로 본 값이고, 굵기는 화면 폭에 대한 비율이다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Ink = factory();
})(globalThis, function () {
  const ERASE_RADIUS = 0.012;
  const GRAB_SLACK = 0.006; // 가는 선도 손가락으로 잡히게 지우개보다 넉넉히 본다
  const COLORS = [['빨강', '#e5342b'], ['파랑', '#1f6bff'], ['초록', '#12a150'], ['노랑', '#ffd60a'], ['흰색', '#ffffff'], ['먹색', '#1a1e25']];
  const WIDTHS = { pen: [0.001, 0.0018, 0.003, 0.005, 0.008], marker: [0.007, 0.011, 0.016, 0.023, 0.032] };
  const FADES = [1, 3, 5, 8]; // 사라지는 펜이 남아 있는 시간(초)
  const WIDTH_NAMES = [['아주 가늘게', 1.5], ['가늘게', 3], ['보통', 5], ['굵게', 8], ['아주 굵게', 12]];

  // 도구마다 따로 기억하는 색과 굵기의 이름
  const colorKey = (tool) => (['marker', 'laser', 'ghost'].includes(tool) ? tool : 'pen');
  const widthKey = (tool) => (tool === 'marker' ? 'marker' : 'pen');

  // 판과 같은 색이면 안 보이므로 바꿔 준다. 바꾼 것이 있으면 true.
  function contrast(color, surface) {
    const [from, to] = surface === 'white' ? ['#ffffff', '#1a1e25'] : surface === 'chalk' ? ['#1a1e25', '#ffffff'] : [];
    let changed = false;
    for (const k of Object.keys(color)) if (from && color[k] === from) { color[k] = to; changed = true; }
    return changed;
  }

  const clamp = (v) => Math.min(1, Math.max(0, v));
  const round = (v) => Math.round(v * 1e5) / 1e5;

  // 눌린 곳을 화면 비율 좌표로. rect는 화면이 놓인 자리 {x, y, w, h}
  function point(e, rect) {
    const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
    return [round(clamp((e.clientX - rect.x) / rect.w)), round(clamp((e.clientY - rect.y) / rect.h)), round(pressure)];
  }

  // 거의 가로, 세로, 대각선이면 딱 맞춘다
  function straighten(from, to, W, H) {
    const dx = (to[0] - from[0]) * W;
    const dy = (to[1] - from[1]) * H;
    const step = Math.PI / 4;
    const angle = Math.atan2(dy, dx);
    const near = Math.round(angle / step) * step;
    if (Math.abs(angle - near) > 0.07) return to;
    const len = Math.hypot(dx, dy);
    return [round(clamp(from[0] + (Math.cos(near) * len) / W)), round(clamp(from[1] + (Math.sin(near) * len) / H)), to[2]];
  }

  const SHAPES = ['line', 'rect', 'ellipse'];
  const isShape = (s) => SHAPES.includes(s.tool);
  // 지우개는 닿은 획을 통째로, 부분 지우개(rubber)는 문지른 곳만 지운다
  const isEraser = (tool) => tool === 'eraser' || tool === 'rubber';

  // 획이 지나는 길. 도형은 시작점과 끝점만 저장하므로 여기서 펼친다.
  function outline(s) {
    const p = s.p;
    if (!isShape(s) || s.tool === 'line' || p.length < 6) return p;
    const [x0, y0, , x1, y1] = p;
    if (s.tool === 'rect') return [x0, y0, 0.5, x1, y0, 0.5, x1, y1, 0.5, x0, y1, 0.5, x0, y0, 0.5];
    const out = [];
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      out.push((x0 + x1) / 2 + ((x1 - x0) / 2) * Math.cos(a), (y0 + y1) / 2 + ((y1 - y0) / 2) * Math.sin(a), 0.5);
    }
    return out;
  }

  // 새 점을 더한다. 도형은 끝점만 바뀐다.
  function extend(s, pts) {
    if (isShape(s)) s.p = [...s.p.slice(0, 3), ...pts.slice(-3)];
    else for (const v of pts) s.p.push(v);
  }

  function drawStroke(ctx, s, W, H, alpha = 1) {
    const p = outline(s);
    const n = p.length / 3;
    const base = s.w * W;
    const X = (i) => p[i * 3] * W;
    const Y = (i) => p[i * 3 + 1] * H;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;

    if (s.tool === 'marker' || s.tool === 'ghost') {
      // 한 번에 이어 그려야 겹친 곳이 진해지지 않는다
      ctx.globalAlpha = s.tool === 'marker' ? 0.4 : alpha;
      ctx.lineWidth = base;
      ctx.beginPath();
      ctx.moveTo(X(0), Y(0));
      if (n === 1) ctx.lineTo(X(0) + 0.01, Y(0));
      for (let i = 1; i < n - 1; i++) ctx.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
      if (n > 1) ctx.lineTo(X(n - 1), Y(n - 1));
      ctx.stroke();
      ctx.restore();
      return;
    }

    // path는 도형을 부분 지우개로 자르고 남은 조각
    if (isShape(s) || s.tool === 'path') {
      ctx.lineWidth = base;
      ctx.beginPath();
      ctx.moveTo(X(0), Y(0));
      for (let i = 1; i < n; i++) ctx.lineTo(X(i), Y(i));
      if (['rect', 'ellipse'].includes(s.tool) && n > 1) ctx.closePath();
      ctx.stroke();
      ctx.restore();
      return;
    }

    const width = (pr) => base * (0.4 + 1.2 * pr);
    let pressure = p[2];
    if (n === 1) {
      ctx.beginPath();
      ctx.arc(X(0), Y(0), width(pressure) / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    let x = X(0);
    let y = Y(0);
    for (let i = 1; i < n; i++) {
      pressure += (p[i * 3 + 2] - pressure) * 0.4;
      const last = i === n - 1;
      const ex = last ? X(i) : (X(i) + X(i + 1)) / 2;
      const ey = last ? Y(i) : (Y(i) + Y(i + 1)) / 2;
      ctx.lineWidth = width(pressure);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(X(i), Y(i), ex, ey);
      ctx.stroke();
      x = ex;
      y = ey;
    }
    ctx.restore();
  }

  const LASER_MS = 900;

  // 포인터: 지나간 자리는 LASER_MS 동안 옅어지며 사라진다. 그릴 것이 남았는지 돌려준다.
  function drawLaser(ctx, l, W, H, now) {
    while (l.trail.length && now - l.trail[0].at > LASER_MS) l.trail.shift();
    const size = W * 0.007;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = l.color;
    for (let i = 1; i < l.trail.length; i++) {
      const a = l.trail[i - 1];
      const b = l.trail[i];
      const left = 1 - (now - b.at) / LASER_MS;
      ctx.globalAlpha = left;
      ctx.lineWidth = size * (0.2 + 0.5 * left);
      ctx.beginPath();
      ctx.moveTo(a.x * W, a.y * H);
      ctx.lineTo(b.x * W, b.y * H);
      ctx.stroke();
    }
    if (l.on) laserDot(ctx, l.x * W, l.y * H, size, l.color);
    ctx.restore();
    return l.on || l.trail.length > 0;
  }

  function laserDot(ctx, x, y, size, color) {
    // 가운데 점은 흰색. 흰 포인터일 때만 회색으로 두어 보이게 한다.
    const core = color.toLowerCase() === '#ffffff' ? '#868f9c' : '#ffffff';
    for (const [r, alpha, fill] of [[1.5, 0.3, color], [0.9, 1, color], [0.4, 1, core]]) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(x, y, size * r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }

  function hits(s, x, y, ratio, slack = 0) {
    const p = outline(s);
    const r = ERASE_RADIUS + s.w / 2 - slack;
    if (p.length === 3) return Math.hypot(x - p[0], (y - p[1]) * ratio) <= r;
    for (let i = 3; i < p.length; i += 3) {
      if (distToSegment(x, y * ratio, p[i - 3], p[i - 2] * ratio, p[i], p[i + 1] * ratio) <= r) return true;
    }
    return false;
  }

  // 네모와 동그라미는 안쪽을 눌러도 잡힌다. 안이면 넓이를, 아니면 null을 돌려준다.
  function inside(s, x, y) {
    if (!['rect', 'ellipse'].includes(s.tool) || s.p.length < 6) return null;
    const [x0, y0, , x1, y1] = s.p;
    const w = Math.abs(x1 - x0) / 2;
    const h = Math.abs(y1 - y0) / 2;
    if (!w || !h) return null;
    const u = Math.abs(x - (x0 + x1) / 2) / w;
    const v = Math.abs(y - (y0 + y1) / 2) / h;
    return (s.tool === 'rect' ? Math.max(u, v) : Math.hypot(u, v)) <= 1 ? w * h : null;
  }

  // 누른 곳의 획: 선에 닿은 것 가운데 나중에 그린 것, 없으면 안쪽에 든 가장 작은 도형
  function pick(strokes, x, y, ratio) {
    const touched = strokes.findLast((s) => hits(s, x, y, ratio, -GRAB_SLACK));
    if (touched) return touched;
    let best = null;
    let least = Infinity;
    for (const s of strokes) {
      const size = inside(s, x, y);
      if (size !== null && size <= least) { best = s; least = size; }
    }
    return best;
  }

  const HANDLE_RADIUS = 0.018; // 손가락으로도 잡히게 보이는 점보다 넓게 본다

  // 크기를 바꾸는 점들. i, j는 그 점이 쓰는 가로, 세로 값의 자리(0 시작점, 3 끝점)
  function handles(s) {
    if (!isShape(s) || s.p.length < 6) return [];
    const at = s.tool === 'line' ? [[0, 0], [3, 3]] : [[0, 0], [3, 0], [3, 3], [0, 3]];
    return at.map(([i, j]) => ({ i, j, x: s.p[i], y: s.p[j + 1] }));
  }

  function grip(s, x, y, ratio) {
    const list = handles(s);
    if (!list.length) return null;
    const w = Math.abs(s.p[3] - s.p[0]);
    const h = Math.abs(s.p[4] - s.p[1]) * ratio;
    // 작은 도형도 옮길 수 있게, 도형 쪽에서는 점이 차지하는 자리를 줄인다
    const within = s.tool === 'line' || inside({ ...s, tool: 'rect' }, x, y) !== null;
    const r = within ? Math.min(HANDLE_RADIUS, Math.max(0.005, 0.3 * (s.tool === 'line' ? Math.hypot(w, h) : Math.min(w, h)))) : HANDLE_RADIUS;
    const far = (c) => Math.hypot(x - c.x, (y - c.y) * ratio);
    const best = list.reduce((a, b) => (far(b) < far(a) ? b : a));
    return far(best) <= r ? best : null;
  }

  // 잡은 점만 옮긴 도형. 맞은편은 그대로 있다.
  function resize(s, c, dx, dy, ratio) {
    const p = s.p.slice();
    p[c.i] = clamp(c.x + dx);
    p[c.j + 1] = clamp(c.y + dy);
    if (s.tool === 'line') {
      const other = 3 - c.i;
      const to = straighten([p[other], p[other + 1]], [p[c.i], p[c.i + 1], 0.5], 1, ratio);
      p[c.i] = to[0];
      p[c.i + 1] = to[1];
    }
    return { ...s, p };
  }

  // 고른 도형의 모서리 점
  function drawHandles(ctx, s, W, H) {
    const list = handles(s);
    if (!list.length) return;
    ctx.save();
    ctx.strokeStyle = '#0b7a5d';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = Math.max(2, W * 0.001);
    if (s.tool === 'ellipse') {
      ctx.setLineDash([W * 0.004, W * 0.003]);
      ctx.strokeRect(list[0].x * W, list[0].y * H, (list[2].x - list[0].x) * W, (list[2].y - list[0].y) * H);
      ctx.setLineDash([]);
    }
    for (const c of list) {
      ctx.beginPath();
      ctx.arc(c.x * W, c.y * H, W * 0.006, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // 화면 밖으로 나가지 않는 만큼만 옮긴 획
  function shift(s, dx, dy) {
    const room = (k, d) => {
      let lo = 1;
      let hi = 0;
      for (let i = k; i < s.p.length; i += 3) { lo = Math.min(lo, s.p[i]); hi = Math.max(hi, s.p[i]); }
      return Math.max(-lo, Math.min(1 - hi, d));
    };
    const d = [room(0, dx), room(1, dy), 0];
    return { ...s, p: s.p.map((v, i) => v + d[i % 3]) };
  }

  // 획에서 지우개 원 안에 든 부분을 잘라 내고 남은 조각들을 돌려준다
  function cut(s, x, y, ratio) {
    const p = outline(s);
    if (p.length === 3) return [];
    const r = ERASE_RADIUS + s.w / 2;
    const tool = isShape(s) ? 'path' : s.tool;
    const pieces = [];
    let cur = [];
    const close = () => {
      // 눈에 안 보일 만큼 짧은 부스러기는 버린다
      for (let i = 3; i < cur.length; i += 3) {
        if (Math.hypot(cur[i] - cur[0], (cur[i + 1] - cur[1]) * ratio) > 0.0005) { pieces.push({ ...s, tool, p: cur }); break; }
      }
      cur = [];
    };
    for (let i = 3; i < p.length; i += 3) {
      const a = p.slice(i - 3, i);
      const b = p.slice(i, i + 3);
      const at = (t) => a.map((v, k) => v + (b[k] - v) * t);
      const dx = b[0] - a[0];
      const dy = (b[1] - a[1]) * ratio;
      const fx = a[0] - x;
      const fy = (a[1] - y) * ratio;
      const A = dx * dx + dy * dy;
      const B = fx * dx + fy * dy;
      const C = fx * fx + fy * fy - r * r;
      const D = B * B - A * C;
      // 원에 들어가고 나오는 자리 (0이면 a, 1이면 b)
      const [t0, t1] = A === 0 ? (C < 0 ? [0, 1] : [1, 1]) : D > 0 ? [(-B - Math.sqrt(D)) / A, (-B + Math.sqrt(D)) / A] : [1, 1];
      if (t1 <= 0 || t0 >= 1) {
        if (!cur.length) cur.push(...a);
        cur.push(...b);
        continue;
      }
      if (t0 > 0) { if (!cur.length) cur.push(...a); cur.push(...at(t0)); }
      close();
      if (t1 < 1) cur.push(...at(t1), ...b);
    }
    close();
    return pieces;
  }

  class Board {
    constructor() {
      this.ratio = 9 / 16;      // 높이 / 폭
      this.strokes = [];
      this.live = new Map();    // 지금 긋고 있는 획
      this.erasing = new Map(); // 지우는 중인 손짓
      this.grabs = new Map();   // 획을 옮기는 중인 손짓
      this.selected = null;     // 모서리 점을 보여 줄 획
      this.history = [];        // 되돌릴 모습들
      this.future = [];         // 다시 실행할 모습들
      this.ghosts = [];         // 저절로 사라지는 획. 판서로 남기지 않는다
    }

    // 다시 그려야 하는 범위를 돌려준다: 'live' | 'add' | 'ghost' | 'all' | null
    apply(owner, m) {
      const key = `${owner}:${m.id}`;
      switch (m.t) {
        case 'start':
          this.live.set(key, { tool: m.tool, color: m.color, w: m.w, fade: m.fade, p: m.p.slice() });
          return 'live';
        case 'move': {
          const s = this.live.get(key);
          if (!s) return null;
          extend(s, m.p);
          return 'live';
        }
        case 'end': return this.#commit(key);
        case 'cancel':
          if (this.grabs.has(key)) return this.#putBack(key);
          return this.live.delete(key) ? 'live' : null;
        case 'erase': return this.#erase(key, m.p, m.part === true);
        case 'grab': return this.#grab(key, m.p);
        case 'unselect': {
          const had = this.selected;
          this.selected = null;
          return had ? 'live' : null;
        }
        case 'undo': return this.#travel(this.history, this.future);
        case 'redo': return this.#travel(this.future, this.history);
        case 'clear': {
          const ghosts = this.ghosts.length;
          this.ghosts = [];
          if (!this.strokes.length) return ghosts ? 'all' : null;
          this.#remember();
          this.strokes = [];
          return 'all';
        }
        default: return null;
      }
    }

    // 지워지거나 되돌려진 것에는 점을 그리지 않는다
    get selection() { return this.strokes.includes(this.selected) ? this.selected : null; }

    // 다른 판으로 넘어가기 전에 긋던 획을 모두 마친다
    settle() {
      this.selected = null;
      for (const key of [...this.live.keys()]) this.#commit(key);
      this.erasing.clear();
      this.grabs.clear();
    }

    // 연결이 끊긴 패드가 긋던 획은 거기까지 남긴다
    leave(owner) {
      const mine = `${owner}:`;
      for (const key of [...this.live.keys()]) if (key.startsWith(mine)) this.#commit(key);
      for (const key of [...this.erasing.keys()]) if (key.startsWith(mine)) this.erasing.delete(key);
      for (const key of [...this.grabs.keys()]) if (key.startsWith(mine)) this.grabs.delete(key);
      return 'all';
    }

    #commit(key) {
      if (this.erasing.delete(key) || this.grabs.delete(key)) return null;
      const s = this.live.get(key);
      if (!s) return null;
      this.live.delete(key);
      if (s.tool === 'ghost') { this.ghosts.push(s); return 'ghost'; }
      this.#remember();
      this.strokes = [...this.strokes, s];
      return 'add';
    }

    #erase(key, pts, part) {
      let g = this.erasing.get(key);
      if (!g) this.erasing.set(key, (g = { x: pts[0], y: pts[1], saved: false }));
      const before = this.strokes;
      let left = before;
      for (let i = 0; i < pts.length; i += 2) {
        const dx = pts[i] - g.x;
        const dy = pts[i + 1] - g.y;
        // 빠르게 문질러도 건너뛰지 않도록 사이를 채워 검사한다
        const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy * this.ratio) / (ERASE_RADIUS * (part ? 0.5 : 1))));
        for (let k = 1; k <= steps; k++) {
          const x = g.x + (dx * k) / steps;
          const y = g.y + (dy * k) / steps;
          // 잘린 끝은 지우개 테두리에 딱 닿아 있으므로, 부분 지우개는 조금 더 들어와야 닿은 것으로 본다
          const hit = (s) => hits(s, x, y, this.ratio, part ? 1e-5 : 0);
          if (left.some(hit)) left = left.flatMap((s) => (!hit(s) ? [s] : part ? cut(s, x, y, this.ratio) : []));
        }
        g.x = pts[i];
        g.y = pts[i + 1];
      }
      if (left === before) return null;
      if (!g.saved) { this.#remember(); g.saved = true; }
      this.strokes = left;
      return 'all';
    }

    // 처음 누른 곳의 획을 잡고, 그 뒤로는 손을 따라 옮긴다. 골라 둔 도형의 모서리 점을 잡았으면 크기를 바꾼다.
    #grab(key, pts) {
      let g = this.grabs.get(key);
      const chosen = this.selected;
      if (!g) {
        const old = this.selection;
        const corner = old && grip(old, pts[0], pts[1], this.ratio);
        const from = corner ? old : pick(this.strokes, pts[0], pts[1], this.ratio) ?? null;
        this.selected = from;
        this.grabs.set(key, (g = { from, now: from, corner, x: pts[0], y: pts[1], before: null }));
      }
      const [x, y] = pts.slice(-2);
      // 잡은 것이 없거나, 옮기는 사이 지워지거나 되돌려졌으면 그만둔다
      if (!g.from || !this.strokes.includes(g.now) || (!g.before && x === g.x && y === g.y)) return this.selected === chosen ? null : 'live';
      if (!g.before) { g.before = this.strokes; this.#remember(); }
      const next = g.corner ? resize(g.from, g.corner, x - g.x, y - g.y, this.ratio) : shift(g.from, x - g.x, y - g.y);
      this.strokes = this.strokes.map((s) => (s === g.now ? next : s));
      if (this.selected === g.now) this.selected = next;
      g.now = next;
      return 'all';
    }

    #putBack(key) {
      const g = this.grabs.get(key);
      this.grabs.delete(key);
      if (!g.before || !this.strokes.includes(g.now)) return null;
      this.strokes = this.strokes.map((s) => (s === g.now ? g.from : s));
      if (this.selected === g.now) this.selected = g.from;
      if (this.history.at(-1) === g.before) this.history.pop();
      return 'all';
    }

    #remember() {
      this.history.push(this.strokes);
      if (this.history.length > 200) this.history.shift();
      this.future = [];
    }

    // 되돌리기와 다시 실행은 방향만 다르다
    #travel(from, to) {
      const next = from.pop();
      if (!next) return null;
      to.push(this.strokes);
      this.strokes = next;
      for (const g of this.erasing.values()) g.saved = false; // 문지르는 도중이었으면 여기부터 새로 기억한다
      return 'all';
    }
  }

  return { COLORS, WIDTHS, WIDTH_NAMES, FADES, colorKey, widthKey, contrast, point, straighten, drawStroke, drawLaser, drawHandles, extend, isShape, isEraser, Board, ERASE_RADIUS };
});
