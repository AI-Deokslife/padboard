const $ = (id) => document.getElementById(id);
const stage = $('stage');
const video = $('video');
const canvas = $('ink');
const ctx = canvas.getContext('2d');

// 설정 ------------------------------------------------------------------

const COLORS = [['빨강', '#e5342b'], ['파랑', '#1f6bff'], ['초록', '#12a150'], ['노랑', '#ffd60a'], ['흰색', '#ffffff'], ['먹색', '#1a1e25']];
const WIDTHS = { pen: [0.0015, 0.0028, 0.0055], marker: [0.009, 0.015, 0.024] };
const WIDTH_NAMES = ['가늘게', '보통', '굵게'];
const state = { tool: 'pen', color: { pen: COLORS[0][1], marker: COLORS[3][1] }, width: { pen: 1, marker: 1 }, finger: true };
let penSeen = false;

try { Object.assign(state, JSON.parse(localStorage.getItem('padboard') ?? '{}')); } catch { /* 저장된 설정이 깨졌으면 기본값 */ }
const store = () => { try { localStorage.setItem('padboard', JSON.stringify(state)); } catch { /* 사생활 보호 모드 */ } };

// 연결 ------------------------------------------------------------------

const token = location.hash.slice(1);
let ws = null;
let pc = null;
let retry = 0;
let retryTimer = 0;
let videoTimer = 0;
let stopped = false;

const send = (msg) => {
  if (ws?.readyState !== 1) return false;
  ws.send(JSON.stringify(msg));
  return true;
};

function cover(title, text = '', label = '', action = null) {
  $('cover').hidden = !title;
  $('coverTitle').textContent = title ?? '';
  $('coverText').textContent = text;
  $('coverButton').hidden = !label;
  $('coverButton').textContent = label;
  $('coverButton').onclick = action;
}

function connect() {
  clearTimeout(retryTimer);
  clearTimeout(videoTimer);
  if (stopped) return;
  dropActive();
  pc?.close();
  pc = null;
  if (ws) { ws.onclose = null; ws.close(); }
  const mine = new WebSocket(`ws://${location.host}/ws`);
  ws = mine;
  mine.onopen = () => mine.send(JSON.stringify({ t: 'hello', token }));
  mine.onmessage = (e) => onMessage(JSON.parse(e.data)).catch((err) => { console.error(err); mine.close(); });
  mine.onclose = (e) => {
    if (ws !== mine) return;
    dropActive();
    if (e.code === 4003) {
      stopped = true;
      pc?.close();
      cover('QR을 다시 찍어 주세요', 'PC에서 프로그램을 다시 열었거나 QR을 새로 만들면 예전 주소로는 들어올 수 없어요.');
      return;
    }
    cover('PC에 다시 연결하고 있어요', 'PC에서 PadBoard가 켜져 있는지, 같은 와이파이인지 확인해 주세요.');
    retryTimer = setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
  };
}

const pendingIce = [];
async function onMessage(m) {
  if (m.t === 'offer') {
    pc?.close();
    pendingIce.length = 0;
    const mine = (pc = new RTCPeerConnection());
    mine.onicecandidate = (e) => { if (e.candidate && pc === mine) send({ t: 'ice', c: e.candidate.toJSON() }); };
    mine.ontrack = (e) => {
      // 영상을 쌓아 두지 말고 오는 대로 보여 준다
      try { e.receiver.jitterBufferTarget = 0; } catch { /* 지원하지 않는 브라우저 */ }
      if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = 0;
      video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      play();
    };
    mine.onconnectionstatechange = () => {
      if (pc === mine && mine.connectionState === 'failed') ws?.close();
    };
    clearTimeout(videoTimer);
    videoTimer = setTimeout(() => cover('화면이 오지 않고 있어요',
      '와이파이가 기기끼리의 연결을 막고 있을 수 있어요. PC의 모바일 핫스팟에 패드를 연결한 뒤 QR을 다시 찍어 주세요.',
      '다시 연결하기', () => { cover('PC에 연결하고 있어요'); connect(); }), 12000);
    await mine.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    const answer = await mine.createAnswer();
    await mine.setLocalDescription(answer);
    send({ t: 'answer', sdp: answer.sdp });
    for (const c of pendingIce.splice(0)) await addIce(c);
  } else if (m.t === 'ice') {
    if (pc?.remoteDescription) await addIce(m.c);
    else pendingIce.push(m.c);
  } else if (m.t === 'paged') {
    if (!m.ok) toast('쪽을 넘기지 못했어요. PC에서 PadBoard를 다시 열어 주세요.');
    else if (!state.pageTold) { state.pageTold = true; store(); toast('쪽을 넘기면 판서는 지워져요. 되돌리기로 되살릴 수 있어요'); }
  } else if (m.t === 'saved') {
    toast(m.name ? 'PC의 사진 폴더 안 PadBoard에 저장했어요' : '저장하지 못했어요. 다시 눌러 주세요.');
  }
}

