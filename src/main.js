const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, nativeTheme, powerSaveBlocker, screen, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const QRCode = require('qrcode');
const { PadServer } = require('./server');
const { listAddresses } = require('./network');
const { turnPage, mouse, wheel } = require('./keys');
const { sanitize } = require('./protocol');
const Lens = require('./shared/lens');

const PORT = 8765;
const DEV = !app.isPackaged;
// 설치된 PadBoard가 켜져 있어도 개발 중인 것을 따로 켤 수 있게 한다
if (DEV) app.setPath('userData', path.join(app.getPath('appData'), 'PadBoard-dev'));

// 패드가 바로 찾을 수 있게 WebRTC에 이 PC의 실제 내부 주소를 쓴다 (.local 이름은 일부 기기에서 안 풀린다)
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
// 숨은 창은 윈도우에서 최저 우선순위로 돌아, PC가 바쁘면 준비하는 데만 십수 초가 넘게 걸린다
app.commandLine.appendSwitch('disable-renderer-backgrounding');

let control = null;
let overlay = null;
let server = null;
let chosenAddress = null;
let failure = null;
let update = null;
let allowMouse = false;    // PC에서 허용했을 때만 패드의 클릭을 받는다. 저장하지 않아 켤 때마다 꺼져 있다.
let surface = 'screen';    // 'screen' | 'white' | 'chalk'
const held = new Map();    // 마우스 버튼을 누르고 있는 패드와 마지막 위치
let emptyTimer = null;
let dock = null;           // PC 화면에 띄우는 판서 도구
let writeOnReady = false;  // 판서 도구가 뜨자마자 펜으로 시작한다
let lens = null;           // PC 화면 일부를 키워 보여 주는 창
let lensAt = { ...Lens.DEFAULT };
let dragFrom = null;       // 판서 도구를 끌기 시작한 자리
let pcTool = 'mouse';      // 'mouse'면 투명 창이 입력을 통과시킨다
let awake = null;          // 패드가 연결된 동안 PC 화면이 꺼지지 않게 하는 표시
let quitting = false;
let asking = false;
let settings = { dock: false, dockAt: null }; // dockAt: 판서 도구를 놓은 자리

const toControl = (channel, ...args) => {
  if (control && !control.isDestroyed()) control.webContents.send(channel, ...args);
};
const toOverlay = (...args) => {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('ink', ...args);
};

async function publishState() {
  const addresses = await listAddresses();
  const current = addresses.find((a) => a.address === chosenAddress) ?? addresses[0] ?? null;
  // 키는 # 뒤에 두어 페이지를 요청할 때 네트워크로 나가지 않게 한다
  const url = current && server?.port ? `http://${current.address}:${server.port}/#${server.token}` : null;
  toControl('state', {
    addresses,
    address: current?.address ?? null,
    display: url ? `${current.address}:${server.port}` : null,
    qr: url ? await QRCode.toDataURL(url, { margin: 1, width: 560, errorCorrectionLevel: 'M' }) : null,
    clients: server?.clients.size ?? 0,
    failure,
    version: app.getVersion(),
    update,
    allowMouse,
    dock: Boolean(dock),
  });
}

const padConfig = () => ({ t: 'config', mouse: allowMouse, writing: pcTool !== 'mouse', surface });

// PC 판서 도구 -------------------------------------------------------------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
async function loadSettings() {
  try {
    const saved = JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
    const ok = (a) => [0, 0.5, 1].includes(a?.at) && Number.isInteger(a.off);
    settings = { dock: saved.dock === true, dockAt: ok(saved.dockAt?.x) && ok(saved.dockAt?.y) ? saved.dockAt : null };
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('설정을 읽지 못해 기본값을 씀', err);
  }
}

// 저장이 겹치면 파일이 깨지므로 한 번에 하나씩 쓴다
let saving = Promise.resolve();
function saveSettings() {
  const text = JSON.stringify(settings);
  saving = saving.then(() => fs.writeFile(settingsFile(), text)).catch((err) => console.error('설정을 저장하지 못함', err));
  return saving;
}

function toDock(channel, arg) {
  if (dock && !dock.isDestroyed()) dock.webContents.send(channel, arg);
}
function dockState(extra = {}) {
  const { width, height } = screen.getPrimaryDisplay().workArea;
  toDock('dock-state', { surface, lens: Boolean(lens), room: { w: width - 16, h: height - 16 }, ...extra });
}

