const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { Board } = require('../src/shared/ink');
const { sanitize } = require('../src/protocol');
const { rank } = require('../src/network');
const { PadServer } = require('../src/server');

const line = (b, id, y) => {
  b.apply(1, { t: 'start', id, tool: 'pen', color: '#000000', w: 0.003, p: [0.1, y, 0.5] });
  b.apply(1, { t: 'move', id, p: [0.9, y, 0.5] });
  return b.apply(1, { t: 'end', id });
};

test('획 추가, 지우개, 실행 취소', () => {
  const b = new Board();
  assert.equal(line(b, 'a', 0.2), 'add');
  line(b, 'b', 0.8);
  assert.equal(b.apply(1, { t: 'erase', id: 'e', p: [0.5, 0.1] }), null);
  assert.equal(b.apply(1, { t: 'erase', id: 'e', p: [0.5, 0.95] }), 'all', '빠르게 지나가도 두 획 모두 지운다');
  assert.equal(b.strokes.length, 0);
  b.apply(1, { t: 'end', id: 'e' });
  b.apply(1, { t: 'undo' });
  assert.equal(b.strokes.length, 2, '한 번 문지른 것은 한 번에 되돌린다');
  b.apply(1, { t: 'clear' });
  b.apply(2, { t: 'undo' });
  assert.equal(b.strokes.length, 2, '다른 패드에서도 되돌릴 수 있다');
  b.apply(1, { t: 'undo' });
  b.apply(1, { t: 'undo' });
  assert.equal(b.strokes.length, 0);
  assert.equal(b.apply(1, { t: 'undo' }), null);
});

test('되돌린 것을 다시 실행하고, 새로 쓰면 다시 실행할 것은 없어진다', () => {
  const b = new Board();
  line(b, 'a', 0.2); line(b, 'b', 0.8);
  b.apply(1, { t: 'undo' }); b.apply(1, { t: 'undo' });
  assert.equal(b.apply(2, { t: 'redo' }), 'all');
  assert.equal(b.strokes.length, 1);
  b.apply(1, { t: 'redo' });
  assert.equal(b.strokes.length, 2);
  assert.equal(b.apply(1, { t: 'redo' }), null);
  b.apply(1, { t: 'undo' });
  line(b, 'c', 0.5);
  assert.equal(b.apply(1, { t: 'redo' }), null);
});

test('부분 지우개는 문지른 곳만 잘라 내고 한 번에 되돌린다', () => {
  const b = new Board();
  const rub = (id, ...p) => b.apply(1, sanitize({ t: 'erase', id, p, part: true }));
  line(b, 'a', 0.5);
  const whole = b.strokes[0];
  assert.equal(rub('e', 0.5, 0.5), 'all');
  assert.equal(b.strokes.length, 2);
  const [l, r] = b.strokes.map((s) => s.p);
  assert.ok(Math.abs(l.at(-3) - (0.5 - 0.0135)) < 1e-6 && Math.abs(r[0] - (0.5 + 0.0135)) < 1e-6, '지우개 테두리까지만 지운다');
  assert.deepEqual([l[0], r.at(-3)], [0.1, 0.9]);
  assert.equal(rub('e', 0.5, 0.5), null, '이미 지운 곳은 다시 문질러도 그대로다');
  b.apply(1, { t: 'end', id: 'e' });
  b.apply(1, { t: 'undo' });
  assert.deepEqual(b.strokes, [whole]);
  rub('f', 0.05, 0.5, 0.95, 0.5);
  assert.equal(b.strokes.length, 0, '끝까지 문지르면 부스러기 없이 모두 없어진다');

  // 네모는 한 변만 끊기고 나머지 모양은 그대로다
  b.apply(1, { t: 'start', id: 'r', tool: 'rect', color: '#000000', w: 0.003, p: [0.2, 0.2, 0.5] });
  b.apply(1, { t: 'move', id: 'r', p: [0.8, 0.8, 0.5] });
  b.apply(1, { t: 'end', id: 'r' });
  rub('g', 0.5, 0.2);
  assert.deepEqual(b.strokes.map((s) => s.tool), ['path', 'path']);
  assert.equal(b.apply(1, { t: 'erase', id: 'h', p: [0.8, 0.5] }), 'all', '남은 조각도 지울 수 있다');
});

test('사라지는 펜은 판서와 되돌리기에 남지 않는다', () => {
  const b = new Board();
  const ghost = { t: 'start', id: 'g', tool: 'ghost', color: '#000000', w: 0.003, fade: 99, p: [0, 0, 1] };
  assert.equal(sanitize(ghost).fade, 10);
  assert.equal(sanitize({ ...ghost, fade: undefined }), null);
  b.apply(1, sanitize(ghost));
  assert.equal(b.apply(1, { t: 'end', id: 'g' }), 'ghost');
  assert.deepEqual([b.strokes.length, b.ghosts.length, b.history.length], [0, 1, 0]);
  assert.equal(b.apply(1, { t: 'clear' }), 'all');
  assert.equal(b.ghosts.length, 0);
});

