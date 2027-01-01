// PC 화면 일부를 실시간으로 키워 보여 주는 창. 이 창은 화면 캡처에서 빠지므로 자기 자신이 비치지 않는다.
const $ = (id) => document.getElementById(id);
const video = $('video');
let stream = null;
let state = null; // { rect, screen: { w, h } }

// main.js가 부른다. 해상도나 모니터가 바뀌면 다시 불린다.
async function startCapture() {
  let next = null;
  try {
    next = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 30 } }, audio: false });
    const old = stream;
    stream = next;
    video.srcObject = next;
    await video.play();
    old?.getTracks().forEach((t) => t.stop());
    next.getVideoTracks()[0].onended = () => { if (stream === next) setTimeout(padboard.recapture, 1000); };
  } catch (err) {
    console.error('렌즈에 화면을 가져오지 못함', err);
  }
  $('problem').hidden = Boolean(next);
  padboard.shown();
}

padboard.onState((s) => {
  state = s;
  Lens.fill(video, s.rect, s.screen.w, s.screen.h);
  $('zoom').textContent = `${s.rect.z}배`;
  document.querySelector('[data-lens=out]').disabled = s.rect.z === Lens.ZOOMS[0];
  document.querySelector('[data-lens=in]').disabled = s.rect.z === Lens.ZOOMS.at(-1);
});

for (const b of document.querySelectorAll('[data-lens]')) b.onclick = () => padboard.command({ a: b.dataset.lens });

// 끌어서 옮기기. 창이 따라 움직이므로 창 안이 아니라 화면 기준으로 잰다.
const box = $('lens');
let hold = null;
box.onpointerdown = (e) => {
  if (hold || !state || e.target.closest('.lens-bar') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  hold = { id: e.pointerId, x: e.screenX, y: e.screenY, from: state.rect };
  box.setPointerCapture(e.pointerId);
};
box.onpointermove = (e) => {
  if (hold?.id !== e.pointerId) return;
  padboard.command({ a: 'move', x: hold.from.x + (e.screenX - hold.x) / state.screen.w, y: hold.from.y + (e.screenY - hold.y) / state.screen.h });
};
box.onpointerup = box.onpointercancel = (e) => { if (hold?.id === e.pointerId) hold = null; };
padboard.ready();