const addIce = (c) => pc.addIceCandidate(c).catch((err) => console.warn('연결 후보를 쓰지 못함', err));

function play() {
  video.play().catch(() => cover('준비됐어요', '', '화면 보기', () => { video.play(); cover(null); }));
}

video.addEventListener('playing', () => {
  clearTimeout(videoTimer);
  retry = 0;
  cover(null);
  layout();
  if (!state.zoomTold) { state.zoomTold = true; store(); toast('두 손가락을 벌리면 패드에서만 확대돼요'); }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { dropActive(); return; }
  if (ws?.readyState !== 1 || pc?.connectionState !== 'connected') { retry = 0; connect(); } else play();
});

let toastTimer = 0;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3000);
}

// 판서 ------------------------------------------------------------------
// 획은 PC로 보내 PC 화면에 그린다. 그 화면이 영상으로 돌아올 때까지만 패드에도 잠깐 그려 둔다.

const LINGER = 700;
let active = null;
let lingering = [];
let outbox = [];
let frame = 0;
let count = 0;
const session = Math.random().toString(36).slice(2, 8);

// 패드에서 PC 화면이 놓인 자리. 확대는 이 값만 바꾸므로 PC 화면은 그대로다.
const MAX_ZOOM = 5;
const view = { zoom: 1, x: 0, y: 0, w: 1, h: 1 };
let fit = { w: 1, h: 1 }; // 확대하지 않았을 때의 크기

function layout() {
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const scale = Math.min(stage.clientWidth / vw, stage.clientHeight / vh);
  // 방향을 돌려도 보던 곳이 가운데에 남게 한다
  const cx = (canvas.clientWidth / 2 - view.x) / view.w;
  const cy = (canvas.clientHeight / 2 - view.y) / view.h;
  fit = { w: vw * scale, h: vh * scale };
  video.style.width = `${fit.w}px`;
  video.style.height = `${fit.h}px`;
  canvas.width = Math.round(stage.clientWidth * devicePixelRatio);
  canvas.height = Math.round(stage.clientHeight * devicePixelRatio);
  place(view.zoom, cx, cy, stage.clientWidth / 2, stage.clientHeight / 2);
}

// PC 화면의 (px, py) 지점이 패드의 (sx, sy)에 오도록 놓는다
function place(zoom, px, py, sx, sy) {
  view.zoom = Math.min(MAX_ZOOM, Math.max(1, zoom));
  view.w = fit.w * view.zoom;
  view.h = fit.h * view.zoom;
  // 확대했을 때 맨 아래가 도구 막대에 가리지 않도록 그만큼 더 올릴 수 있다
  const bar = view.zoom > 1 && !$('bar').hidden ? $('bar').offsetHeight + 8 : 0;
  view.x = within(sx - px * view.w, stage.clientWidth, view.w, 0);
  view.y = within(sy - py * view.h, stage.clientHeight, view.h, bar);
  video.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
  $('reset').hidden = view.zoom === 1;
  $('reset').textContent = `${view.zoom.toFixed(1)}배, 원래 크기로`;
  requestPaint();
}

