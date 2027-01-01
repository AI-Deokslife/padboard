// 패드에서 온 입력을 윈도우에 넣는다. 보낼 수 있는 키는 이전/다음 쪽 둘뿐이고, 마우스는 왼쪽 버튼과 휠뿐이다.
const KEYS = { 1: [0x22, 0x51], [-1]: [0x21, 0x49] }; // PageDown, PageUp: [가상 키, 스캔 코드]
const EXTENDED = 1;
const KEY_UP = 2;
const MOVE = 0x8001; // 주 모니터를 0~65535로 본 절대 좌표
const WHEEL = 0x0800;
const WHEEL_SIDE = 0x1000;
const NOTCH = 120; // 휠 한 칸. 잘게 나누면 못 알아듣는 프로그램이 있다
const BUTTON = { move: 0, down: 2, up: 4 };
let user32 = null;
let press = null;
let pointer = null;

// 처음 쓸 때 불러와, 실패해도 화면 복제와 판서는 그대로 쓸 수 있게 한다
const lib = () => (user32 ??= require('koffi').load('user32.dll'));

function turnPage(dir) {
  press ??= lib().func('void __stdcall keybd_event(uint8_t vk, uint8_t scan, uint32_t flags, uintptr_t extra)');
  const [vk, scan] = KEYS[dir];
  press(vk, scan, EXTENDED, 0);
  press(vk, scan, EXTENDED | KEY_UP, 0);
}

const loadPointer = () => (pointer ??= lib().func('void __stdcall mouse_event(uint32_t flags, int32_t dx, int32_t dy, uint32_t data, uintptr_t extra)'));

function mouse(action, x, y) {
  loadPointer();
  // 옮기기와 누르기를 한 번에 보내, 그 사이 PC 마우스가 움직여 엉뚱한 곳이 눌리지 않게 한다
  const at = (kind) => pointer(MOVE | BUTTON[kind], Math.round(x * 65535), Math.round(y * 65535), 0, 0);
  if (action === 'click') { at('down'); at('up'); } else at(action);
}

// dx, dy: 휠 칸 수. 오른쪽과 위쪽이 양수다. 포인터가 있는 창이 스크롤되므로 그 자리로 옮기고 돌린다.
function wheel(x, y, dx, dy) {
  loadPointer();
  pointer(MOVE, Math.round(x * 65535), Math.round(y * 65535), 0, 0);
  if (dy) pointer(WHEEL, 0, 0, (dy * NOTCH) >>> 0, 0);
  if (dx) pointer(WHEEL_SIDE, 0, 0, (dx * NOTCH) >>> 0, 0);
}

module.exports = { turnPage, mouse, wheel };
