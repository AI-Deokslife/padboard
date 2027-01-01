// 맨 앞 창에 이전/다음 쪽 키를 보낸다. 패드에서 보낼 수 있는 키는 이 둘뿐이다.
const KEYS = { 1: [0x22, 0x51], [-1]: [0x21, 0x49] }; // PageDown, PageUp: [가상 키, 스캔 코드]
const EXTENDED = 1;
const KEY_UP = 2;
let press = null;

function turnPage(dir) {
  // 처음 쓸 때 불러와, 실패해도 화면 복제와 판서는 그대로 쓸 수 있게 한다
  press ??= require('koffi').load('user32.dll')
    .func('void __stdcall keybd_event(uint8_t vk, uint8_t scan, uint32_t flags, uintptr_t extra)');
  const [vk, scan] = KEYS[dir];
  press(vk, scan, EXTENDED, 0);
  press(vk, scan, EXTENDED | KEY_UP, 0);
}

module.exports = { turnPage };
