const done = document.getElementById('done');
const live = document.getElementById('live');
const doneCtx = done.getContext('2d');
const liveCtx = live.getContext('2d');
// 화면 위 판서, 흰 판, 칠판을 따로 둔다. 다녀와도 쓰던 것이 남아 있다.
const boards = { screen: new Ink.Board(), white: new Ink.Board(), chalk: new Ink.Board() };
let board = boards.screen;
let hintTimer = 0;
const pressed = new Map(); // PC 화면에 닿아 있는 손가락, 펜, 마우스
const lasers = new Map(); // 패드마다 하나. 판서가 아니므로 저장도 되돌리기도 하지 않는다
let ghostTimer = 0;
let redrawAll = false;
let scheduled = false;

function paint() {
  scheduled = false;
  if (redrawAll) {
    redrawAll = false;
    doneCtx.clearRect(0, 0, done.width, done.height);
    for (const s of board.strokes) Ink.drawStroke(doneCtx, s, done.width, done.height);
  }
  liveCtx.clearRect(0, 0, live.width, live.height);
  for (const s of board.live.values()) Ink.drawStroke(liveCtx, s, live.width, live.height);
  paintGhosts();
  if (board.selection) Ink.drawHandles(liveCtx, board.selection, live.width, live.height);
  for (const a of pressed.values()) if (Ink.isEraser(a.tool)) ring(a.at);
  for (const [owner, l] of lasers) {
    if (!Ink.drawLaser(liveCtx, l, live.width, live.height, performance.now())) lasers.delete(owner);
  }
  if ([...lasers.values()].some((l) => l.trail.length)) schedule(); // 꼬리가 다 사라질 때까지
}

// 사라지는 펜: 다 쓴 뒤 정한 시간만큼 머물다가 옅어지며 없어진다
const FADE_OUT = 500;
function paintGhosts() {
  const now = performance.now();
  clearTimeout(ghostTimer);
  let next = Infinity;
  board.ghosts = board.ghosts.filter((s) => {
    s.at ??= now;
    const over = now - s.at - s.fade * 1000;
    if (over >= FADE_OUT) return false;
    Ink.drawStroke(liveCtx, s, live.width, live.height, Math.min(1, 1 - over / FADE_OUT));
    next = Math.min(next, Math.max(0, -over));
    return true;
  });
  // 머무는 동안은 다시 그리지 않고 쉰다
  if (next === 0) schedule();
  else if (next < Infinity) ghostTimer = setTimeout(schedule, next);
}

// PC에서 지우는 동안 지우개 크기를 보여 준다
function ring([x, y]) {
  liveCtx.beginPath();
  liveCtx.arc(x * live.width, y * live.height, Ink.ERASE_RADIUS * live.width, 0, Math.PI * 2);
  liveCtx.lineWidth = 2 * devicePixelRatio;
  liveCtx.strokeStyle = '#868f9c';
  liveCtx.stroke();
}

function point(owner, msg) {
  const old = lasers.get(owner);
  const l = old ?? { trail: [] };
  // 새로 짚은 곳과 지난 꼬리를 잇지 않는다
  if (l.id !== msg.id) Object.assign(l, { id: msg.id, color: msg.color, trail: [] });
  const at = performance.now();
  for (let i = 0; i < msg.p.length; i += 2) {
    l.x = msg.p[i];
    l.y = msg.p[i + 1];
    l.trail.push({ x: l.x, y: l.y, at });
  }
  l.on = true;
  lasers.set(owner, l);
  schedule();
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(paint);
}

function resize() {
  for (const c of [done, live]) {
    c.width = Math.round(innerWidth * devicePixelRatio);
    c.height = Math.round(innerHeight * devicePixelRatio);
  }
  for (const b of Object.values(boards)) b.ratio = innerHeight / innerWidth;
  redrawAll = true;
  schedule();
}

function show(kind) {
  board.settle();
  board.ghosts = [];
  board = boards[kind];
  document.body.classList.remove('screen', 'white', 'chalk');
  document.body.classList.add(kind);
  const hint = document.getElementById('hint');
  hint.classList.toggle('on', kind !== 'screen');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hint.classList.remove('on'), 4000);
  redrawAll = true;
  schedule();
}