test('끊긴 패드의 획은 남고, 취소한 획은 사라진다', () => {
  const b = new Board();
  const start = (o, id) => b.apply(o, { t: 'start', id, tool: 'pen', color: '#000000', w: 0.003, p: [0, 0, 1] });
  start(1, 'a'); start(12, 'a');
  b.leave(1);
  assert.equal(b.strokes.length, 1);
  assert.equal(b.live.size, 1);
  b.apply(12, { t: 'cancel', id: 'a' });
  assert.equal(b.live.size, 0);
  assert.equal(b.strokes.length, 1);
});

test('잘못된 메시지는 버리고 좌표는 범위 안으로 맞춘다', () => {
  const ok = { t: 'start', id: 'a', tool: 'pen', color: '#ff0000', w: 9, p: [-1, 2, 0.5] };
  assert.deepEqual(sanitize(ok), { ...ok, w: 0.05, p: [0, 1, 0.5] });
  for (const bad of [null, 1, {}, { ...ok, color: 'red' }, { ...ok, p: [1] }, { ...ok, p: ['a', 1, 1] },
    { ...ok, id: '<x>' }, { t: 'move', id: 'a', p: [] }, { t: 'ice' }, { t: 'quit' }]) {
    assert.equal(sanitize(bad), null);
  }
});

test('쪽 넘기기는 두 방향만, 포인터는 판서에 남지 않는다', () => {
  assert.deepEqual(sanitize({ t: 'page', dir: 1, key: 'F4' }), { t: 'page', dir: 1 });
  for (const dir of [0, 2, '1', null, undefined]) assert.equal(sanitize({ t: 'page', dir }), null);
  const laser = sanitize({ t: 'laser', id: 'a', color: '#1f6bff', p: [0.1, 3] });
  assert.deepEqual(laser, { t: 'laser', id: 'a', color: '#1f6bff', p: [0.1, 1] });
  assert.equal(sanitize({ t: 'laser', id: 'a', p: [0.1, 0.1] }), null);
  const b = new Board();
  assert.equal(b.apply(1, laser), null);
  assert.equal(b.apply(1, { t: 'end', id: 'a' }), null);
  assert.equal(b.strokes.length, 0);
});

test('도형은 끝점만 바뀌고, 테두리를 문질러야 지워진다', () => {
  const b = new Board();
  const draw = (tool) => {
    b.apply(1, sanitize({ t: 'start', id: tool, tool, color: '#000000', w: 0.003, p: [0.2, 0.2, 0.5] }));
    b.apply(1, { t: 'move', id: tool, p: [0.5, 0.9, 0.5, 0.8, 0.8, 0.5] });
    b.apply(1, { t: 'end', id: tool });
  };
  for (const tool of ['rect', 'ellipse']) {
    draw(tool);
    assert.deepEqual(b.strokes[0].p, [0.2, 0.2, 0.5, 0.8, 0.8, 0.5]);
    assert.equal(b.apply(1, { t: 'erase', id: 'in', p: [0.5, 0.5] }), null, '안쪽은 지워지지 않는다');
    b.apply(1, { t: 'end', id: 'in' });
    assert.equal(b.apply(1, { t: 'erase', id: 'edge', p: [0.5, 0.2] }), 'all');
    b.apply(1, { t: 'end', id: 'edge' });
    assert.equal(b.strokes.length, 0);
  }
  assert.equal(sanitize({ t: 'start', id: 'a', tool: 'star', color: '#000000', w: 0.003, p: [0, 0, 1] }), null);
});

test('PC 클릭과 칠판 메시지는 아는 값만 통과한다', () => {
  assert.deepEqual(sanitize({ t: 'mouse', a: 'click', x: 2, y: 0.5, button: 'right' }), { t: 'mouse', a: 'click', x: 1, y: 0.5 });
  assert.deepEqual(sanitize({ t: 'mouse', a: 'wheel', x: 0.5, y: 0.5, dx: 0, dy: -99 }), { t: 'mouse', a: 'wheel', x: 0.5, y: 0.5, dx: 0, dy: -10 });
  for (const m of [{ a: 'wheel', x: 0, y: 0 }, { a: 'wheel', x: 0, y: 0, dx: 0, dy: 0.5 }, { a: 'right', x: 0, y: 0 }, { a: 'click', x: 0 }, { a: 'click', x: '0', y: 0 }]) assert.equal(sanitize({ t: 'mouse', ...m }), null);
  assert.deepEqual(sanitize({ t: 'surface', kind: 'chalk' }), { t: 'surface', kind: 'chalk' });
  assert.equal(sanitize({ t: 'surface', kind: 'black' }), null);
});

