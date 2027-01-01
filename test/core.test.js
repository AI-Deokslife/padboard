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
  const laser = sanitize({ t: 'laser', id: 'a', p: [0.1, 3] });
  assert.deepEqual(laser, { t: 'laser', id: 'a', p: [0.1, 1] });
  const b = new Board();
  assert.equal(b.apply(1, laser), null);
  assert.equal(b.apply(1, { t: 'end', id: 'a' }), null);
  assert.equal(b.strokes.length, 0);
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
