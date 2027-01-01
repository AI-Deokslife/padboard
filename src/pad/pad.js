const $ = (id) => document.getElementById(id);
const stage = $('stage');
const video = $('video');
const canvas = $('ink');
const ctx = canvas.getContext('2d');

// 설정 ------------------------------------------------------------------

const { COLORS, WIDTHS, WIDTH_NAMES, FADES } = Ink;
const state = { tool: 'pen', color: { pen: COLORS[0][1], marker: COLORS[3][1], laser: COLORS[0][1], ghost: COLORS[0][1] }, width: { pen: 2, marker: 2 }, widthSteps: 5, fade: 3, eraser: 'eraser', finger: true };
let penSeen = false;
let remote = { mouse: false, writing: false, surface: 'screen' }; // PC가 알려 준 상태

try {
  const saved = JSON.parse(localStorage.getItem('padboard') ?? '{}');
  // 3단계이던 때 고른 굵기는 비슷한 단계로 옮긴다
  if (saved.width && saved.widthSteps !== 5) for (const k of Object.keys(saved.width)) saved.width[k] += 1;
  Object.assign(state, saved, { widthSteps: 5, color: { ...state.color, ...saved.color }, width: { ...state.width, ...saved.width } });
  if (state.tool === 'mouse') state.tool = 'pen'; // PC 클릭은 들어올 때마다 새로 고른다
} catch { /* 저장된 설정이 깨졌으면 기본값 */ }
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
      feedLens();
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
  } else if (m.t === 'config') {
    onConfig(m);
  } else if (m.t === 'lens') {
    onLens(m.rect);
  } else if (m.t === 'mouse-failed') {
    toast('PC를 누르지 못했어요. PC에서 PadBoard를 다시 열어 주세요.');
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
  // 맨 아래가 도구 막대에 가리지 않도록, 남는 자리가 있거나 확대했으면 그만큼 더 올린다
  const bar = !$('bar').hidden ? $('bar').offsetHeight + 8 : 0;
  view.x = within(sx - px * view.w, stage.clientWidth, view.w, 0);
  view.y = within(sy - py * view.h, stage.clientHeight, view.h, bar);
  video.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
  placeLens();
  $('reset').hidden = view.zoom === 1;
  $('reset').textContent = `${view.zoom.toFixed(1)}배, 원래 크기로`;
  requestPaint();
}

function within(pos, room, size, extra) {
  if (size <= room) return Math.max(0, Math.min((room - size) / 2, room - size - extra));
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
  if (!active || active.mouse || active.grab) return;
  if (active.erase) {
    const [x, y] = active.at;
    ctx.beginPath();
    ctx.arc(x * W, y * H, Ink.ERASE_RADIUS * W, 0, Math.PI * 2);
    ctx.lineWidth = 2 * devicePixelRatio;
    ctx.strokeStyle = '#868f9c';
    ctx.stroke();
  } else if (active.laser) {
    // 꼬리는 PC에서 그려 영상으로 온다. 여기서는 손끝의 점만 바로 보여 준다.
    Ink.drawLaser(ctx, { on: true, color: state.color.laser, x: active.at[0], y: active.at[1], trail: [] }, W, H, 0);
  } else {
    Ink.drawStroke(ctx, active.stroke, W, H);
  }
}

function flush() {
  if (!active || !outbox.length) return;
  send({ t: active.erase ? 'erase' : active.grab ? 'grab' : active.laser ? 'laser' : 'move', id: active.id, color: active.laser ? state.color.laser : undefined, part: active.part, p: outbox });
  outbox = [];
}

const point = (e) => Ink.point(e, view);