test('가상 어댑터는 뒤로, 기본 경로는 앞으로', () => {
  const r = rank([{ address: 'v', virtual: true }, { address: 'b' }, { address: 'a' }], 'a');
  assert.deepEqual(r.map((x) => x.address), ['a', 'b', 'v']);
  assert.equal(rank([{ address: 'v', virtual: true }, { address: 'b' }], 'v')[0].address, 'b');
});

test('서버: 키가 맞아야 들어오고, 파일은 정해진 것만 준다', async () => {
  const s = new PadServer({ token: 'good' });
  const port = await s.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    for (const f of ['/', '/ink.js', '/pad.js', '/pad.css', '/ui.css']) assert.equal((await fetch(base + f)).status, 200);
    assert.equal((await fetch(`${base}/../package.json`)).status, 404);
    assert.equal((await fetch(`${base}/main.js`)).status, 404);

    const open = (token) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token })));
      return ws;
    };
    const closed = (ws) => new Promise((r) => ws.on('close', (code) => r(code)));
    assert.equal(await closed(open('bad')), 4003);
    assert.equal(s.clients.size, 0);

    const joined = new Promise((r) => s.once('join', r));
    const ws = open('good');
    const id = await joined;
    const got = new Promise((r) => s.once('message', (i, m) => r([i, m])));
    ws.send('not json');
    ws.send(JSON.stringify({ t: 'undo' }));
    assert.deepEqual(await got, [id, { t: 'undo' }]);
    const end = closed(ws);
    s.renewToken();
    assert.equal(await end, 4003);
    assert.notEqual(s.token, 'good');
  } finally { s.close(); }
});

test('줌 렌즈: 모서리에 붙이면 화면 모서리까지 보이고, 가운데서는 바로 아래를 키운다', () => {
  const Lens = require('../src/shared/lens');
  for (const aspect of [16 / 9, 4 / 3, 3440 / 1440]) for (const size of [0, 1, 2]) for (const zoom of [0, 1, 2, 3]) {
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
    const at = (x, y) => Lens.rect({ zoom, size, x, y }, aspect);
    const first = Lens.source(at(0, 0));
    near(first.x, 0); near(first.y, 0);
    const last = Lens.source(at(1, 1));
    near(last.x + last.w, 1); near(last.y + last.h, 1);
    const r = at(null, null), s = Lens.source(r);
    near(r.x + r.w / 2, s.x + s.w / 2); near(r.w / s.w, Lens.ZOOMS[zoom]);
  }
  let s = { ...Lens.DEFAULT };
  for (let i = 0; i < 9; i++) s = Lens.change(s, { a: 'in' }, 1.6);
  assert.equal(Lens.rect(s, 1.6).z, 4);
  for (let i = 0; i < 9; i++) s = Lens.change(s, { a: 'out' }, 1.6);
  assert.equal(Lens.rect(s, 1.6).z, 1.5);
});

test('줌 렌즈 메시지는 아는 모양만 통과한다', () => {
  assert.deepEqual(sanitize({ t: 'lens', a: 'on', x: 9 }), { t: 'lens', a: 'on' });
  assert.deepEqual(sanitize({ t: 'lens', a: 'move', x: 2, y: -1 }), { t: 'lens', a: 'move', x: 1, y: 0 });
  assert.equal(sanitize({ t: 'lens', a: 'move', x: 'a', y: 0 }), null);
  assert.equal(sanitize({ t: 'lens', a: 'quit' }), null);
});