function setPcTool(next) {
  const was = pcTool;
  pcTool = next.tool;
  if (overlay && !overlay.isDestroyed()) {
    overlay.webContents.send('tool', next);
    overlay.setIgnoreMouseEvents(pcTool === 'mouse');
  }
  dock?.moveTop();
  watchEscape();
  if ((was === 'mouse') !== (pcTool === 'mouse')) {
    if (pcTool !== 'mouse') for (const id of [...held.keys()]) releaseMouse(id);
    server.broadcast(padConfig());
  }
}

// 판서 창이 화면을 덮거나 입력을 받는 동안에는 Esc로 언제든 빠져나올 수 있게 한다
function watchEscape() {
  const needed = surface !== 'screen' || pcTool !== 'mouse' || lens;
  if (!needed) globalShortcut.unregister('Escape');
  else if (!globalShortcut.isRegistered('Escape')) {
    globalShortcut.register('Escape', backToPc);
  }
}

// 판을 걷고 판서를 멈춰, 평소처럼 PC를 쓸 수 있게 한다
function backToPc() {
  setSurface('screen');
  showLens(false);
  setPcTool({ tool: 'mouse' });
  dockState({ tool: 'mouse' });
}

// 줌 렌즈 -----------------------------------------------------------------
// 켰을 때만 뜬다. 렌즈 창은 화면 캡처에서 빠지므로 패드에는 보이지 않는다. 패드는 자리를 받아 스스로 그린다.

function lensRect() {
  const { width, height } = screen.getPrimaryDisplay().bounds;
  return Lens.rect(lensAt, width / height);
}
const padLens = () => ({ t: 'lens', rect: lens ? lensRect() : null });

function showLens(on) {
  if (on === Boolean(lens)) return;
  if (on) {
    lens = new BrowserWindow({
      width: 480, height: 320,
      type: 'toolbar', transparent: true, frame: false, resizable: false, maximizable: false, focusable: false, skipTaskbar: true, show: false, hasShadow: false,
      webPreferences: { preload: path.join(__dirname, 'lens/preload.js'), backgroundThrottling: false },
    });
    lens.setContentProtection(true); // 자기 자신이 다시 비치지 않게 한다
    lens.setAlwaysOnTop(true, 'screen-saver');
    securePage(lens);
    revive(lens, '줌 렌즈');
    lens.loadFile(path.join(__dirname, 'lens/index.html')).catch((err) => console.error('줌 렌즈를 열지 못함', err));
  } else {
    lens.destroy();
    lens = null;
  }
  placeLens();
  dockState();
  watchEscape();
}

function placeLens() {
  if (lens) {
    const { x, y, width, height } = screen.getPrimaryDisplay().bounds;
    const r = lensRect();
    lens.setBounds({ x: x + Math.round(r.x * width), y: y + Math.round(r.y * height), width: Math.round(r.w * width), height: Math.round(r.h * height) });
    lens.webContents.send('lens-state', { rect: r, screen: { w: width, h: height } });
  }
  server.broadcast(padLens());
}

// m은 sanitize를 거친 것만 받는다
function lensCommand(m) {
  if (m.a === 'on' || m.a === 'off') { showLens(m.a === 'on'); return; }
  if (!lens) return;
  const { width, height } = screen.getPrimaryDisplay().bounds;
  lensAt = Lens.change(lensAt, m, width / height);
  placeLens();
}

const captureLens = () => lens?.webContents.executeJavaScript('startCapture()', true)
  .catch((err) => console.error('줌 렌즈 캡처 시작 실패', err));

function wireLens() {
  const on = (channel, fn) => ipcMain.on(channel, (e, ...args) => {
    if (lens && !lens.isDestroyed() && e.sender === lens.webContents) fn(...args);
  });
  on('lens-ready', () => { placeLens(); captureLens(); });
  on('lens-recapture', captureLens);
  on('lens-shown', () => { if (!lens.isVisible()) { lens.showInactive(); dock?.moveTop(); } });
  on('lens-command', (m) => { const ok = sanitize({ ...m, t: 'lens' }); if (ok) lensCommand(ok); });
}

