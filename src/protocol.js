// 패드에서 온 메시지를 검사해 아는 모양만 통과시킨다
const MAX_POINTS = 6000;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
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
      if (!p || !isId(m.id) || !['pen', 'marker'].includes(m.tool)) return null;
      if (!/^#[0-9a-f]{6}$/i.test(m.color) || !Number.isFinite(m.w)) return null;
      return { t: 'start', id: m.id, tool: m.tool, color: m.color, w: clamp(m.w, 0.0005, 0.05), p };
    }
    case 'move': {
      const p = numbers(m.p, 3);
      return p && isId(m.id) ? { t: 'move', id: m.id, p } : null;
    }
    case 'end':
    case 'cancel':
      return isId(m.id) ? { t: m.t, id: m.id } : null;
    case 'erase':
    case 'laser': {
      const p = numbers(m.p, 2);
      return p && isId(m.id) ? { t: m.t, id: m.id, p } : null;
    }
    case 'page':
      return m.dir === 1 || m.dir === -1 ? { t: 'page', dir: m.dir } : null;
    case 'undo':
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