test('옮기기: 누른 획만 옮기고, 화면 밖으로 나가지 않고, 한 번에 되돌린다', () => {
  const b = new Board();
  const shape = (id, tool, x0, y0, x1, y1) => {
    b.apply(1, { t: 'start', id, tool, color: '#000000', w: 0.003, p: [x0, y0, 0.5] });
    b.apply(1, { t: 'move', id, p: [x1, y1, 0.5] });
    b.apply(1, { t: 'end', id });
  };
  const grab = (id, ...p) => b.apply(1, sanitize({ t: 'grab', id, p }));
  const near = (s, want) => want.forEach((v, i) => assert.ok(Math.abs(s.p[i] - v) < 1e-9, `${s.p} ${want}`));
  shape('small', 'ellipse', 0.3, 0.3, 0.4, 0.4);
  shape('big', 'rect', 0.2, 0.2, 0.6, 0.6);
  const start = b.strokes;

  assert.equal(grab('a', 0.9, 0.9), null, '빈 곳');
  assert.equal(grab('a', 0.35, 0.35), null, '빈 곳에서 시작했으면 지나가다 잡지 않는다');
  b.apply(1, { t: 'end', id: 'a' });
  assert.equal(grab('b', 0.35, 0.35), 'live', '누르기만 하면 점만 나온다');
  b.apply(1, { t: 'end', id: 'b' });
  assert.equal(b.strokes, start);

  grab('c', 0.35, 0.35); grab('c', 0.4, 0.4); grab('c', 0.45, 0.35);
  near(b.strokes[0], [0.4, 0.3, 0.5, 0.5, 0.4, 0.5]);
  assert.equal(b.strokes[1], start[1], '큰 네모는 그대로');
  b.apply(1, { t: 'end', id: 'c' });
  b.apply(1, { t: 'undo' });
  assert.equal(b.strokes, start, '끄는 동안의 움직임은 한 번에 되돌린다');

  grab('d', 0.2, 0.5); grab('d', 1, 1);
  near(b.strokes[1], [0.6, 0.6, 0.5, 1, 1, 0.5]);
  b.apply(1, { t: 'cancel', id: 'd' });
  assert.deepEqual(b.strokes, start, '취소하면 제자리로');
  const steps = b.history.length;
  grab('e', 0.2, 0.5); grab('e', 0.3, 0.5); b.apply(2, { t: 'undo' });
  assert.equal(grab('e', 0.5, 0.5), null, '옮기는 사이 되돌려졌으면 놓는다');
  assert.equal(b.history.length, steps);
});

test('크기 바꾸기: 고른 도형의 모서리 점만 잡히고 맞은편은 그대로다', () => {
  const b = new Board();
  const shape = (id, tool, x0, y0, x1, y1) => {
    b.apply(1, { t: 'start', id, tool, color: '#000000', w: 0.003, p: [x0, y0, 0.5] });
    b.apply(1, { t: 'move', id, p: [x1, y1, 0.5] });
    b.apply(1, { t: 'end', id });
  };
  const grab = (id, ...p) => b.apply(1, sanitize({ t: 'grab', id, p }));
  const drop = (id) => b.apply(1, { t: 'end', id });
  const near = (s, want) => want.forEach((v, i) => assert.ok(Math.abs(s.p[i] - v) < 1e-4, `${s.p} ${want}`));
  shape('r', 'rect', 0.2, 0.2, 0.6, 0.6);
  const start = b.strokes;

  grab('a', 0.6, 0.6); grab('a', 0.7, 0.7); drop('a');
  near(b.strokes[0], [0.3, 0.3, 0.5, 0.7, 0.7, 0.5]); // 고르기 전에는 모서리를 끌어도 옮겨진다
  b.apply(1, { t: 'undo' });
  assert.equal(b.selection, null, '되돌려진 것에는 점이 남지 않는다');

  grab('b', 0.4, 0.4); drop('b');
  assert.equal(b.selection, start[0]);
  grab('c', 0.605, 0.205); grab('c', 0.705, 0.105); drop('c');
  near(b.strokes[0], [0.2, 0.1, 0.5, 0.7, 0.6, 0.5]); // 오른쪽 위를 끌면 왼쪽 아래가 그대로
  assert.equal(b.selection, b.strokes[0], '이어서 또 바꿀 수 있다');
  grab('d', 0.7, 0.1); grab('d', 1, 0); b.apply(1, { t: 'cancel', id: 'd' });
  near(b.strokes[0], [0.2, 0.1, 0.5, 0.7, 0.6, 0.5]);
  b.apply(1, { t: 'undo' });
  assert.equal(b.strokes, start, '한 번에 되돌린다');

  grab('e', 0.4, 0.4); drop('e');
  assert.equal(grab('f', 0.9, 0.9), 'live'); drop('f');
  assert.equal(b.selection, null, '빈 곳을 누르면 점이 사라진다');
  grab('g', 0.4, 0.4); drop('g');
  assert.equal(b.apply(1, sanitize({ t: 'unselect' })), 'live');
  assert.equal(b.selection, null);

  // 아주 작은 도형도 가운데를 잡으면 옮겨진다
  shape('s', 'ellipse', 0.8, 0.8, 0.81, 0.81);
  grab('h', 0.805, 0.805); drop('h');
  grab('i', 0.805, 0.805); grab('i', 0.855, 0.805); drop('i');
  near(b.strokes[1], [0.85, 0.8, 0.5, 0.86, 0.81, 0.5]);

  // 선은 끝을 끌고, 거의 가로면 딱 맞는다
  shape('l', 'line', 0.1, 0.8, 0.3, 0.9);
  grab('j', 0.2, 0.85); drop('j');
  grab('k', 0.3, 0.9); grab('k', 0.5, 0.805); drop('k');
  near(b.strokes[2], [0.1, 0.8, 0.5, 0.5, 0.8, 0.5]);
});