// 수업 중에 창을 잘못 닫아 끊기는 일이 없도록, 쓰고 있을 때만 한 번 묻는다
async function askQuit() {
  if (asking) return;
  if (!server?.clients.size && !dock) { app.quit(); return; }
  asking = true;
  backToPc(); // 묻는 창이 판에 가리지 않게 한다
  const { response } = await dialog.showMessageBox(control, {
    type: 'question', title: 'PadBoard', message: 'PadBoard를 종료할까요?',
    detail: '연결된 패드가 끊기고, 저장하지 않은 판서는 사라져요.',
    buttons: ['종료', '계속 쓰기'], defaultId: 1, cancelId: 1, noLink: true,
  });
  asking = false;
  if (response === 0) app.quit();
}

// 패드로만 쓰면 윈도우는 PC를 쉬는 것으로 보고 화면을 끄거나 잠근다
function stayAwake(on) {
  if (on === (awake !== null)) return;
  if (on) awake = powerSaveBlocker.start('prevent-display-sleep');
  else { powerSaveBlocker.stop(awake); awake = null; }
}

// 창 안쪽 프로그램이 멈추면 다시 띄운다
function revive(win, name, before = () => {}) {
  win.webContents.on('render-process-gone', (_e, { reason }) => {
    console.error(`${name} 창이 멈춤`, reason);
    if (quitting || reason === 'clean-exit') return;
    before();
    setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 300);
  });
}

function showDock(on) {
  dragFrom = null;
  writeOnReady = false;
  if (!on) {
    dock?.destroy();
    dock = null;
    setPcTool({ tool: 'mouse' });
    if (!server.clients.size) setSurface('screen');
    return;
  }
  if (dock) return;
  const area = screen.getPrimaryDisplay().workArea;
  dock = new BrowserWindow({
    width: 120, height: 70, x: area.x + Math.round(area.width / 2) - 60, y: area.y + area.height - 78,
    type: 'toolbar', transparent: true, frame: false, resizable: false, maximizable: false, focusable: false, skipTaskbar: true, show: false, hasShadow: false,
    webPreferences: { preload: path.join(__dirname, 'dock/preload.js') },
  });
  dock.setAlwaysOnTop(true, 'screen-saver');
  securePage(dock);
  revive(dock, '판서 도구', () => setPcTool({ tool: 'mouse' }));
  dock.loadFile(path.join(__dirname, 'dock/index.html')).catch((err) => console.error('판서 도구를 열지 못함', err));
}

// 놓은 자리를 가까운 쪽 끝이나 가운데에서 떨어진 거리로 기억한다.
// 그래야 펼치고 접거나 해상도가 바뀌어도 둔 자리에 붙어 있다. at: 0 왼쪽(위), 0.5 가운데, 1 오른쪽(아래)
const DOCK_BOTTOM = { x: { at: 0.5, off: 0 }, y: { at: 1, off: -8 } };
const DOCK_SIDE = { x: { at: 1, off: -8 }, y: { at: 0.5, off: 0 } };

function anchor(pos, size, start, room) {
  const middle = (pos + size / 2 - start) / room;
  const at = middle < 1 / 3 ? 0 : middle > 2 / 3 ? 1 : 0.5;
  return { at, off: Math.round(pos + size * at - start - room * at) };
}
const unanchor = ({ at, off }, size, start, room) =>
  Math.max(start, Math.min(start + room - size, Math.round(start + room * at + off - size * at)));

function fitDock(w, h) {
  if (!dock) return;
  const area = screen.getPrimaryDisplay().workArea;
  const { x, y } = settings.dockAt ?? DOCK_BOTTOM;
  dock.setBounds({ x: unanchor(x, w, area.x, area.width), y: unanchor(y, h, area.y, area.height), width: w, height: h });
  if (!dock.isVisible()) dock.showInactive();
}

// 손잡이를 끈 만큼 옮긴다. 놓으면 그 자리를 기억한다.
function dragDock(dx, dy, dropped) {
  dragFrom ??= dock.getBounds();
  const area = screen.getPrimaryDisplay().workArea;
  const { width, height } = dragFrom;
  const at = { x: anchor(dragFrom.x + dx, width, area.x, area.width), y: anchor(dragFrom.y + dy, height, area.y, area.height) };
  dock.setBounds({ x: unanchor(at.x, width, area.x, area.width), y: unanchor(at.y, height, area.y, area.height), width, height });
  if (!dropped) return;
  dragFrom = null;
  const b = dock.getBounds();
  settings.dockAt = { x: anchor(b.x, width, area.x, area.width), y: anchor(b.y, height, area.y, area.height) };
  saveSettings();
}

