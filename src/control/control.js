const $ = (id) => document.getElementById(id);
const peers = new Map();
let stream = null;
let starting = null;

// 화면 전송 -------------------------------------------------------------

async function tune(sender) {
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  params.encodings[0].maxBitrate = 16_000_000;
  params.encodings[0].maxFramerate = 30;
  params.degradationPreference = 'maintain-resolution';
  await sender.setParameters(params);
}

async function connect(id) {
  if (!stream) return; // 캡처가 시작되면 기다리던 패드를 연결한다
  peers.get(id)?.pc.close();
  const pc = new RTCPeerConnection();
  const peer = { pc, waiting: [] };
  peers.set(id, peer);
  pc.onicecandidate = (e) => { if (e.candidate) padboard.sendRtc(id, { t: 'ice', c: e.candidate.toJSON() }); };
  peer.sender = pc.addTrack(stream.getVideoTracks()[0], stream);
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  padboard.sendRtc(id, { t: 'offer', sdp: offer.sdp });
}

async function onRtc(id, msg) {
  const peer = peers.get(id);
  if (!peer) return;
  if (msg.t === 'answer') {
    await peer.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
    await tune(peer.sender);
    for (const c of peer.waiting.splice(0)) await addIce(peer, c);
  } else if (peer.pc.remoteDescription) {
    await addIce(peer, msg.c);
  } else {
    peer.waiting.push(msg.c);
  }
}

const addIce = (peer, c) => peer.pc.addIceCandidate(c).catch((err) => console.warn('연결 후보를 쓰지 못함', err));

const clients = new Set();

// main.js가 부른다. 해상도나 모니터가 바뀌면 다시 불린다.
async function startCapture() {
  if (starting) { await starting; }
  starting = capture();
  try { await starting; } finally { starting = null; }
}

async function capture() {
  let next;
  try {
    next = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: 2560 }, height: { max: 1600 }, frameRate: { max: 30 } },
      audio: false,
    });
  } catch (err) {
    console.error('화면 캡처 실패', err);
    showProblem('PC 화면을 가져오지 못했어요. PadBoard를 닫고 다시 열어 주세요.');
    return;
  }
  const track = next.getVideoTracks()[0];
  track.contentHint = 'detail'; // 글자가 뭉개지지 않는 쪽을 먼저 지킨다
  const old = stream;
  stream = next;
  track.onended = () => { if (stream === next) setTimeout(() => padboard.recapture(), 1000); };
  for (const [id, peer] of peers) {
    peer.sender.replaceTrack(track).catch(() => connect(id));
  }
  for (const id of clients) if (!peers.has(id)) connect(id).catch(console.error);
  old?.getTracks().forEach((t) => t.stop());
  showProblem(null);
}

padboard.onJoin((id) => { clients.add(id); connect(id).catch(console.error); });
padboard.onLeave((id) => { clients.delete(id); peers.get(id)?.pc.close(); peers.delete(id); });
padboard.onRtc((id, msg) => onRtc(id, msg).catch(console.error));

// 화면 표시 -------------------------------------------------------------

let failure = null;
let clientCount = 0;
function showProblem(text) {
  const shown = failure ?? text;
  $('problem').hidden = !shown;
  $('problem').textContent = shown ?? '';
}

padboard.onState((s) => {
  if (s.failure && s.failure !== failure) { failure = s.failure; showProblem(null); }
  clientCount = s.clients;
  $('title').textContent = s.clients ? `패드 ${s.clients}대 연결됨` : '연결된 패드가 없어요';
  $('status').classList.toggle('on', s.clients > 0);
  $('guide').textContent = s.clients
    ? '이 창은 내려 두어도 돼요. 다른 패드도 이 QR로 연결해요.'
    : '같은 와이파이에서 패드 카메라로 찍어 주세요.';
  $('qr').hidden = !s.qr;
  $('noqr').hidden = Boolean(s.qr);
  if (s.qr && $('qr').src !== s.qr) $('qr').src = s.qr;
  if (!s.qr) $('noqr').textContent = s.addresses.length ? 'QR을 준비하고 있어요' : '와이파이나 유선 인터넷에 연결하면 QR이 나와요';
  $('dock').checked = s.dock;
  $('allow').checked = s.allowMouse;
  $('version').textContent = s.update
    ? `버전 ${s.version}. 새 버전 ${s.update}을 받아 뒀어요. PadBoard를 종료하면 설치해요.`
    : `버전 ${s.version}`;
  $('address').textContent = s.display ?? '';

  const key = JSON.stringify(s.addresses);
  const select = $('addresses');
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...s.addresses.map((a) => new Option(`${a.name} (${a.address})`, a.address)));
  }
  select.value = s.address ?? '';
  $('network').hidden = s.addresses.length < 2;
});

$('dock').onchange = (e) => padboard.dock(e.target.checked);
$('allow').onchange = (e) => padboard.allowMouse(e.target.checked);
$('addresses').onchange = (e) => padboard.choose(e.target.value);
for (const b of document.querySelectorAll('[data-write]')) b.onclick = () => padboard.write(b.dataset.write);
$('help').onclick = () => $('help-box').showModal();
// 연결된 패드가 있을 때만 한 번 묻는다
$('renew').onclick = () => {
  if (!clientCount) { padboard.renew(); return; }
  $('renew-box').returnValue = '';
  $('renew-box').showModal();
};
$('renew-box').onclose = () => { if ($('renew-box').returnValue === 'renew') padboard.renew(); };
$('quit').onclick = () => padboard.quit();
$('folder').onclick = () => padboard.openFolder();
padboard.ready();