function begin(e) {
  if (state.tool === 'mouse') {
    // 누를지 끌지, 아니면 두 손가락 확대일지는 움직여 보거나 떼어 봐야 안다
    active = { pointer: e.pointerId, type: e.pointerType, since: performance.now(), mouse: true, dragging: false, x: e.clientX, y: e.clientY, at: point(e) };
    return;
  }
  // 펜 뒤쪽 지우개(32)나 S펜 옆 버튼(2)을 누르고 그으면 지우개로 쓴다
  const erase = Ink.isEraser(state.tool) || (e.pointerType === 'pen' && (e.buttons & 34) !== 0);
  const p = point(e);
  const id = `${session}-${++count}`;
  outbox = [];
  active = { id, pointer: e.pointerId, type: e.pointerType, since: performance.now(), erase, part: erase && state.eraser === 'rubber', laser: !erase && state.tool === 'laser', grab: !erase && state.tool === 'move', at: p };
  if (erase) {
    lingering = [];
    send({ t: 'erase', id, p: [p[0], p[1]], part: active.part });
  } else if (active.grab) {
    lingering = [];
    send({ t: 'grab', id, p: [p[0], p[1]] });
  } else if (active.laser) {
    send({ t: 'laser', id, color: state.color.laser, p: [p[0], p[1]] });
  } else {
    const kind = widthKey();
    const w = WIDTHS[kind][state.width[kind]];
    active.stroke = { tool: state.tool, color: state.color[colorKey()], w, p: p.slice() };
    send({ t: 'start', id, tool: state.tool, color: active.stroke.color, w, fade: state.fade, p });
  }
  requestPaint();
}

function mouse(a, [x, y]) { send({ t: 'mouse', a, x, y }); }

// lifted: 화면에서 실제로 뗀 경우. 다른 까닭으로 끝날 때는 PC를 누르지 않는다.
function finish(type, lifted = false) {
  if (!active) return;
  if (active.mouse) {
    const m = active;
    active = null;
    if (m.dragging) mouse('up', m.at);
    else if (lifted && type === 'end') mouse('click', m.at);
    return;
  }
  // 점만 찍힌 도형은 남기지 않는다
  if (active.stroke && Ink.isShape(active.stroke) && active.stroke.p.length === 3) type = 'cancel';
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

function dropActive() { finish('end'); touches.clear(); gesture = null; lensHold = null; }

// 손가락 동작 -------------------------------------------------------------
// 두 손가락: 확대와 이동. PC 클릭을 쓸 때 나란히 밀면 PC를 스크롤한다. 한 손가락: 손가락 쓰기가 켜져 있으면 판서, 꺼져 있으면 확대한 화면 이동.

const PALM_MS = 500;  // 펜을 뗀 직후 닿는 것은 손바닥으로 본다
const NOTCH = 40;     // 이만큼(px) 밀 때마다 휠 한 칸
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
  for (const t of touches.values()) { t.fromX = t.x; t.fromY = t.y; }
  const g = grip();
  gesture = {
    ...g,
    moving: gesture?.moving ?? false,
    since: gesture?.since ?? performance.now(),
    before: gesture?.before ?? { ...view },
    scroll: gesture?.scroll ?? null, // 스크롤할 PC 화면의 자리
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
  if ((state.finger || state.tool === 'mouse') && touches.size === 1) { begin(e); return; }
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
  if (gesture.scroll) { if (touches.size === 2) scroll(g); return; }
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
    const way = touches.size === 2 && state.tool === 'mouse' && canMouse() ? together() : false;
    if (way === null) return;
    if (way) {
      gesture.scroll = [gesture.px, gesture.py].map((v) => Math.min(1, Math.max(0, v)));
      gesture.moving = true;
      scroll(g);
      return;
    }
    regrip(); // 여기까지 움직인 만큼 화면이 튀지 않게 한다
    gesture.moving = true;
    return;
  }
  place(touches.size === 2 && gesture.d ? gesture.zoom * (g.d / gesture.d) : view.zoom, gesture.px, gesture.py, g.x, g.y);
}

// 두 손가락이 나란히 움직이는지. 신호가 하나씩 와서, 한쪽만 움직인 동안은 아직 모른다(null).
function together() {
  const [a, b] = [...touches.values()].map((t) => ({ x: t.x - t.fromX, y: t.y - t.fromY }));
  const [far, near] = [Math.hypot(a.x, a.y), Math.hypot(b.x, b.y)].sort((p, q) => q - p);
  if (near < SLACK / 2) return far < SLACK * 3 ? null : false;
  return a.x * b.x + a.y * b.y > 0;
}