function setDock(on) {
  settings.dock = on;
  showDock(on);
  publishState();
  saveSettings();
}

// PC 창에서 고른 판에 바로 쓰기 시작한다
function startWriting(kind) {
  setSurface(kind);
  if (dock) dockState({ write: true });
  else setDock(true);
  writeOnReady = !dock.isVisible();
  control.minimize(); // 쓸 화면을 가리지 않게 한다
}

async function dockCommand(name, value) {
  if (name === 'undo' || name === 'redo' || name === 'clear') toOverlay(0, { t: name });
  else if (name === 'page' && (value === 1 || value === -1)) page(0, value);
  else if (name === 'lens') showLens(!lens);
  else if (name === 'quit') app.quit(); // 도구 막대에서 이미 두 번 눌러 확인했다
  else if (name === 'surface' && ['screen', 'white', 'chalk'].includes(value)) setSurface(value);
  else if (name === 'save') {
    try { await saveScreen(); toDock('dock-saved', true); } catch (err) { console.error('화면 저장 실패', err); toDock('dock-saved', false); }
  }
}

function releaseMouse(id) {
  const at = held.get(id);
  if (!at || !held.delete(id)) return;
  try { mouse('up', at.x, at.y); } catch (err) { console.error('마우스 버튼을 놓지 못함', err); }
}

function setAllowMouse(on) {
  allowMouse = on;
  if (!on) for (const id of [...held.keys()]) releaseMouse(id);
  server.broadcast(padConfig());
  publishState();
}

function setSurface(kind) {
  if (kind === surface) return;
  surface = kind;
  for (const id of [...held.keys()]) releaseMouse(id);
  toOverlay(0, { t: 'surface', kind });
  dockState();
  dock?.moveTop();
  watchEscape();
  server.broadcast(padConfig());
  publishState();
}

function clickFromPad(id, m) {
  // 판에 가려 안 보이는 것을 누르지 않게 한다
  if (!allowMouse || surface !== 'screen' || pcTool !== 'mouse') return;
  if ((m.a === 'move' || m.a === 'up') && !held.has(id)) return;
  if (m.a === 'wheel' && held.size) return; // 다른 패드가 끌고 있는 것을 흐트러뜨리지 않는다
  try {
    if (m.a === 'wheel') { wheel(m.x, m.y, m.dx, m.dy); return; }
    mouse(m.a, m.x, m.y);
    if (m.a === 'down' || m.a === 'move') held.set(id, m);
    else held.delete(id);
  } catch (err) {
    console.error('PC 클릭 실패', err);
    server.send(id, { t: 'mouse-failed' });
  }
}

function securePage(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function createControl() {
  control = new BrowserWindow({
    width: 760,
    height: Math.min(560, screen.getPrimaryDisplay().workArea.height),
    useContentSize: true,
    minWidth: 380,
    minHeight: 420,
    title: 'PadBoard',
    autoHideMenuBar: true,
    // PC가 바쁘면 내용이 늦게 그려진다. 켜졌다는 것은 바로 알 수 있게 빈 창이라도 먼저 띄운다.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c2026' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'control/preload.js'),
      backgroundThrottling: false, // 창을 내려도 화면 전송은 계속한다
    },
  });
  control.removeMenu();
  securePage(control);
  revive(control, 'PadBoard');
  control.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    askQuit();
  });
  control.on('closed', () => { control = null; app.quit(); });
  return control.loadFile(path.join(__dirname, 'control/index.html'));
}

function createOverlay() {
  overlay = new BrowserWindow({
    ...screen.getPrimaryDisplay().bounds,
    // 도구 창이 아니면, 펜을 골라 화면 전체가 입력을 받을 때 크롬과 엣지가
    // 자기 창이 완전히 가려졌다고 여겨 유튜브 같은 영상을 그리지 않는다.
    type: 'toolbar',
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'overlay/preload.js'),
      backgroundThrottling: false,
    },
  });
  overlay.setIgnoreMouseEvents(true);
  overlay.setAlwaysOnTop(true, 'screen-saver');
  securePage(overlay);
  revive(overlay, '판서', backToPc);
  overlay.once('ready-to-show', () => {
    overlay.showInactive();
    overlay.setBounds(screen.getPrimaryDisplay().bounds);
  });
  return overlay.loadFile(path.join(__dirname, 'overlay/index.html'));
}

