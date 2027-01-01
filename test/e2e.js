// npm run e2e: 앱을 켜고 패드 역할의 창을 붙여 화면 전송, 판서, 지우기, 저장을 실제로 확인한다
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { listAddresses } = require('../src/network');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = process.env.PADBOARD_E2E;

async function until(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await wait(30); }
  throw new Error(`시간 초과: ${what}`);
}

exports.run = async ({ control, overlay, server }) => {
  let code = 1;
  let saved = null;
  const logs = [];
  const watch = (name, win) => win.webContents.on('console-message', (e) => logs.push(`${name}: ${e.message}`));
  try {
    watch('control', control); watch('overlay', overlay);
    await wait(1500);
    const address = (await listAddresses())[0].address;
    const pad = new BrowserWindow({ width: 1180, height: 820, show: false, useContentSize: true, webPreferences: { backgroundThrottling: false } });
    watch('pad', pad);
    pad.showInactive();
    const js = (s) => pad.webContents.executeJavaScript(s);
    const t0 = Date.now();
    await pad.loadURL(`http://${address}:${server.port}/#${server.token}`);
    await until(() => js("document.getElementById('cover').hidden && video.videoWidth > 0"), 15000, '화면 표시');
    const r = { connectMs: Date.now() - t0 };
    r.video = await js('[video.videoWidth, video.videoHeight]');
    r.candidates = await js("pc.remoteDescription.sdp.split('\\n').filter(l=>l.includes('candidate')).length");
    r.pair = await js(`pc.getStats().then(s => { let o; s.forEach(x => { if (x.type==='candidate-pair' && x.nominated) o = { rtt: x.currentRoundTripTime, remote: s.get(x.remoteCandidateId).address }; }); return o; })`);

    await js(`
      window.red = (x, y) => { const c = new OffscreenCanvas(3, 3).getContext('2d');
        c.drawImage(video, x * video.videoWidth - 1, y * video.videoHeight - 1, 3, 3, 0, 0, 3, 3);
        const d = c.getImageData(1, 1, 1, 1).data; return d[0] > 70 && d[0] > 1.8 * d[1] && d[0] > 1.8 * d[2]; };
      window.ev = (type, x, y, more = {}) => { const b = { left: view.x, top: view.y, width: view.w, height: view.h };
        stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'pen', pressure: .7, buttons: 1,
          clientX: b.left + x * b.width, clientY: b.top + y * b.height, ...more })); };
      window.frameWait = (fn, ms) => new Promise((ok) => { const t = performance.now(); const go = () => {
        if (fn()) ok(Math.round(performance.now() - t)); else if (performance.now() - t > ms) ok(null); else requestAnimationFrame(go); }; go(); });
      state.color.pen = '#e5342b'; state.width.pen = 2; state.tool = 'pen'; state.finger = true; refresh(); 0`);

    // 획을 그은 뒤 PC를 거쳐 영상으로 돌아오기까지
    r.roundTripMs = [];
    for (let i = 0; i < 5; i++) {
      const y = 0.3 + i * 0.08;
      r.roundTripMs.push(await js(`(async () => { ev('pointerdown', .3, ${y}); ev('pointermove', .33, ${y}); ev('pointermove', .6, ${y}); ev('pointerup', .6, ${y});
        return frameWait(() => red(.33, ${y}), 3000); })()`));
    }
    r.fingerOffAfterPen = await js('state.finger === false');
    r.touchIgnored = await js("ev('pointerdown', .1, .1, { pointerType: 'touch', pointerId: 9 }); active === null");
    fs.writeFileSync(path.join(OUT, 'overlay.png'), (await overlay.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(OUT, 'pad.png'), (await pad.webContents.capturePage()).toPNG());

    await js("state.tool = 'eraser'; ev('pointerdown', .33, .28); ev('pointermove', .33, .48); ev('pointerup', .33, .48); 0");
    r.eraseMs = await js('frameWait(() => !red(.33,.3) && !red(.33,.38) && !red(.33,.46) && red(.33,.54), 3000)');
    await js("document.getElementById('undo').click()");
    r.undoMs = await js('frameWait(() => red(.33,.3) && red(.33,.46), 3000)');

    // 두 손가락 확대: PC 화면은 그대로이고, 확대한 채 쓴 획은 PC의 같은 지점에 그려져야 한다
    await wait(600);
    r.zoom = await js(`(async () => {
      const raw = (type, id, x, y, pointerType = 'touch') => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType, pressure: .7, buttons: 1, clientX: x, clientY: y }));
      const size = [video.videoWidth, video.videoHeight].join();
      const cx = view.x + .33 * view.w, cy = view.y + .7 * view.h;
      raw('pointerdown', 21, cx - 50, cy); raw('pointerdown', 22, cx + 50, cy);
      for (let d = 55; d <= 200; d += 5) { raw('pointermove', 21, cx - d, cy); raw('pointermove', 22, cx + d, cy); }
      const zoom = view.zoom, px = (cx - view.x) / view.w, py = (cy - view.y) / view.h;
      raw('pointerup', 21, cx, cy); raw('pointerup', 22, cx, cy);
      const noInk = active === null && lingering.length === 0;
      const x0 = view.x; raw('pointerdown', 23, 600, 300); raw('pointermove', 23, 580, 300); raw('pointermove', 23, 540, 300); raw('pointerup', 23, 540, 300);
      const panned = Math.round(view.x - x0);
      state.tool = 'pen'; ev('pointerdown', .30, .7); ev('pointermove', .33, .7); ev('pointermove', .36, .7);
      const z = view.zoom; raw('pointerdown', 24, 100, 100); raw('pointerdown', 25, 200, 100); raw('pointermove', 25, 500, 100);
      const palmIgnored = view.zoom === z && touches.size === 0;
      ev('pointerup', .36, .7);
      const inkMs = await frameWait(() => red(.33, .7), 3000);
      const resetShown = !$('reset').hidden; const label = $('reset').textContent;
      window.zoomed = true;
      return { zoom, px, py, noInk, panned, palmIgnored, inkMs, resetShown, label, sameVideo: size === [video.videoWidth, video.videoHeight].join() };
    })()`);
    await wait(900);
    fs.writeFileSync(path.join(OUT, 'zoom.png'), (await pad.webContents.capturePage()).toPNG());
    r.fingerStroke = await js(`(async () => {
      $('reset').click(); const back = view.zoom === 1 && $('reset').hidden;
      await new Promise((ok) => setTimeout(ok, 600)); setFinger(true);
      const raw = (type, id, x, y) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', buttons: 1, clientX: x, clientY: y }));
      raw('pointerdown', 31, 300, 400); const drew = active !== null; raw('pointerdown', 32, 400, 400); const gaveUp = active === null && lingering.length === 0;
      raw('pointerup', 31, 300, 400); raw('pointerup', 32, 400, 400); setFinger(false); return { back, drew, gaveUp };
    })()`);

    // 실제 입력 경로(브라우저가 만든 펜 이벤트)로도 그려지는지
    await wait(600);
    const at = await js('[view.x + .2 * view.w, view.y + .2 * view.h, view.w].map(Math.round)');
    pad.webContents.debugger.attach();
    const mouse = (type, x, buttons) => pad.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y: at[1], button: 'left', buttons, clickCount: 1, force: 0.6, pointerType: 'pen' });
    await js("state.tool = 'pen'; window.kinds = new Set(); stage.addEventListener('pointerdown', (e) => kinds.add(e.pointerType + e.isTrusted)); 0");
    await mouse('mousePressed', at[0], 1);
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', at[0] + Math.round(at[2] * .01 * i), 1);
    await mouse('mouseReleased', at[0] + Math.round(at[2] * .08), 0);
    pad.webContents.debugger.detach();
    r.trustedPen = { kinds: await js('[...kinds].join()'), inkMs: await js('frameWait(() => red(.24, .2), 3000)') };

    // 펜을 뗀 신호가 빠져도 다음 획이 써져야 한다
    r.lostUp = await js(`(async () => {
      ev('pointerdown', .2, .1); ev('pointermove', .25, .1);
      ev('pointerdown', .5, .1, { pointerId: 8 }); ev('pointermove', .55, .1, { pointerId: 8 }); ev('pointerup', .55, .1, { pointerId: 8 });
      const ms = await frameWait(() => red(.52, .1) && red(.22, .1), 2000);
      if (active) finish('end');
      return ms;
    })()`);
    // 손가락 신호가 빠져 남아 있어도 확대가 되어야 한다
    r.lostTouch = await js(`(async () => {
      await new Promise((ok) => setTimeout(ok, 600));
      const raw = (type, id, x, isPrimary) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary, buttons: 1, clientX: x, clientY: 400 }));
      raw('pointerdown', 41, 300, true); raw('pointerdown', 42, 400, false);
      raw('pointerdown', 43, 500, true); raw('pointerdown', 44, 600, false);
      for (let x = 610; x < 800; x += 10) raw('pointermove', 44, x, false);
      const ok = view.zoom > 1.5; raw('pointerup', 43, 500, true); raw('pointerup', 44, 800, false); $('reset').click(); return ok;
    })()`);

    // 포인터: 영상에 나타났다가 손을 떼면 사라지고, 판서로 남지 않는다
    r.laser = await js(`(async () => {
      state.tool = 'laser'; refresh();
      ev('pointerdown', .2, .85); ev('pointermove', .24, .85); ev('pointermove', .3, .85);
      const seen = await frameWait(() => red(.25, .85), 3000);
      ev('pointerup', .3, .85);
      const gone = await frameWait(() => !red(.25, .85) && !red(.3, .85), 4000);
      state.tool = 'pen'; refresh(); return { seen, gone };
    })()`);

    // 쪽 넘기기: 시험용 창이 맨 앞일 때만 보내, 쓰고 있는 다른 창에 키가 가지 않게 한다
    const slides = new BrowserWindow({ width: 300, height: 200, x: 0, y: 0, alwaysOnTop: true });
    await slides.loadURL("data:text/html,<script>window.keys=[];onkeydown=e=>keys.push(e.key)</script>");
    app.focus({ steal: true }); slides.focus(); await wait(300);
    if (!slides.isFocused()) throw new Error('시험용 창이 맨 앞에 오지 않아 쪽 넘기기를 시험하지 못함');
    await js("document.querySelector('#bar [data-page=\"1\"]').click()"); await wait(250);
    if (slides.isFocused()) await js("document.querySelector('#bar [data-page=\"-1\"]').click()");
    await wait(300);
    r.keys = await slides.webContents.executeJavaScript('keys');
    slides.destroy();
    r.pageClearsInk = await js('frameWait(() => !red(.33,.3) && !red(.33,.62), 3000)');
    await js("document.getElementById('undo').click()");
    r.pageUndo = await js('frameWait(() => red(.33,.3), 3000)');

    const reply = js("new Promise((ok) => { ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.t === 'saved') ok(m.name); }); document.getElementById('save').click(); })");
    saved = path.join(app.getPath('pictures'), 'PadBoard', await reply);
    r.savedBytes = fs.statSync(saved).size;

    await js("document.getElementById('clear').click()");
    r.clearMs = await js('frameWait(() => !red(.33,.3) && !red(.33,.62), 3000)');

    // PC 창을 내려도 전송이 계속되는지, 초당 몇 장인지
    fs.writeFileSync(path.join(OUT, 'control.png'), (await control.webContents.capturePage()).toPNG());
    control.minimize();
    await wait(500);
    r.fpsMinimized = await js(`(async () => { const f = () => video.getVideoPlaybackQuality().totalVideoFrames; const a = f(); const t = performance.now();
      ev('pointerdown', .2, .7); state.tool = 'pen'; ev('pointerup', .2, .7); ev('pointerdown', .2, .7);
      while (performance.now() - t < 3000) { const k = (performance.now() - t) / 3000; ev('pointermove', .2 + .6 * k, .7 + .05 * Math.sin(k * 40)); await new Promise(requestAnimationFrame); }
      ev('pointerup', .8, .7); return Math.round((f() - a) / 3); })()`);

    // 둘째 패드가 정지 화면에서 들어와도 영상이 나오는지, 첫째는 유지되는지
    await js("document.getElementById('clear').click()");
    await wait(1000);
    const pad2 = new BrowserWindow({ width: 820, height: 1180, show: false, useContentSize: true, webPreferences: { backgroundThrottling: false, partition: 'pad2' } });
    watch('pad2', pad2);
    pad2.showInactive();
    await pad2.loadURL(`http://${address}:${server.port}/#${server.token}`);
    await until(() => pad2.webContents.executeJavaScript("document.getElementById('cover').hidden && video.videoWidth > 0"), 15000, '둘째 패드');
    fs.writeFileSync(path.join(OUT, 'pad2.png'), (await pad2.webContents.capturePage()).toPNG());
    r.twoPads = server.clients.size;
    r.firstStill = await js("pc.connectionState");

    // 연결이 끊겨도 스스로 돌아오는지, 키를 바꾸면 막히는지
    await js("window.oldWs = ws; 0");
    server.clients.values().next().value.terminate();
    await until(() => js("ws !== oldWs && ws.readyState === 1 && document.getElementById('cover').hidden"), 15000, '재연결');
    r.reconnected = true;
    server.renewToken();
    await until(() => js("document.getElementById('coverTitle').textContent.startsWith('QR')"), 3000, '키 만료');
    r.oldKeyRejected = true;
    console.log(JSON.stringify(r, null, 1));
    const need = [...r.roundTripMs, r.eraseMs, r.undoMs, r.clearMs];
    const z = r.zoom;
    const zoomOk = z.zoom > 3 && Math.abs(z.px - 0.33) < 0.02 && Math.abs(z.py - 0.7) < 0.02 && z.noInk && z.panned === -40 &&
      z.palmIgnored && z.inkMs !== null && z.resetShown && z.sameVideo && Object.values(r.fingerStroke).every(Boolean);
    code = zoomOk && r.trustedPen.kinds === 'pentrue' && r.trustedPen.inkMs !== null && r.lostUp !== null && r.lostTouch && r.laser.seen !== null && r.laser.gone !== null && r.keys.join() === 'PageDown,PageUp' &&
      r.pageClearsInk !== null && r.pageUndo !== null && need.every((v) => v !== null) && r.fingerOffAfterPen && r.touchIgnored && r.fpsMinimized >= 15 && r.twoPads === 2 ? 0 : 1;
  } catch (err) {
    console.error(err);
  } finally {
    if (saved && fs.existsSync(saved)) fs.unlinkSync(saved); // 시험으로 만든 파일만 지운다
    console.log(logs.slice(0, 30).join('\n'));
    console.log(code ? 'E2E 실패' : 'E2E 통과');
    app.exit(code);
  }
};