function within(pos, room, size, extra) {
  if (size <= room) return (room - size) / 2;
  return Math.min(0, Math.max(room - size - extra, pos));
}

function requestPaint() { frame ||= requestAnimationFrame(paint); }

function paint() {
  frame = 0;
  flush();
  const W = view.w * devicePixelRatio;
  const H = view.h * devicePixelRatio;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.translate(view.x * devicePixelRatio, view.y * devicePixelRatio);
  for (const s of lingering) Ink.drawStroke(ctx, s, W, H);
  if (!active) return;
  if (active.erase) {
    const [x, y] = active.at;
    ctx.beginPath();
    ctx.arc(x * W, y * H, Ink.ERASE_RADIUS * W, 0, Math.PI * 2);
    ctx.lineWidth = 2 * devicePixelRatio;
    ctx.strokeStyle = '#868f9c';
    ctx.stroke();
  } else if (active.laser) {
    // 꼬리는 PC에서 그려 영상으로 온다. 여기서는 손끝의 점만 바로 보여 준다.
    Ink.drawLaser(ctx, { on: true, x: active.at[0], y: active.at[1], trail: [] }, W, H, 0);
  } else {
    Ink.drawStroke(ctx, active.stroke, W, H);
  }
}

function flush() {
  if (!active || !outbox.length) return;
  send({ t: active.erase ? 'erase' : active.laser ? 'laser' : 'move', id: active.id, p: outbox });
  outbox = [];
}

const clamp = (v) => Math.min(1, Math.max(0, v));
const round = (v) => Math.round(v * 1e5) / 1e5;

function point(e) {
  const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
  return [round(clamp((e.clientX - view.x) / view.w)), round(clamp((e.clientY - view.y) / view.h)), round(pressure)];
}

function begin(e) {
  // 펜 뒤쪽 지우개(32)나 S펜 옆 버튼(2)을 누르고 그으면 지우개로 쓴다
  const erase = state.tool === 'eraser' || (e.pointerType === 'pen' && (e.buttons & 34) !== 0);
  const p = point(e);
  const id = `${session}-${++count}`;
  outbox = [];
  active = { id, pointer: e.pointerId, type: e.pointerType, since: performance.now(), erase, laser: !erase && state.tool === 'laser', at: p };
  if (erase) {
    lingering = [];
    send({ t: 'erase', id, p: [p[0], p[1]] });
  } else if (active.laser) {
    send({ t: 'laser', id, p: [p[0], p[1]] });
  } else {
    const w = WIDTHS[state.tool][state.width[state.tool]];
    active.stroke = { tool: state.tool, color: state.color[state.tool], w, p: p.slice() };
    send({ t: 'start', id, tool: state.tool, color: active.stroke.color, w, p });
  }
  requestPaint();
}

function finish(type) {
  if (!active) return;
  flush();
  const done = active;
  send({ t: type, id: done.id });
  active = null;
  if (type === 'end' && done.stroke) {
    lingering.push(done.stroke);
    setTimeout(() => { lingering = lingering.filter((s) => s !== done.stroke); requestPaint(); }, LINGER);
  }
  requestPaint();
}

function dropActive() { finish('end'); touches.clear(); gesture = null; }

// 손가락 동작 -------------------------------------------------------------
// 두 손가락: 확대와 이동. 한 손가락: 손가락 쓰기가 켜져 있으면 판서, 꺼져 있으면 확대한 화면 이동.

const PALM_MS = 500;  // 펜을 뗀 직후 닿는 것은 손바닥으로 본다
const SLACK = 10;     // 이만큼(px) 움직여야 확대와 이동을 시작한다
const touches = new Map();
let gesture = null;
let penAt = -Infinity;