async function primarySource(thumbnailSize = { width: 0, height: 0 }) {
  const id = String(screen.getPrimaryDisplay().id);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
  return sources.find((s) => s.display_id === id) ?? sources[0];
}

const startCapture = () => control?.webContents.executeJavaScript('startCapture()', true)
  .catch((err) => console.error('화면 캡처 시작 실패', err));

async function saveScreen() {
  // 저장한 그림에 도구 막대와 모서리 점이 찍히지 않게 한다
  const hide = dock?.isVisible();
  if (hide) dock.hide();
  toOverlay(0, { t: 'unselect' });
  await new Promise((r) => setTimeout(r, 150));
  try { return await writeScreen(); } finally { if (hide) dock?.showInactive(); }
}

async function writeScreen() {
  const { size, scaleFactor } = screen.getPrimaryDisplay();
  const source = await primarySource({
    width: Math.round(size.width * scaleFactor),
    height: Math.round(size.height * scaleFactor),
  });
  if (!source || source.thumbnail.isEmpty()) throw new Error('화면을 가져오지 못함');
  const dir = path.join(app.getPath('pictures'), 'PadBoard');
  await fs.mkdir(dir, { recursive: true });
  const d = new Date();
  const two = (n, len = 2) => String(n).padStart(len, '0');
  const name = `판서 ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` +
    `${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.${two(d.getMilliseconds(), 3)}.png`;
  await fs.writeFile(path.join(dir, name), source.thumbnail.toPNG());
  return name;
}

async function page(id, dir) {
  try {
    setSurface('screen');
    // PadBoard 창이 맨 앞이면 내려서, 그 뒤의 발표 창이 키를 받게 한다
    if (control?.isFocused()) {
      control.minimize();
      await new Promise((r) => setTimeout(r, 200));
    }
    turnPage(dir);
    // 앞 쪽에 쓴 판서가 다음 쪽 위에 남지 않게 한다. 되돌리기로 되살릴 수 있다.
    toOverlay(id, { t: 'clear' });
    server.send(id, { t: 'paged', ok: true });
  } catch (err) {
    console.error('쪽 넘기기 실패', err);
    server.send(id, { t: 'paged', ok: false });
  }
}

function wireServer() {
  server.on('join', (id) => {
    clearTimeout(emptyTimer);
    stayAwake(true);
    server.send(id, padConfig());
    server.send(id, padLens());
    toControl('join', id);
    publishState();
  });
  server.on('leave', (id) => { toControl('leave', id); toOverlay(id, { t: 'leave' }); publishState();
    releaseMouse(id);
    stayAwake(server.clients.size > 0);
    // 잠깐 끊긴 것이 아니면 판을 걷어 PC 화면을 돌려준다
    clearTimeout(emptyTimer);
    emptyTimer = setTimeout(() => { if (!server.clients.size && !dock) { setSurface('screen'); showLens(false); } }, 10000);
  });
  server.on('message', async (id, msg) => {
    if (msg.t === 'answer' || msg.t === 'ice') return toControl('rtc', id, msg);
    if (msg.t === 'mouse') return clickFromPad(id, msg);
    if (msg.t === 'surface') return setSurface(msg.kind);
    if (msg.t === 'lens') return lensCommand(msg);
    if (msg.t === 'page') return page(id, msg.dir);
    if (msg.t !== 'save') return toOverlay(id, msg);
    try {
      server.send(id, { t: 'saved', name: await saveScreen() });
    } catch (err) {
      console.error('화면 저장 실패', err);
      server.send(id, { t: 'saved', name: null });
    }
  });
}

