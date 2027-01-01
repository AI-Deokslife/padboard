const done = document.getElementById('done');
const live = document.getElementById('live');
const doneCtx = done.getContext('2d');
const liveCtx = live.getContext('2d');
const board = new Ink.Board();
const lasers = new Map(); // 패드마다 하나. 판서가 아니므로 저장도 되돌리기도 하지 않는다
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
  for (const [owner, l] of lasers) {
    if (!Ink.drawLaser(liveCtx, l, live.width, live.height, performance.now())) lasers.delete(owner);
  }
  if ([...lasers.values()].some((l) => l.trail.length)) schedule(); // 꼬리가 다 사라질 때까지
}

function point(owner, msg) {
  const old = lasers.get(owner);
  const l = old ?? { trail: [] };
  // 새로 짚은 곳과 지난 꼬리를 잇지 않는다
  if (l.id !== msg.id) Object.assign(l, { id: msg.id, trail: [] });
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
  board.ratio = innerHeight / innerWidth;
  redrawAll = true;
  schedule();
}

padboard.onInk((owner, msg) => {
  if (msg.t === 'laser') { point(owner, msg); return; }
  const laser = lasers.get(owner);
  if (laser && (msg.t === 'leave' || msg.id === laser.id)) { laser.on = false; schedule(); }
  const change = msg.t === 'leave' ? board.leave(owner) : board.apply(owner, msg);
  if (!change) return;
  if (change === 'all') redrawAll = true;
  if (change === 'add' && !redrawAll) Ink.drawStroke(doneCtx, board.strokes.at(-1), done.width, done.height);
  schedule();
});

addEventListener('resize', resize);
resize();
