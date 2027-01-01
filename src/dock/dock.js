// 터치 모니터나 마우스로 PC 화면에 바로 쓰는 도구 막대. '마우스'를 고르면 평소처럼 PC를 쓴다.
const $ = (id) => document.getElementById(id);
const bar = $('bar');
const state = {
  open: false,
  tool: 'mouse',
  color: { pen: Ink.COLORS[0][1], marker: Ink.COLORS[3][1], laser: Ink.COLORS[0][1], ghost: Ink.COLORS[0][1] },
  width: { pen: 2, marker: 2 },
  fade: 3,
  vertical: false,
  surface: 'screen',
  lens: false,
};
let room = { w: 1200, h: 800 }; // 막대가 들어갈 수 있는 크기

// 색, 굵기, 방향은 다음에 켤 때도 그대로 둔다. 놓은 자리는 main.js가 기억한다.
try {
  const saved = JSON.parse(localStorage.getItem('dock') ?? '{}');
  Object.assign(state, { fade: saved.fade ?? state.fade, vertical: saved.vertical === true, color: { ...state.color, ...saved.color }, width: { ...state.width, ...saved.width } });
} catch { /* 저장된 설정이 깨졌으면 기본값 */ }
const store = () => localStorage.setItem('dock', JSON.stringify({ fade: state.fade, vertical: state.vertical, color: state.color, width: state.width }));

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
const colorButtons = Ink.COLORS.map(([name, c]) => button($('colors'), name, { background: c }, () => {
  if (['mouse', 'eraser', 'rubber', 'move'].includes(state.tool)) state.tool = 'pen';
  state.color[Ink.colorKey(state.tool)] = c;
  apply();
}));
const widthButtons = Ink.WIDTH_NAMES.map(([name, px], i) => button($('widths'), name, { height: `${px}px` }, () => {
  if (['mouse', 'eraser', 'rubber', 'laser', 'move'].includes(state.tool)) state.tool = 'pen';
  state.width[Ink.widthKey(state.tool)] = i;
  apply();
}));

function refresh() {
  bar.classList.toggle('open', state.open);
  bar.classList.toggle('vertical', state.vertical);
  $('fade').textContent = `사라짐 ${state.fade}초`;
  document.querySelector('[data-tool=ghost]').title = `다 쓰고 ${state.fade}초 뒤에 사라져요. 한 번 더 누르면 시간이 바뀌어요.`;
  $('turn').lastElementChild.textContent = state.vertical ? '가로로' : '세로로';
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === state.tool);
  for (const b of document.querySelectorAll('[data-surface]')) b.setAttribute('aria-pressed', b.dataset.surface === state.surface);
  $('lens').setAttribute('aria-pressed', state.lens);
  colorButtons.forEach((b, i) => b.setAttribute('aria-pressed', Ink.COLORS[i][1] === state.color[Ink.colorKey(state.tool)]));
  widthButtons.forEach((b, i) => b.setAttribute('aria-pressed', i === state.width[Ink.widthKey(state.tool)]));
  // 세로는 두 칸에서 시작해 화면 높이에 들어갈 때까지 칸을 늘린다
  for (let cols = 2; cols <= 6; cols++) {
    bar.style.setProperty('--cols', cols);
    if (!state.vertical || bar.offsetHeight <= room.h) break;
  }
  store();
  padboard.size(Math.ceil(bar.offsetWidth), Math.ceil(bar.offsetHeight));
}

function apply() {
  const kind = Ink.widthKey(state.tool);
  padboard.tool({ tool: state.tool, color: state.color[Ink.colorKey(state.tool)], w: Ink.WIDTHS[kind][state.width[kind]], fade: state.fade });
  refresh();
}

for (const b of document.querySelectorAll('[data-tool]')) {
  b.onclick = () => {
    // 사라지는 펜을 쓰다가 한 번 더 누르면 시간을 바꾼다
    if (b.dataset.tool === 'ghost' && state.tool === 'ghost') state.fade = Ink.FADES[(Ink.FADES.indexOf(state.fade) + 1) % Ink.FADES.length];
    state.tool = b.dataset.tool;
    apply();
  };
}
for (const b of document.querySelectorAll('[data-surface]')) b.onclick = () => padboard.command('surface', b.dataset.surface);
for (const b of document.querySelectorAll('[data-command]')) b.onclick = () => padboard.command(b.dataset.command, Number(b.dataset.value));
// 손잡이로 옮기기. 창이 따라 움직이므로 창 안이 아니라 화면 기준으로 잰다.
const grip = document.querySelector('.grip');
let hold = null;
grip.onpointerdown = (e) => {
  if (hold || (e.pointerType === 'mouse' && e.button !== 0)) return;
  hold = { id: e.pointerId, x: e.screenX, y: e.screenY };
  grip.setPointerCapture(e.pointerId);
};
const drag = (dropped) => (e) => {
  if (hold?.id !== e.pointerId) return;
  padboard.drag(e.screenX - hold.x, e.screenY - hold.y, dropped);
  if (dropped) hold = null;
};
grip.onpointermove = drag(false);
grip.onpointerup = drag(true);
grip.onpointercancel = drag(true);

$('open').onclick = () => { state.open = true; state.tool = 'pen'; apply(); };
$('turn').onclick = () => { state.vertical = !state.vertical; padboard.turn(state.vertical); refresh(); };
// 잘못 눌러 수업이 끊기지 않게 두 번 눌러야 끝난다
let sureTimer = 0;
function sure(on) {
  clearTimeout(sureTimer);
  $('quit').classList.toggle('sure', on);
  $('quit').lastElementChild.textContent = on ? '한 번 더' : '종료';
  if (on) sureTimer = setTimeout(sure, 3000, false);
}
$('quit').onclick = () => { if ($('quit').classList.contains('sure')) padboard.command('quit'); else sure(true); };
$('close').onclick = () => { state.open = false; state.tool = 'mouse'; apply(); };

padboard.onState((s) => {
  room = s.room;
  bar.style.setProperty('--max', `${room.w}px`);
  if (s.tool) state.tool = s.tool;
  const moved = s.surface !== state.surface;
  state.surface = s.surface;
  state.lens = s.lens;
  const recolored = moved && Ink.contrast(state.color, s.surface);
  if (s.write) {
    state.open = true;
    if (state.tool === 'mouse') state.tool = 'pen';
  }
  if (recolored || s.write) apply();
  else refresh();
});
let savedTimer = 0;
padboard.onSaved((ok) => {
  $('save').textContent = ok ? '저장됨' : '다시';
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { $('save').textContent = '저장'; }, 2000);
});
padboard.ready();