function wireIpc() {
  const on = (channel, fn) => ipcMain.on(channel, (e, ...args) => {
    if (e.sender === control?.webContents) fn(...args);
  });
  on('ready', () => {
    // 창이 멈췄다가 다시 떴으면 연결돼 있던 패드에도 화면을 다시 보낸다
    for (const id of server.clients.keys()) toControl('join', id);
    publishState();
    startCapture();
  });
  on('quit', askQuit);
  on('rtc', (id, msg) => server.send(id, msg));
  on('choose', (address) => { chosenAddress = String(address); publishState(); });
  on('renew', () => { server.renewToken(); publishState(); });
  on('write', (kind) => { if (['screen', 'white', 'chalk'].includes(kind)) startWriting(kind); });
  on('dock', (v) => setDock(v === true));
  on('allow-mouse', (v) => setAllowMouse(v === true));
  on('recapture', () => startCapture());
  on('open-folder', async () => {
    const dir = path.join(app.getPath('pictures'), 'PadBoard');
    await fs.mkdir(dir, { recursive: true });
    shell.openPath(dir);
  });
}

function wireDock() {
  const on = (channel, fn) => ipcMain.on(channel, (e, ...args) => {
    if (dock && !dock.isDestroyed() && e.sender === dock.webContents) fn(...args);
  });
  on('dock-ready', () => { dockState({ write: writeOnReady }); writeOnReady = false; });
  on('dock-size', (w, h) => { if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0) fitDock(w, h); });
  // 방향을 바꾸면 가로는 아래 가운데, 세로는 오른쪽 가운데에 둔다
  on('dock-turn', (vertical) => { settings.dockAt = vertical === true ? DOCK_SIDE : null; saveSettings(); });
  on('dock-drag', (dx, dy, dropped) => { if (Number.isFinite(dx) && Number.isFinite(dy)) dragDock(dx, dy, dropped === true); });
  on('dock-tool', (t) => setPcTool(t));
  on('dock-command', dockCommand);
}

function followDisplay() {
  const update = () => {
    overlay?.setBounds(screen.getPrimaryDisplay().bounds);
    dockState();
    startCapture();
    placeLens();
    captureLens();
  };
  screen.on('display-metrics-changed', (_e, _d, changed) => {
    // 작업 표시줄이 바뀐 것(workArea)만으로는 다시 시작하지 않는다
    if (changed.some((c) => c !== 'workArea')) update();
    else dockState();
  });
  screen.on('display-added', update);
  screen.on('display-removed', update);
}

// 새 버전은 뒤에서 받아 두고, 쓰는 중에 끊기지 않게 프로그램을 닫을 때 설치한다
function followUpdates() {
  const { autoUpdater } = require('electron-updater');
  autoUpdater.on('update-downloaded', (info) => { update = info.version; console.log('업데이트 받음', update); publishState(); });
  autoUpdater.on('error', (err) => console.error('업데이트 확인 실패', err.message));
  const check = () => autoUpdater.checkForUpdates().catch(() => { /* error 이벤트에서 기록한다 */ });
  check();
  setInterval(check, 6 * 60 * 60 * 1000);
}

async function start() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (request.frame !== control?.webContents.mainFrame && request.frame !== lens?.webContents.mainFrame) return callback(null);
      callback({ video: await primarySource() });
    } catch (err) {
      console.error('화면 목록을 가져오지 못함', err);
      callback(null);
    }
  });

  server = new PadServer(DEV && process.env.PADBOARD_TOKEN ? { token: process.env.PADBOARD_TOKEN } : {});
  wireServer();
  wireIpc();
  wireDock();
  wireLens();
  const opened = createControl();
  await loadSettings();
  try {
    await server.listen(PORT);
  } catch (err) {
    console.error('서버를 켜지 못함', err);
    failure = '연결용 포트를 열지 못했어요. PC를 다시 시작한 뒤 열어 주세요.';
  }
  publishState();
  await createOverlay();
  if (settings.dock) showDock(true);
  await opened;
  followDisplay();
  setInterval(publishState, 5000); // 와이파이나 핫스팟이 바뀌면 QR도 따라 바뀐다
  if (app.isPackaged) followUpdates();
  if (DEV && process.env.PADBOARD_E2E) require('../test/e2e.js').run({ control, overlay, server, setAllowMouse, setDock, getDock: () => dock, getLens: () => lens, isAwake: () => awake !== null });
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!control) return;
    if (control.isMinimized()) control.restore();
    control.show();
    control.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    for (const id of [...held.keys()]) releaseMouse(id);
    globalShortcut.unregisterAll();
    server?.close();
  });
  app.whenReady().then(start).catch((err) => { console.error(err); app.exit(1); });
} else {
  app.quit();
}