// 손가락을 따라 내용이 움직이게 한다. 한 칸이 안 되는 나머지는 다음으로 남긴다.
function scroll(g) {
  const right = Math.trunc((g.x - gesture.x) / NOTCH);
  const down = Math.trunc((g.y - gesture.y) / NOTCH);
  if (!right && !down) return;
  gesture.x += right * NOTCH;
  gesture.y += down * NOTCH;
  const [x, y] = gesture.scroll;
  send({ t: 'mouse', a: 'wheel', x, y, dx: right ? -right : 0, dy: down });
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
  if (active.mouse) {
    if (!active.dragging && Math.hypot(e.clientX - active.x, e.clientY - active.y) < 8) return;
    if (!active.dragging) { active.dragging = true; mouse('down', active.at); }
    active.at = point(e);
    mouse('move', active.at);
    return;
  }
  // 모아서 온 중간 점까지 쓰면 빠른 글씨도 각지지 않는다 (http에서는 지원하지 않는 브라우저가 있다)
  const events = e.getCoalescedEvents?.() ?? [];
  for (const ev of events.length ? events : [e]) {
    let p = point(ev);
    if (active.stroke?.tool === 'line') p = Ink.straighten(active.stroke.p, p, view.w, view.h);
    if (p[0] === active.at[0] && p[1] === active.at[1]) continue;
    active.at = p;
    if (active.erase || active.laser || active.grab) outbox.push(p[0], p[1]);
    else { outbox.push(...p); Ink.extend(active.stroke, p); }
  }
  requestPaint();
});

function lift(e) {
  if (e.pointerType === 'pen') penAt = performance.now();
  touchUp(e);
}
stage.addEventListener('pointerup', (e) => { lift(e); if (active?.pointer === e.pointerId) finish('end', true); });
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

// 줌 렌즈 ---------------------------------------------------------------
// PC에 뜬 렌즈는 화면 영상에 담기지 않는다. 같은 자리에 같은 영상을 키워서 그린다.

const lensVideo = $('lensVideo');
let lens = null;      // PC가 알려 준 자리와 배율
let lensHold = null;  // 렌즈를 끌고 있는 손가락이나 펜

function onLens(rect) {
  // 끄는 동안에는 손끝을 따르고, PC에서 늦게 돌아온 자리로 튀지 않게 한다
  lens = rect && lensHold ? { ...rect, x: lens.x, y: lens.y } : rect;
  if (!lens) lensHold = null;
  $('lens').hidden = !lens;
  $('lensToggle').setAttribute('aria-pressed', Boolean(lens));
  if (!lens) { lensVideo.srcObject = null; return; }
  $('lensZoom').textContent = `${lens.z}배`;
  document.querySelector('[data-lens=out]').disabled = lens.z === Lens.ZOOMS[0];
  document.querySelector('[data-lens=in]').disabled = lens.z === Lens.ZOOMS.at(-1);
  feedLens();
  placeLens();
}

function feedLens() {
  if (!lens || lensVideo.srcObject === video.srcObject) return;
  lensVideo.srcObject = video.srcObject;
  lensVideo.play().catch((err) => console.warn('렌즈 영상을 재생하지 못함', err));
}

function placeLens() {
  if (!lens) return;
  Object.assign($('lens').style, { left: `${view.x + lens.x * view.w}px`, top: `${view.y + lens.y * view.h}px`, width: `${lens.w * view.w}px`, height: `${lens.h * view.h}px` });
  Lens.fill(lensVideo, lens, view.w, view.h);
}