function grip() {
  const [a, b = a] = [...touches.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
}

// 손가락 수가 바뀔 때마다 지금 모습을 기준으로 다시 잡는다
function regrip() {
  if (!touches.size) { gesture = null; return; }
  const g = grip();
  gesture = {
    ...g,
    moving: gesture?.moving ?? false,
    since: gesture?.since ?? performance.now(),
    before: gesture?.before ?? { ...view },
    zoom: view.zoom,
    px: (g.x - view.x) / view.w,
    py: (g.y - view.y) / view.h,
  };
}

function touchDown(e) {
  if (e.isPrimary) {
    // 첫 손가락이 새로 닿았으면 전에 남은 것은 뗀 신호가 빠진 것이다
    touches.clear();
    gesture = null;
    if (active?.type === 'touch') finish('end');
  }
  if (active?.type === 'pen' || performance.now() - penAt < PALM_MS || touches.size >= 2) return;
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (state.finger && touches.size === 1) { begin(e); return; }
  if (active) {
    // 확대하려고 먼저 닿은 손가락이 남긴 점은 지우고, 한참 쓰던 획은 살린다
    finish(performance.now() - active.since < 300 ? 'cancel' : 'end');
  }
  regrip();
}

function touchMove(e) {
  const t = touches.get(e.pointerId);
  if (!t || !gesture) return;
  t.x = e.clientX;
  t.y = e.clientY;
  const g = grip();
  if (!gesture.moving) {
    if (touches.size === 1 && view.zoom === 1) {
      // 옮길 것이 없는데 긋고 있다면 쓰려는 것이다. 펜이 손가락으로 잡히는 기기도 있다.
      if (Math.hypot(g.x - gesture.x, g.y - gesture.y) > 60) {
        toast('글씨가 안 써지면 아래 도구에서 손가락을 켜 주세요');
        touches.clear();
        gesture = null;
      }
      return;
    }
    if (Math.hypot(g.x - gesture.x, g.y - gesture.y) < SLACK && Math.abs(g.d - gesture.d) < SLACK) return;
    regrip(); // 여기까지 움직인 만큼 화면이 튀지 않게 한다
    gesture.moving = true;
    return;
  }
  place(touches.size === 2 && gesture.d ? gesture.zoom * (g.d / gesture.d) : view.zoom, gesture.px, gesture.py, g.x, g.y);
}

function touchUp(e) {
  if (!touches.delete(e.pointerId) || !gesture) return;
  if (view.zoom < 1.05) resetZoom();
  regrip();
}

// 펜이 닿으면 손가락 동작을 그만둔다. 막 시작한 움직임은 손바닥이었을 테니 되돌린다.
function penTakesOver() {
  if (gesture?.moving && performance.now() - gesture.since < 400) {
    const b = gesture.before;
    place(b.zoom, (0 - b.x) / b.w, (0 - b.y) / b.h, 0, 0);
  }
  touches.clear();
  gesture = null;
}

function resetZoom() { place(1, 0.5, 0.5, stage.clientWidth / 2, stage.clientHeight / 2); }
$('reset').onclick = () => { finish('end'); touches.clear(); gesture = null; resetZoom(); };

stage.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (e.pointerType === 'pen' && !penSeen) {
    penSeen = true;
    if (state.finger) { setFinger(false); toast('펜으로 쓰고, 손가락으로는 화면을 확대하고 옮겨요'); }
  }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  try { stage.setPointerCapture(e.pointerId); } catch { /* 이미 떨어진 포인터 */ }
  if (e.pointerType === 'touch') { touchDown(e); return; }
  if (active) {
    if (active.type === 'pen' && e.pointerType !== 'pen') return;
    // 손바닥이 먼저 닿은 획은 버린다. 펜의 획이 남아 있으면 뗀 신호가 빠진 것이니 마치고 새로 쓴다.
    finish(active.type === 'touch' ? 'cancel' : 'end');
  }
  penTakesOver();
  begin(e);
});

stage.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') touchMove(e);
  if (active?.pointer !== e.pointerId) return;
  // 모아서 온 중간 점까지 쓰면 빠른 글씨도 각지지 않는다 (http에서는 지원하지 않는 브라우저가 있다)
  const events = e.getCoalescedEvents?.() ?? [];
  for (const ev of events.length ? events : [e]) {
    const p = point(ev);
    if (p[0] === active.at[0] && p[1] === active.at[1]) continue;
    active.at = p;
    if (active.erase || active.laser) outbox.push(p[0], p[1]);
    else { outbox.push(...p); active.stroke.p.push(...p); }
  }
  requestPaint();
});