function handle(owner, msg) {
  if (msg.t === 'surface') { show(msg.kind); return; }
  if (msg.t === 'laser') { point(owner, msg); return; }
  const laser = lasers.get(owner);
  if (laser && (msg.t === 'leave' || msg.id === laser.id)) { laser.on = false; schedule(); }
  const change = msg.t === 'leave' ? board.leave(owner) : board.apply(owner, msg);
  if (!change) return;
  if (change === 'all') redrawAll = true;
  if (change === 'add' && !redrawAll) Ink.drawStroke(doneCtx, board.strokes.at(-1), done.width, done.height);
  schedule();
}
padboard.onInk(handle);

// PC에서 바로 쓰기 ---------------------------------------------------------
// 닿은 손가락마다 따로 긋는다. 큰 터치 모니터에서 두 사람이 함께 쓸 수 있다.

let tool = { tool: 'mouse' };
let count = 0;
const PALM_MS = 500; // 펜을 쓰는 동안과 뗀 직후에 닿는 것은 손바닥으로 본다
let penAt = -Infinity;
const full = () => ({ x: 0, y: 0, w: innerWidth, h: innerHeight });

// 획을 긋지 않는 도구는 누른 자리만 보낸다
const spot = (name) => (Ink.isEraser(name) ? 'erase' : name === 'laser' ? 'laser' : name === 'move' ? 'grab' : null);

function release(pointerId, type) {
  const a = pressed.get(pointerId);
  if (!a) return;
  pressed.delete(pointerId);
  if (a.pen) penAt = performance.now();
  schedule();
  handle(a.owner, { t: type === 'end' && a.shape && !a.moved ? 'cancel' : type, id: a.id });
}

padboard.onTool((next) => {
  for (const id of [...pressed.keys()]) release(id, 'end');
  if (tool.tool === 'move' && next.tool !== 'move') handle('pc', { t: 'unselect' });
  tool = next;
  document.body.classList.toggle('writing', tool.tool !== 'mouse');
});

addEventListener('pointerdown', (e) => {
  if (tool.tool === 'mouse' || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  release(e.pointerId, 'end'); // 뗀 신호가 빠졌던 것
  if (e.pointerType === 'touch' && ([...pressed.values()].some((a) => a.pen) || performance.now() - penAt < PALM_MS)) return;
  if (e.pointerType === 'pen') {
    // 펜보다 손바닥이 먼저 닿아 막 남긴 자국은 지운다
    for (const [id, a] of [...pressed]) if (a.touch && performance.now() - a.since < 300) release(id, 'cancel');
  }
  const p = Ink.point(e, full());
  const a = { owner: `pc${e.pointerId}`, id: String(++count), tool: tool.tool, from: p, at: p, shape: Ink.isShape(tool), moved: false, pen: e.pointerType === 'pen', touch: e.pointerType === 'touch', since: performance.now() };
  if (e.pointerType === 'pen' && (e.buttons & 34)) { a.tool = 'eraser'; a.shape = false; }
  pressed.set(e.pointerId, a);
  try { done.setPointerCapture(e.pointerId); } catch { /* 이미 떨어진 포인터 */ }
  schedule();
  if (spot(a.tool)) handle(a.owner, { t: spot(a.tool), id: a.id, color: tool.color, p: p.slice(0, 2), part: a.tool === 'rubber' });
  else handle(a.owner, { t: 'start', id: a.id, tool: a.tool, color: tool.color, w: tool.w, fade: tool.fade, p });
});

addEventListener('pointermove', (e) => {
  const a = pressed.get(e.pointerId);
  if (!a) return;
  const out = [];
  const events = e.getCoalescedEvents?.() ?? [];
  for (const ev of events.length ? events : [e]) {
    let p = Ink.point(ev, full());
    if (a.tool === 'line') p = Ink.straighten(a.from, p, innerWidth, innerHeight);
    if (p[0] === a.at[0] && p[1] === a.at[1]) continue;
    a.at = p;
    out.push(...(spot(a.tool) ? p.slice(0, 2) : p));
  }
  if (!out.length) return;
  a.moved = true;
  schedule();
  handle(a.owner, { t: spot(a.tool) ?? 'move', id: a.id, color: tool.color, p: out, part: a.tool === 'rubber' });
});
addEventListener('pointerup', (e) => release(e.pointerId, 'end'));
addEventListener('pointercancel', (e) => release(e.pointerId, 'end'));
addEventListener('contextmenu', (e) => e.preventDefault());

addEventListener('resize', resize);
resize();