$('lens').addEventListener('pointerdown', (e) => {
  e.stopPropagation(); // 렌즈 위에서는 쓰지 않고 렌즈를 옮긴다
  closePop();
  if (lensHold || e.target.closest('.lens-bar') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  lensHold = { id: e.pointerId, x: e.clientX, y: e.clientY, from: { x: lens.x, y: lens.y } };
  try { $('lens').setPointerCapture(e.pointerId); } catch { /* 이미 떨어진 포인터 */ }
});
$('lens').addEventListener('pointermove', (e) => {
  e.stopPropagation();
  if (lensHold?.id !== e.pointerId) return;
  const into = (v, size) => Math.min(1 - size, Math.max(0, v));
  lens.x = into(lensHold.from.x + (e.clientX - lensHold.x) / view.w, lens.w);
  lens.y = into(lensHold.from.y + (e.clientY - lensHold.y) / view.h, lens.h);
  placeLens();
  send({ t: 'lens', a: 'move', x: lens.x, y: lens.y });
});
for (const type of ['pointerup', 'pointercancel']) {
  $('lens').addEventListener(type, (e) => { e.stopPropagation(); if (lensHold?.id === e.pointerId) lensHold = null; });
}
// 아이패드에서 touchstart를 막으면 단추의 click이 오지 않으므로 stage까지 올려 보내지 않는다
for (const type of ['touchstart', 'touchmove', 'touchend']) $('lens').addEventListener(type, (e) => e.stopPropagation());
for (const b of document.querySelectorAll('[data-lens]')) b.onclick = () => send({ t: 'lens', a: b.dataset.lens });
$('lensToggle').onclick = () => { closePop(); finish('end'); if (!send({ t: 'lens', a: lens ? 'off' : 'on' })) toast('PC와 연결되면 다시 눌러 주세요'); };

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

const colorKey = () => Ink.colorKey(state.tool);
const widthKey = () => Ink.widthKey(state.tool);
function pick(change, unusable) {
  // 색이나 굵기가 없는 도구를 쓰다가 고르면 펜으로 돌아간다
  if (unusable.includes(state.tool)) choose('pen');
  change();
  closePop();
  refresh();
}

// 펼쳐서 고르는 묶음. 사라지는 펜과 지우개는 누르면 바로 고른 것이 되고, 펼친 것은 쓰기 시작하면 닫힌다.
function closePop() { for (const p of document.querySelectorAll('.pop')) p.hidden = true; }
for (const b of document.querySelectorAll('[data-pop]')) {
  b.onclick = () => {
    const pop = $(b.dataset.pop);
    const open = pop.hidden;
    closePop();
    if (pop.id === 'times') choose('ghost');
    if (pop.id === 'erasers') choose(state.eraser);
    if (!open) return;
    pop.hidden = false;
    const r = b.getBoundingClientRect();
    const left = r.left + r.width / 2 - pop.offsetWidth / 2;
    pop.style.left = `${Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, left))}px`;
    pop.style.bottom = `${innerHeight - $('bar').getBoundingClientRect().top + 8}px`;
  };
}
stage.addEventListener('pointerdown', closePop, true);
addEventListener('resize', closePop);

function onConfig(m) {
  const moved = m.surface !== remote.surface;
  remote = m;
  if (moved) {
    finish('end');
    lingering = [];
    Ink.contrast(state.color, m.surface);
  }
  if (state.tool === 'mouse' && !canMouse()) { finish('cancel'); state.tool = 'pen'; }
  refresh();
  requestPaint();
}
const canMouse = () => remote.mouse && !remote.writing && remote.surface === 'screen';

const colorButtons = COLORS.map(([name, c]) => button($('colors'), name, { background: c }, () => pick(() => { state.color[colorKey()] = c; }, ['eraser', 'rubber', 'mouse', 'move'])));
const widthButtons = WIDTH_NAMES.map(([name, px], i) => button($('widths'), name, { height: `${px}px` }, () => pick(() => { state.width[widthKey()] = i; }, ['eraser', 'rubber', 'mouse', 'laser', 'move'])));
const fadeButtons = FADES.map((sec) => {
  const b = document.createElement('button');
  b.textContent = `${sec}초`;
  b.onclick = () => { state.fade = sec; closePop(); choose('ghost'); };
  $('times').append(b);
  return b;
});

function choose(tool) {
  finish('end');
  if (state.tool === 'move' && tool !== 'move') send({ t: 'unselect' });
  state.tool = tool;
  if (Ink.isEraser(tool)) state.eraser = tool;
  refresh();
}

function refresh() {
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === state.tool);
  colorButtons.forEach((b, i) => b.setAttribute('aria-pressed', COLORS[i][1] === state.color[colorKey()]));
  widthButtons.forEach((b, i) => b.setAttribute('aria-pressed', i === state.width[widthKey()]));
  $('widthNow').style.height = `${WIDTH_NAMES[state.width[widthKey()]][1]}px`;
  document.querySelector('[data-pop=shapes]').setAttribute('aria-pressed', ['line', 'rect', 'ellipse', 'move'].includes(state.tool));
  document.querySelector('[data-pop=erasers]').setAttribute('aria-pressed', Ink.isEraser(state.tool));
  document.querySelector('[data-pop=times]').setAttribute('aria-pressed', state.tool === 'ghost');
  fadeButtons.forEach((b, i) => b.setAttribute('aria-pressed', FADES[i] === state.fade));
  $('fadeNow').textContent = `사라짐 ${state.fade}초`;
  document.querySelector('[data-pop=surfaces]').setAttribute('aria-pressed', remote.surface !== 'screen');
  for (const b of document.querySelectorAll('[data-surface]')) b.setAttribute('aria-pressed', b.dataset.surface === remote.surface);
  $('finger').setAttribute('aria-pressed', state.finger);
  store();
}

