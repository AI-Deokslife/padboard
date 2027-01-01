// 패드에서 온 메시지를 검사해 아는 모양만 통과시킨다
const MAX_POINTS = 6000;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const TOOLS = ['pen', 'marker', 'line', 'rect', 'ellipse', 'ghost'];
const SURFACES = ['screen', 'white', 'chalk'];
const MOUSE = ['click', 'down', 'move', 'up'];
const LENS = ['on', 'off', 'in', 'out', 'size'];
const isColor = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const isId = (v) => typeof v === 'string' && /^[\w-]{1,40}$/.test(v);

function numbers(list, size) {
  if (!Array.isArray(list) || list.length === 0 || list.length % size || list.length > MAX_POINTS) return null;
  if (!list.every(Number.isFinite)) return null;
  return list.map((v) => clamp(v, 0, 1));
}

function sanitize(m) {
  if (!m || typeof m !== 'object') return null;
  switch (m.t) {
    case 'start': {
      const p = numbers(m.p, 3);
      if (!p || !isId(m.id) || !TOOLS.includes(m.tool)) return null;
      if (!isColor(m.color) || !Number.isFinite(m.w)) return null;
      const s = { t: 'start', id: m.id, tool: m.tool, color: m.color, w: clamp(m.w, 0.0005, 0.05), p };
      if (m.tool !== 'ghost') return s;
      return Number.isFinite(m.fade) ? { ...s, fade: clamp(m.fade, 0.5, 10) } : null;
    }
    case 'move': {
      const p = numbers(m.p, 3);
      return p && isId(m.id) ? { t: 'move', id: m.id, p } : null;
    }
    case 'end':
    case 'cancel':
      return isId(m.id) ? { t: m.t, id: m.id } : null;
    case 'erase': {
      const p = numbers(m.p, 2);
      return p && isId(m.id) ? { t: 'erase', id: m.id, p, part: m.part === true } : null;
    }
    case 'grab': {
      const p = numbers(m.p, 2);
      return p && isId(m.id) ? { t: 'grab', id: m.id, p } : null;
    }
    case 'laser': {
      const p = numbers(m.p, 2);
      return p && isId(m.id) && isColor(m.color) ? { t: 'laser', id: m.id, color: m.color, p } : null;
    }
    case 'mouse': {
      const p = numbers([m.x, m.y], 2);
      if (p && m.a === 'wheel') {
        if (!Number.isInteger(m.dx) || !Number.isInteger(m.dy)) return null;
        return { t: 'mouse', a: 'wheel', x: p[0], y: p[1], dx: clamp(m.dx, -10, 10), dy: clamp(m.dy, -10, 10) };
      }
      return p && MOUSE.includes(m.a) ? { t: 'mouse', a: m.a, x: p[0], y: p[1] } : null;
    }
    case 'surface':
      return SURFACES.includes(m.kind) ? { t: 'surface', kind: m.kind } : null;
    case 'lens': {
      if (LENS.includes(m.a)) return { t: 'lens', a: m.a };
      const p = m.a === 'move' ? numbers([m.x, m.y], 2) : null;
      return p && { t: 'lens', a: 'move', x: p[0], y: p[1] };
    }
    case 'page':
      return m.dir === 1 || m.dir === -1 ? { t: 'page', dir: m.dir } : null;
    case 'unselect':
    case 'undo':
    case 'redo':
    case 'clear':
    case 'save':
      return { t: m.t };
    case 'answer':
      return typeof m.sdp === 'string' && m.sdp.length < 100000 ? { t: 'answer', sdp: m.sdp } : null;
    case 'ice': {
      const c = m.c;
      if (!c || typeof c.candidate !== 'string' || c.candidate.length > 2000) return null;
      return {
        t: 'ice',
        c: {
          candidate: c.candidate,
          sdpMid: typeof c.sdpMid === 'string' ? c.sdpMid : null,
          sdpMLineIndex: Number.isInteger(c.sdpMLineIndex) ? c.sdpMLineIndex : null,
        },
      };
    }
    default:
      return null;
  }
}

module.exports = { sanitize };
