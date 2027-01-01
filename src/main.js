const { app, BrowserWindow, desktopCapturer, ipcMain, screen, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const QRCode = require('qrcode');
const { PadServer } = require('./server');
const { listAddresses } = require('./network');
const { turnPage } = require('./keys');

const PORT = 8765;
const DEV = !app.isPackaged;
// 설치된 PadBoard가 켜져 있어도 개발 중인 것을 따로 켤 수 있게 한다
if (DEV) app.setPath('userData', path.join(app.getPath('appData'), 'PadBoard-dev'));

// 패드가 바로 찾을 수 있게 WebRTC에 이 PC의 실제 내부 주소를 쓴다 (.local 이름은 일부 기기에서 안 풀린다)
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

let control = null;
let overlay = null;
let server = null;
let chosenAddress = null;
let failure = null;
let update = null;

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
  });
}

function securePage(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function createControl() {
  control = new BrowserWindow({
    width: 440,
    height: 720,
    minWidth: 380,
    minHeight: 560,
    title: 'PadBoard',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'control/preload.js'),
      backgroundThrottling: false, // 창을 내려도 화면 전송은 계속한다
    },
  });
  control.removeMenu();
  securePage(control);
  control.once('ready-to-show', () => control.show());
  control.on('closed', () => { control = null; app.quit(); });
  return control.loadFile(path.join(__dirname, 'control/index.html'));
}

function createOverlay() {
  overlay = new BrowserWindow({
    ...screen.getPrimaryDisplay().bounds,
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
  server.on('join', (id) => { toControl('join', id); publishState(); });
  server.on('leave', (id) => { toControl('leave', id); toOverlay(id, { t: 'leave' }); publishState(); });
  server.on('message', async (id, msg) => {
    if (msg.t === 'answer' || msg.t === 'ice') return toControl('rtc', id, msg);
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
  on('ready', () => { publishState(); startCapture(); });
  on('rtc', (id, msg) => server.send(id, msg));
  on('choose', (address) => { chosenAddress = String(address); publishState(); });
  on('renew', () => { server.renewToken(); publishState(); });
  on('clear', () => toOverlay(0, { t: 'clear' }));
  on('undo', () => toOverlay(0, { t: 'undo' }));
  on('recapture', () => startCapture());
  on('open-folder', async () => {
    const dir = path.join(app.getPath('pictures'), 'PadBoard');
    await fs.mkdir(dir, { recursive: true });
    shell.openPath(dir);
  });
}

function followDisplay() {
  const update = () => {
    overlay?.setBounds(screen.getPrimaryDisplay().bounds);
    startCapture();
  };
  screen.on('display-metrics-changed', (_e, _d, changed) => {
    // 작업 표시줄이 바뀐 것(workArea)만으로는 다시 시작하지 않는다
    if (changed.some((c) => c !== 'workArea')) update();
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
      if (request.frame !== control?.webContents.mainFrame) return callback(null);
      callback({ video: await primarySource() });
    } catch (err) {
      console.error('화면 목록을 가져오지 못함', err);
      callback(null);
    }
  });

  server = new PadServer(DEV && process.env.PADBOARD_TOKEN ? { token: process.env.PADBOARD_TOKEN } : {});
  wireServer();
  wireIpc();
  try {
    await server.listen(PORT);
  } catch (err) {
    console.error('서버를 켜지 못함', err);
    failure = '연결용 포트를 열지 못했어요. PC를 다시 시작한 뒤 열어 주세요.';
  }
  await createOverlay();
  await createControl();
  followDisplay();
  setInterval(publishState, 5000); // 와이파이나 핫스팟이 바뀌면 QR도 따라 바뀐다
  if (app.isPackaged) followUpdates();
  if (DEV && process.env.PADBOARD_E2E) require('../test/e2e.js').run({ control, overlay, server });
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!control) return;
    if (control.isMinimized()) control.restore();
    control.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => server?.close());
  app.whenReady().then(start).catch((err) => { console.error(err); app.exit(1); });
} else {
  app.quit();
}
