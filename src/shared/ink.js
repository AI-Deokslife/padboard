// 판서 그리기와 판서판 상태. PC 투명 창, 패드, 테스트가 함께 쓴다.
// 좌표는 화면 폭과 높이를 1로 본 값이고, 굵기는 화면 폭에 대한 비율이다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Ink = factory();
})(globalThis, function () {
  const ERASE_RADIUS = 0.012;

  function drawStroke(ctx, s, W, H) {
    const p = s.p;
    const n = p.length / 3;
    const base = s.w * W;
    const X = (i) => p[i * 3] * W;
    const Y = (i) => p[i * 3 + 1] * H;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;

    if (s.tool === 'marker') {
      // 한 번에 이어 그려야 겹친 곳이 진해지지 않는다
      ctx.globalAlpha = 0.4;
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
    ctx.strokeStyle = '#ff2d2d';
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
    if (l.on) laserDot(ctx, l.x * W, l.y * H, size);
    ctx.restore();
    return l.on || l.trail.length > 0;
  }

  function laserDot(ctx, x, y, size) {
    for (const [r, alpha, color] of [[1.5, 0.3, '#ff2d2d'], [0.9, 1, '#ff2d2d'], [0.4, 1, '#ffffff']]) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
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

  function hits(s, x, y, ratio) {
    const p = s.p;
    const r = ERASE_RADIUS + s.w / 2;
    if (p.length === 3) return Math.hypot(x - p[0], (y - p[1]) * ratio) <= r;
    for (let i = 3; i < p.length; i += 3) {
      if (distToSegment(x, y * ratio, p[i - 3], p[i - 2] * ratio, p[i], p[i + 1] * ratio) <= r) return true;
    }
    return false;
  }

  class Board {
    constructor() {
      this.ratio = 9 / 16;      // 높이 / 폭
      this.strokes = [];
      this.live = new Map();    // 지금 긋고 있는 획
      this.erasing = new Map(); // 지우는 중인 손짓
      this.history = [];
    }

    // 다시 그려야 하는 범위를 돌려준다: 'live' | 'add' | 'all' | null
    apply(owner, m) {
      const key = `${owner}:${m.id}`;
      switch (m.t) {
        case 'start':
          this.live.set(key, { tool: m.tool, color: m.color, w: m.w, p: m.p.slice() });
          return 'live';
        case 'move': {
          const s = this.live.get(key);
          if (!s) return null;
          for (const v of m.p) s.p.push(v);
          return 'live';
        }
        case 'end': return this.#commit(key);
        case 'cancel':
          return this.live.delete(key) ? 'live' : null;
        case 'erase': return this.#erase(key, m.p);
        case 'undo': return this.#undo();
        case 'clear':
          if (!this.strokes.length) return null;
          this.#remember({ before: this.strokes });
          this.strokes = [];
          return 'all';
        default: return null;
      }
    }

    // 연결이 끊긴 패드가 긋던 획은 거기까지 남긴다
    leave(owner) {
      const mine = `${owner}:`;
      for (const key of [...this.live.keys()]) if (key.startsWith(mine)) this.#commit(key);
      for (const key of [...this.erasing.keys()]) if (key.startsWith(mine)) this.erasing.delete(key);
      return 'all';
    }

    #commit(key) {
      if (this.erasing.delete(key)) return null;
      const s = this.live.get(key);
      if (!s) return null;
      this.live.delete(key);
      this.#remember({ before: this.strokes });
      this.strokes = [...this.strokes, s];
      return 'add';
    }

    #erase(key, pts) {
      let g = this.erasing.get(key);
      if (!g) this.erasing.set(key, (g = { x: pts[0], y: pts[1], saved: false }));
      const gone = new Set();
      for (let i = 0; i < pts.length; i += 2) {
        const dx = pts[i] - g.x;
        const dy = pts[i + 1] - g.y;
        // 빠르게 문질러도 건너뛰지 않도록 사이를 채워 검사한다
        const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy * this.ratio) / ERASE_RADIUS));
        for (let k = 1; k <= steps; k++) {
          const x = g.x + (dx * k) / steps;
          const y = g.y + (dy * k) / steps;
          for (const s of this.strokes) if (!gone.has(s) && hits(s, x, y, this.ratio)) gone.add(s);
        }
        g.x = pts[i];
        g.y = pts[i + 1];
      }
      if (!gone.size) return null;
      if (!g.saved) { this.#remember({ before: this.strokes }); g.saved = true; }
      this.strokes = this.strokes.filter((s) => !gone.has(s));
      return 'all';
    }

    #remember(entry) {
      this.history.push(entry);
      if (this.history.length > 200) this.history.shift();
    }

    #undo() {
      const last = this.history.pop();
      if (!last) return null;
      this.strokes = last.before;
      return 'all';
    }
  }

  return { drawStroke, drawLaser, Board, ERASE_RADIUS };
});