function setFinger(on) { state.finger = on; refresh(); }

for (const b of document.querySelectorAll('[data-tool]')) {
  b.onclick = () => {
    closePop();
    if (b.dataset.tool === 'mouse' && !canMouse()) {
      toast(!remote.mouse ? 'PC의 PadBoard 창에서 패드로 PC 클릭 허용을 켜 주세요'
        : remote.writing ? 'PC에서 판서하고 있어요. PC의 판서 도구에서 마우스를 고르면 쓸 수 있어요' : '원래 화면으로 돌아가면 쓸 수 있어요');
      return;
    }
    choose(b.dataset.tool);
    if (state.tool === 'move') toast('누른 채 끌면 옮겨지고, 도형은 모서리 점을 끌면 크기가 바뀌어요');
    if (state.tool === 'mouse') toast('누르면 클릭, 누른 채 움직이면 끌기, 두 손가락으로 밀면 스크롤이에요');
  };
}
for (const b of document.querySelectorAll('[data-surface]')) {
  b.onclick = () => { closePop(); finish('end'); if (!send({ t: 'surface', kind: b.dataset.surface })) toast('PC와 연결되면 다시 눌러 주세요'); };
}
const command = (t) => () => { finish('end'); lingering = []; requestPaint(); send({ t }); };
$('undo').onclick = command('undo');
$('redo').onclick = command('redo');
$('clear').onclick = command('clear');
for (const b of document.querySelectorAll('[data-page]')) {
  b.onclick = () => { finish('end'); lingering = []; requestPaint(); if (!send({ t: 'page', dir: Number(b.dataset.page) })) toast('PC와 연결되면 다시 눌러 주세요'); };
}
$('save').onclick = () => { closePop(); if (!send({ t: 'save' })) toast('PC와 연결되면 다시 눌러 주세요'); };
$('finger').onclick = () => { setFinger(!state.finger); toast(state.finger ? '한 손가락으로 쓰고, 두 손가락으로 확대해요' : '손가락은 화면을 확대하고 옮길 때만 써요'); };
$('fold').onclick = () => { closePop(); $('bar').hidden = true; $('mini').hidden = false; layout(); };
$('unfold').onclick = () => { $('bar').hidden = false; $('mini').hidden = true; layout(); };

const root = document.documentElement;
const enterFull = root.requestFullscreen ?? root.webkitRequestFullscreen;
$('full').hidden = !enterFull;
$('full').onclick = () => {
  closePop();
  if (document.fullscreenElement ?? document.webkitFullscreenElement) (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
  else Promise.resolve(enterFull.call(root)).catch(() => toast('이 브라우저에서는 전체 화면을 쓸 수 없어요'));
};

new ResizeObserver(layout).observe(stage);
video.addEventListener('resize', layout);
refresh();
layout();
if (token) connect();
else cover('QR로 들어와 주세요', 'PC의 PadBoard 창에 있는 QR을 카메라로 찍으면 연결돼요.');