function lift(e) {
  if (e.pointerType === 'pen') penAt = performance.now();
  touchUp(e);
}
stage.addEventListener('pointerup', (e) => { lift(e); if (active?.pointer === e.pointerId) finish('end'); });
stage.addEventListener('pointercancel', (e) => {
  lift(e);
  if (active?.pointer === e.pointerId) finish(e.pointerType === 'touch' ? 'cancel' : 'end');
});
// 아이패드의 손글씨 입력, 확대, 길게 누르기 메뉴가 판서를 끊지 않게 한다
for (const type of ['touchstart', 'touchmove', 'touchend']) {
  stage.addEventListener(type, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
}
for (const type of ['contextmenu', 'gesturestart', 'dblclick', 'selectstart']) {
  document.addEventListener(type, (e) => e.preventDefault());
}

// 도구 막대 -------------------------------------------------------------

function button(parent, name, style, onclick) {
  const b = document.createElement('button');
  const i = document.createElement('i');
  Object.assign(i.style, style);
  b.append(i);
  b.setAttribute('aria-label', name);
  b.onclick = onclick;
  parent.append(b);
  return b;
}

const inkTool = () => (state.tool === 'marker' ? 'marker' : 'pen');
function pick(change) {
  // 지우개나 포인터를 쓰다가 색이나 굵기를 고르면 펜으로 돌아간다
  state.tool = inkTool();
  change(state.tool);
  refresh();
}
const colorButtons = COLORS.map(([name, c]) => button($('colors'), name, { background: c }, () => pick((t) => { state.color[t] = c; })));
const widthButtons = WIDTH_NAMES.map((name, i) => button($('widths'), name, { height: `${[2, 5, 9][i]}px` }, () => pick((t) => { state.width[t] = i; })));

function refresh() {
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === state.tool);
  colorButtons.forEach((b, i) => b.setAttribute('aria-pressed', COLORS[i][1] === state.color[inkTool()]));
  widthButtons.forEach((b, i) => b.setAttribute('aria-pressed', i === state.width[inkTool()]));
  $('finger').setAttribute('aria-pressed', state.finger);
  store();
}

function setFinger(on) { state.finger = on; refresh(); }

for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => { state.tool = b.dataset.tool; refresh(); };
const command = (t) => () => { finish('end'); lingering = []; requestPaint(); send({ t }); };
$('undo').onclick = command('undo');
$('clear').onclick = command('clear');
for (const b of document.querySelectorAll('[data-page]')) {
  b.onclick = () => { finish('end'); lingering = []; requestPaint(); if (!send({ t: 'page', dir: Number(b.dataset.page) })) toast('PC와 연결되면 다시 눌러 주세요'); };
}
$('save').onclick = () => { if (!send({ t: 'save' })) toast('PC와 연결되면 다시 눌러 주세요'); };
$('finger').onclick = () => { setFinger(!state.finger); toast(state.finger ? '한 손가락으로 쓰고, 두 손가락으로 확대해요' : '손가락은 화면을 확대하고 옮길 때만 써요'); };
$('fold').onclick = () => { $('bar').hidden = true; $('mini').hidden = false; };
$('unfold').onclick = () => { $('bar').hidden = false; $('mini').hidden = true; };

const root = document.documentElement;
const enterFull = root.requestFullscreen ?? root.webkitRequestFullscreen;
$('full').hidden = !enterFull;
$('full').onclick = () => {
  if (document.fullscreenElement ?? document.webkitFullscreenElement) (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
  else Promise.resolve(enterFull.call(root)).catch(() => toast('이 브라우저에서는 전체 화면을 쓸 수 없어요'));
};

new ResizeObserver(layout).observe(stage);
video.addEventListener('resize', layout);
refresh();
layout();
if (token) connect();
else cover('QR로 들어와 주세요', 'PC의 PadBoard 창에 있는 QR을 카메라로 찍으면 연결돼요.');
