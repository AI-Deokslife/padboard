// npm run e2e: 앱을 켜고 패드 역할의 창을 붙여 화면 전송, 판서, 지우기, 저장을 실제로 확인한다
const { app, BrowserWindow, dialog, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { listAddresses } = require('../src/network');
const { mouse: osMouse } = require('../src/keys');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = process.env.PADBOARD_E2E;
const PART = process.env.PADBOARD_E2E_PART; // '1' 또는 '2'면 앞이나 뒤 절반만, 없으면 모두
const WINDOW = 60000; // PC가 바쁘면 빈 창 하나를 여는 데도 30초 가까이 걸린다

// 눈으로 볼 사진일 뿐이라, 창이 가려져 못 찍어도 시험은 계속한다
async function shot(win, name) {
  try { fs.writeFileSync(path.join(OUT, name), (await win.webContents.capturePage()).toPNG()); } catch (err) { console.warn(`${name}을 찍지 못함`, err.message); }
}

async function until(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await wait(30); }
  throw new Error(`시간 초과: ${what}`);
}

exports.run = async ({ control, overlay, server, setAllowMouse, setDock, getDock, getLens, isAwake }) => {
  let code = 1;
  let saved = null;
  const partial = {};
  const logs = [];
  const watch = (name, win) => win.webContents.on('console-message', (e) => logs.push(`${name}: ${e.message}`));
  try {
    watch('control', control); watch('overlay', overlay);
    setDock(false); // 앞 시험이 도중에 멈췄으면 켜진 채 남아 있을 수 있다
    await wait(1500);
    const address = (await listAddresses())[0].address;
    const pad = new BrowserWindow({ width: 1180, height: 820, show: false, useContentSize: true, webPreferences: { backgroundThrottling: false } });
    watch('pad', pad);
    pad.showInactive();
    const js = (s) => pad.webContents.executeJavaScript(s);
    const t0 = Date.now();
    await pad.loadURL(`http://${address}:${server.port}/#${server.token}`);
    await until(() => js("document.getElementById('cover').hidden && video.videoWidth > 0"), WINDOW, '화면 표시');
    const r = partial;
    r.connectMs = Date.now() - t0;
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
      state.color.pen = '#e5342b'; state.width.pen = 4; state.tool = 'pen'; state.finger = true; refresh(); 0`);

    r.widths = await js(`(() => {
      const steps = document.querySelectorAll('#widths button').length;
      document.querySelector('[data-pop=widths]').click();
      const b = $('widths').getBoundingClientRect();
      return { five: steps === 5, inside: b.left >= 0 && b.right <= innerWidth && b.top >= 0 };
    })()`);
    await wait(200);
    await shot(pad, 'widths.png');
    await js('closePop()');

    if (PART !== '2') {
    // 획을 그은 뒤 PC를 거쳐 영상으로 돌아오기까지
    r.roundTripMs = [];
    for (let i = 0; i < 5; i++) {
      const y = 0.3 + i * 0.08;
      r.roundTripMs.push(await js(`(async () => { ev('pointerdown', .3, ${y}); ev('pointermove', .33, ${y}); ev('pointermove', .6, ${y}); ev('pointerup', .6, ${y});
        return frameWait(() => red(.33, ${y}), 3000); })()`));
    }
    r.fingerOffAfterPen = await js('state.finger === false');
    r.touchIgnored = await js("ev('pointerdown', .1, .1, { pointerType: 'touch', pointerId: 9 }); active === null");
    await shot(overlay, 'overlay.png');
    await shot(pad, 'pad.png');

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
    await shot(pad, 'zoom.png');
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
      state.tool = 'laser'; state.color.laser = '#e5342b'; refresh();
      ev('pointerdown', .2, .85); ev('pointermove', .24, .85); ev('pointermove', .3, .85);
      const seen = await frameWait(() => red(.25, .85), 3000);
      ev('pointerup', .3, .85);
      const gone = await frameWait(() => !red(.25, .85) && !red(.3, .85), 4000);
      state.tool = 'pen'; refresh(); return { seen, gone };
    })()`);

    // 쪽 넘기기: 시험용 창이 맨 앞일 때만 보내, 쓰고 있는 다른 창에 키가 가지 않게 한다
    const slides = new BrowserWindow({ width: 300, height: 200, x: 0, y: 0, alwaysOnTop: true });
    await slides.loadURL("data:text/html,<script>window.keys=[];onkeydown=e=>keys.push(e.key)</script>");
    // 포커스는 앱이 아는 값이 아니라 윈도우가 말하는 실제 맨 앞 창으로 확인한다
    const foreground = require('koffi').load('user32.dll').func('intptr_t __stdcall GetForegroundWindow()');
    const isFront = () => BigInt(foreground()) === slides.getNativeWindowHandle().readBigInt64LE();
    const D0 = screen.getPrimaryDisplay().bounds;
    for (let i = 0; i < 6 && !isFront(); i++) {
      slides.moveTop(); slides.focus(); await wait(300);
      // 윈도우가 포커스를 내주지 않으면 사용자가 하듯 눌러서 앞으로 가져온다
      if (!isFront()) { osMouse('click', 150 / D0.width, 120 / D0.height); await wait(400); }
    }
    r.front = [String(foreground()), String(slides.getNativeWindowHandle().readBigInt64LE())];
    if (!isFront()) throw new Error('시험용 창이 맨 앞에 오지 않아 쪽 넘기기를 시험하지 못함');
    await js("document.querySelector('#bar [data-page=\"1\"]').click()"); await wait(250);
    if (isFront()) await js("document.querySelector('#bar [data-page=\"-1\"]').click()");
    await wait(300);
    r.stillFront = isFront();
    r.keys = await slides.webContents.executeJavaScript('keys');
    slides.destroy();
    r.pageClearsInk = await js('frameWait(() => !red(.33,.3) && !red(.33,.62), 3000)');
    await js("document.getElementById('undo').click()");
    r.pageUndo = await js('frameWait(() => red(.33,.3), 3000)');

    // 도형과 포인터 색
    await js(`window.near = (x, y, hex) => { const c = new OffscreenCanvas(3, 3).getContext('2d'); c.drawImage(video, x * video.videoWidth - 1, y * video.videoHeight - 1, 3, 3, 0, 0, 3, 3);
      const d = c.getImageData(1, 1, 1, 1).data; return [1, 3, 5].every((i, k) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - d[k]) < 45); }; 0`);
    r.shapes = await js(`(async () => {
      document.querySelector('[data-tool=rect]').click();
      ev('pointerdown', .72, .2); ev('pointermove', .9, .5); ev('pointermove', .86, .4); ev('pointerup', .86, .4);
      const rect = await frameWait(() => red(.79, .2) && red(.86, .3) && red(.72, .3) && red(.79, .4) && !red(.79, .3), 3000);
      // 옮기기: 안쪽을 잡아 왼쪽으로 옮기고, 되돌리면 제자리로 온다. 손짓이 취소되면 옮기지 않은 것이 된다
      document.querySelector('[data-tool=move]').click();
      ev('pointerdown', .79, .3); ev('pointermove', .76, .3); ev('pointermove', .74, .3); ev('pointerup', .74, .3);
      const moved = await frameWait(() => red(.81, .3) && red(.67, .3) && !red(.86, .3), 3000);
      $('undo').click(); const putBack = await frameWait(() => red(.86, .3) && !red(.81, .3), 3000);
      // 크기: 한 번 누르면 모서리에 흰 점이 나오고, 점을 끌면 그쪽만 늘어난다. 다른 도구를 고르면 점이 없어진다
      ev('pointerdown', .79, .3); ev('pointerup', .79, .3); const dots = await frameWait(() => near(.72, .2, '#ffffff') && near(.86, .4, '#ffffff'), 3000);
      ev('pointerdown', .86, .4); ev('pointermove', .88, .45); ev('pointermove', .9, .5); ev('pointerup', .9, .5);
      const grown = await frameWait(() => red(.9, .3) && red(.72, .3) && red(.8, .5) && !red(.86, .3), 3000);
      $('undo').click(); const shrunk = await frameWait(() => red(.86, .3) && !red(.9, .3), 3000);
      ev('pointerdown', .79, .3); ev('pointerup', .79, .3); await frameWait(() => near(.72, .2, '#ffffff'), 3000);
      document.querySelector('[data-tool=line]').click(); const dotsGone = await frameWait(() => red(.72, .2), 3000);
      ev('pointerdown', .1, .9); ev('pointermove', .3, .905); const flat = active.stroke.p[4] === .9; ev('pointerup', .3, .905);
      const had = lingering.length; ev('pointerdown', .5, .5); ev('pointerup', .5, .5); const noDot = lingering.length === had;
      state.tool = 'laser'; state.color.laser = '#1f6bff'; refresh();
      ev('pointerdown', .9, .6); ev('pointermove', .92, .6); ev('pointermove', .96, .6);
      const blue = await frameWait(() => near(.93, .6, '#1f6bff'), 3000); ev('pointerup', .96, .6);
      return { rect, moved, putBack, dots, grown, shrunk, dotsGone, flat, noDot, blue };
    })()`);

    // 사라지는 펜, 부분 지우개, 다시 실행 (도구 단추를 눌러서)
    r.fresh = await js(`(async () => {
      const tap = (q) => document.querySelector(q).click();
      const bar = $('bar').getBoundingClientRect();
      state.color.ghost = '#e5342b'; tap('[data-pop=times]'); $('times').firstElementChild.click();
      const label = $('fadeNow').textContent === '사라짐 1초';
      ev('pointerdown', .1, .75); ev('pointermove', .14, .75); ev('pointerup', .2, .75); const t = performance.now();
      const ghostSeen = await frameWait(() => red(.13, .75), 3000);
      await new Promise((ok) => setTimeout(ok, Math.max(0, 850 - (performance.now() - t))));
      const ghostStays = red(.13, .75);
      const ghostGone = await frameWait(() => !red(.13, .75), 3000);
      state.tool = 'pen'; state.color.pen = '#e5342b'; refresh();
      ev('pointerdown', .1, .8); ev('pointermove', .2, .8); ev('pointermove', .3, .8); ev('pointerup', .3, .8);
      const wrote = await frameWait(() => red(.12, .8) && red(.28, .8), 3000);
      tap('[data-pop=erasers]'); tap('#erasers [data-tool=rubber]');
      ev('pointerdown', .2, .77); ev('pointermove', .2, .83); ev('pointerup', .2, .83);
      const middle = await frameWait(() => !red(.2, .8) && red(.12, .8) && red(.28, .8), 3000);
      $('undo').click(); const undone = await frameWait(() => red(.2, .8), 3000);
      $('redo').click(); const redone = await frameWait(() => !red(.2, .8) && red(.12, .8), 3000);
      $('undo').click(); $('undo').click(); await frameWait(() => !red(.12, .8), 3000);
      tap('#erasers [data-tool=eraser]'); state.tool = 'pen'; refresh();
      return { oneRow: bar.height < 70, label, ghostSeen, ghostStays, ghostGone, wrote, middle, undone, redone };
    })()`);

    // 칠판: 덮고, 따로 쓰고, 돌아오면 화면 판서가 그대로
    r.board = await js(`(async () => {
      state.tool = 'pen'; state.color.pen = '#1a1e25'; refresh();
      document.querySelector('[data-surface=chalk]').click();
      const chalk = await frameWait(() => near(.79, .2, '#1f3a30') && near(.05, .97, '#1f3a30'), 3000);
      const swapped = state.color.pen === '#ffffff';
      ev('pointerdown', .4, .5); ev('pointermove', .5, .5); ev('pointerup', .6, .5);
      const wrote = await frameWait(() => near(.45, .5, '#ffffff'), 3000);
      const noMouse = !canMouse();
      document.querySelector('[data-surface=screen]').click();
      const back = await frameWait(() => red(.79, .2), 3000);
      state.color.pen = '#e5342b'; refresh(); return { chalk, swapped, wrote, noMouse, back };
    })()`);
    await shot(pad, 'shapes.png');

    // PC 클릭: 허용 전에는 무시되고, 허용하면 시험용 창이 눌린다
    const box = new BrowserWindow({ width: 400, height: 300, x: 200, y: 150, frame: false, alwaysOnTop: true });
    await box.loadURL("data:text/html,<body style='background:%23ddd'><script>window.log=[];for(const t of ['mousedown','mouseup','click'])addEventListener(t,e=>log.push(t[5]||t));onmousemove=e=>{if(e.buttons)window.dragged=true};window.wheels=[];onwheel=e=>wheels.push([Math.sign(e.deltaX),Math.sign(e.deltaY)])</script>");
    box.setAlwaysOnTop(true, 'floating'); box.moveTop(); await wait(400);
    const D = screen.getPrimaryDisplay().bounds;
    const cx = (200 + 200) / D.width, cy = (150 + 150) / D.height;
    const clicks = () => box.webContents.executeJavaScript('[log.filter((x) => x === "k").length + log.filter((x) => x === "click").length, log.length, !!window.dragged]');
    const tap = `state.tool = 'mouse'; ev('pointerdown', ${cx}, ${cy}); ev('pointerup', ${cx}, ${cy}); 0`;
    await js(tap); await wait(300);
    r.mouse = { denied: (await clicks())[1] === 0 };
    await js("state.tool = 'pen'; document.querySelector('[data-tool=mouse]').click(); 0");
    r.mouse.padRefuses = await js("state.tool === 'pen'");
    setAllowMouse(true); await until(() => js('canMouse()'), 2000, '허용 알림');
    await js("document.querySelector('[data-tool=mouse]').click(); 0");
    await js(tap); await wait(300);
    r.mouse.click = (await box.webContents.executeJavaScript('log.length')) === 3;
    await js(`ev('pointerdown', ${cx}, ${cy}); for (let i = 1; i < 12; i++) ev('pointermove', ${cx} + i * .003, ${cy}); 0`); await wait(200);
    await js("ev('pointerup', 0, 0); 0"); await wait(100);
    // 두 손가락으로 나란히 위로 밀면 아래로 스크롤되고, 벌리면 패드만 확대된다
    await js(`window.two = async (moves) => { const at = (type, id, [x, y]) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: id === 41, buttons: 1,
        clientX: view.x + ${cx} * view.w + x, clientY: view.y + ${cy} * view.h + y }));
      await new Promise((ok) => setTimeout(ok, 600)); penAt = -Infinity;
      moves.forEach(([a, b], i) => { at(i ? 'pointermove' : 'pointerdown', 41, a); at(i ? 'pointermove' : 'pointerdown', 42, b); });
      const z = view.zoom; at('pointerup', 41, moves.at(-1)[0]); at('pointerup', 42, moves.at(-1)[1]); return z; }; 0`);
    const wheels = () => box.webContents.executeJavaScript('wheels.splice(0)');
    const push = (dx, dy) => js(`two(Array.from({ length: 14 }, (_, i) => [[-30 + i * ${dx}, i * ${dy}], [30 + i * ${dx}, i * ${dy}]]))`);
    const clicksBefore = await box.webContents.executeJavaScript('log.length');
    const zoomStill = await push(0, -10) === 1; await wait(500); const up = await wheels();
    await push(0, 10); await wait(500); const down = await wheels();
    await push(-10, 0); await wait(500); const left = await wheels();
    const pinched = await js('two(Array.from({ length: 14 }, (_, i) => [[-30 - i * 10, 0], [30 + i * 10, 0]]))') > 1.5; await wait(400);
    r.scroll = { zoomStill, up: up.length > 0 && up.every((w) => w[1] === 1), down: down.length > 0 && down.every((w) => w[1] === -1), left: left.length > 0 && left.every((w) => w[0] === 1),
      pinched, pinchNoWheel: (await wheels()).length === 0, noClick: await box.webContents.executeJavaScript('log.length') === clicksBefore };
    await js('resetZoom(); 0');
    setAllowMouse(false); await wait(200);
    await js(`send({ t: 'mouse', a: 'wheel', x: ${cx}, y: ${cy}, dx: 0, dy: -2 }); 0`); await wait(300);
    r.scroll.denied = (await wheels()).length === 0;
    setAllowMouse(true); await until(() => js('canMouse()'), 2000, '다시 허용'); await js("document.querySelector('[data-tool=mouse]').click(); 0");
    await js(`ev('pointerdown', ${cx}, ${cy}); for (let i = 1; i < 12; i++) ev('pointermove', ${cx} + i * .003, ${cy}); 0`); await wait(200);
    setAllowMouse(false); await wait(300); // 끄는 도중에 허용을 꺼도 버튼이 눌린 채 남지 않아야 한다
    const log = await box.webContents.executeJavaScript('[log.length, !!window.dragged]');
    r.mouse.dragReleased = log[0] >= 5 && log[1];
    r.mouse.toolReset = await js("state.tool === 'pen'");

    // PC에서 바로 쓰기: 실제 마우스와 두 손가락 터치로 쓰고, 마우스를 고르면 아래 창이 다시 눌린다
    setAllowMouse(true); setDock(true);
    const dock = await until(() => getDock()?.isVisible() && getDock(), WINDOW, '판서 도구');
    watch('dock', dock);
    const dj = (s) => dock.webContents.executeJavaScript(s);
    const before = await box.webContents.executeJavaScript('log.length');
    await dj("state.vertical = false; state.color.pen = '#e5342b'; padboard.turn(false); document.getElementById('open').click(); document.querySelectorAll('#widths button')[4].click(); 0"); await wait(400);
    r.pc = { padBlocked: await js('!canMouse() && remote.mouse') };
    osMouse('down', cx, cy); for (let i = 1; i <= 10; i++) { osMouse('move', cx + i * .006, cy); await wait(15); } osMouse('up', cx + .06, cy);
    r.pc.mouseInk = await js(`frameWait(() => red(${cx + .03}, ${cy}), 3000)`);
    await dj("document.querySelector('[data-tool=move]').click(); 0"); await wait(200);
    osMouse('down', cx + .03, cy); for (let i = 1; i <= 8; i++) { osMouse('move', cx + .03, cy + i * .01); await wait(20); } osMouse('up', cx + .03, cy + .08);
    r.pc.moves = await js(`frameWait(() => red(${cx + .05}, ${cy + .08}) && !red(${cx + .05}, ${cy}), 3000)`); // 마우스 포인터에 가리지 않는 자리를 본다
    await dj("document.querySelector('[data-tool=pen]').click(); 0"); await wait(200);
    r.pc.notPassed = (await box.webContents.executeJavaScript('log.length')) === before;
    overlay.webContents.debugger.attach();
    const touch = (type, pts) => overlay.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x: x * D.width, y: y * D.height, id })) });
    await touch('touchStart', [[.85, .7], [.85, .75]]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[.85 + i * .01, .7], [.85 + i * .01, .75]]);
    await touch('touchEnd', []);
    overlay.webContents.debugger.detach();
    r.pc.twoFingers = await js('frameWait(() => red(.88, .7) && red(.88, .75), 3000)');
    r.pc.dockFits = await dj('innerWidth >= document.getElementById("bar").offsetWidth && innerHeight >= document.getElementById("bar").offsetHeight');
    await shot(dock, 'dock.png');
    // 펜으로 쓰는 동안 닿은 손바닥은 그리지 않는다
    r.palm = await overlay.webContents.executeJavaScript(`(async () => {
      const raw = (type, id, pointerType) => dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType, buttons: 1, clientX: 50 * id, clientY: 60 }));
      raw('pointerdown', 62, 'touch'); raw('pointerdown', 61, 'pen');
      const early = pressed.size === 1 && pressed.has(61);
      raw('pointerdown', 63, 'touch'); const during = pressed.size === 1; raw('pointerup', 61, 'pen');
      raw('pointerdown', 64, 'touch'); const after = pressed.size === 0;
      await new Promise((ok) => setTimeout(ok, 600));
      raw('pointerdown', 65, 'touch'); const later = pressed.size === 1; release(65, 'cancel');
      return { early, during, after, later };
    })()`);
    // 종료: 도구 막대는 두 번, 창은 쓰는 중이면 묻는다
    const ask = dialog.showMessageBox;
    let asked = 0;
    dialog.showMessageBox = async () => { asked++; return { response: 1 }; };
    control.close(); await wait(200);
    r.quit = { asked: asked === 1, kept: !control.isDestroyed() };
    dialog.showMessageBox = ask;
    let quits = 0;
    const quit = app.quit;
    app.quit = () => { quits++; };
    await dj("document.getElementById('open').click(); document.getElementById('quit').click(); 0"); await wait(200);
    r.quit.onceIsNotEnough = quits === 0 && await dj("document.getElementById('quit').textContent.includes('한 번 더')");
    await dj("document.getElementById('quit').click(); 0"); await wait(200);
    r.quit.twice = quits === 1;
    app.quit = quit;
    // 도구 창(WS_EX_TOOLWINDOW)이어야 뒤에 있는 브라우저 영상이 멈추지 않는다
    const exStyle = require('koffi').load('user32.dll').func('int32_t __stdcall GetWindowLongW(intptr_t h, int i)');
    const isTool = (w) => Boolean(exStyle(Number(w.getNativeWindowHandle().readBigInt64LE()), -20) & 0x80);
    const ours = BrowserWindow.getAllWindows().filter((w) => /src\/(overlay|dock)\//.test(w.webContents.getURL()));
    r.videoKeepsPlaying = ours.length > 0 && ours.every(isTool);
    r.toolWindows = ours.length;
    if (!r.videoKeepsPlaying) throw new Error('판서 창이 도구 창이 아니라서 뒤의 영상이 멈춤');
    r.quit.noScroll = await control.webContents.executeJavaScript('document.documentElement.scrollHeight <= innerHeight');

    await shot(control, 'control-on.png');
    // 세로로 돌리면 오른쪽에 붙고, 끌어서 옮긴 자리는 접었다 펴도 그대로다
    const A = screen.getPrimaryDisplay().workArea;
    await dj("document.getElementById('turn').click(); 0"); await wait(500);
    const side = dock.getBounds();
    const filled = await dj("(() => { const t = [...document.querySelectorAll('#tools button')]; return t.filter((b) => b.offsetTop === t[0].offsetTop).length === Number(bar.style.getPropertyValue('--cols')); })()");
    r.turn = { filled, right: side.x + side.width === A.x + A.width - 8, tall: side.height > side.width, inside: side.y >= A.y && side.y + side.height <= A.y + A.height };
    await shot(dock, 'dock-side.png');
    const gx = (side.x + side.width / 2) / D.width, gy = (side.y + 18) / D.height;
    osMouse('down', gx, gy); for (let i = 1; i <= 10; i++) { osMouse('move', gx - i * .07, gy); await wait(20); } osMouse('up', gx - .7, gy); await wait(400);
    const moved = dock.getBounds();
    r.turn.dragged = moved.x < side.x - 300;
    await dj("document.getElementById('close').click(); 0"); await wait(300);
    await dj("document.getElementById('open').click(); 0"); await wait(300);
    r.turn.sameSpot = Math.abs(dock.getBounds().x - moved.x) <= 1;
    setDock(false); setDock(true); await until(() => getDock()?.isVisible(), WINDOW, '다시 켠 판서 도구');
    const again = getDock();
    await again.webContents.executeJavaScript("document.getElementById('open').click(); 0"); await wait(400);
    r.turn.remembered = Math.abs(again.getBounds().x - moved.x) <= 1 && await again.webContents.executeJavaScript('state.vertical');
    await again.webContents.executeJavaScript("document.getElementById('turn').click(); document.querySelector('[data-tool=mouse]').click(); 0"); await wait(300);
    osMouse('click', cx, cy); await wait(300);
    r.pc.passesAgain = (await box.webContents.executeJavaScript('log.length')) === before + 3;
    setDock(false); setAllowMouse(false);
    box.destroy();
    }
    if (PART !== '1') {

    // PC 창에서 바로 쓰기: 도구가 없으면 띄우고, 있으면 그대로 쓰며, 둘 다 펜으로 시작한다
    const cj = (s) => control.webContents.executeJavaScript(s);
    const openPen = () => getDock()?.isVisible() && getDock().webContents.executeJavaScript("state.open && state.tool === 'pen'");
    await cj("document.querySelector('[data-write=screen]').click(); 0");
    r.start = { fromNothing: Boolean(await until(openPen, WINDOW, '화면에 쓰기')), lowered: control.isMinimized() };
    await getDock().webContents.executeJavaScript("document.getElementById('close').click(); 0");
    control.restore(); await wait(300);
    await cj("document.querySelector('[data-write=chalk]').click(); 0");
    await until(openPen, 5000, '칠판에 쓰기');
    r.start.chalk = Boolean(await until(() => js("remote.surface === 'chalk' && remote.writing"), 3000, '칠판 알림'));
    setDock(false); await js("send({ t: 'surface', kind: 'screen' }); frameWait(() => remote.surface === 'screen', 3000)");
    control.restore(); await wait(300);
    // 연결된 패드가 있으면 QR을 바꾸기 전에 묻고, 닫으면 그대로 둔다
    const token = server.token;
    await cj("document.getElementById('renew').click(); 0"); await wait(100);
    r.start.renewAsks = await cj("document.getElementById('renew-box').open") && server.token === token;
    await cj("document.querySelector('#renew-box button').click(); 0"); await wait(200);
    r.start.renewKept = server.token === token && server.clients.size === 1;

    // 줌 렌즈: 패드에서 켜면 PC에 뜨고, 바로 아래를 키우며, 패드에도 같은 모습으로 나온다
    await js("document.getElementById('clear').click(); send({ t: 'lens', a: 'on' }); 0");
    const lens = await until(() => getLens()?.isVisible() && getLens(), WINDOW, '줌 렌즈');
    watch('lens', lens);
    r.lens = { hiddenFromCapture: lens.isContentProtected(), padShows: Boolean(await until(() => js("!$('lens').hidden && lensVideo.videoWidth > 0"), 5000, '패드 렌즈')) };
    // 키울 영역의 4분의 3 지점에 세로로 긋는다. 렌즈에서도 4분의 3 지점에 2배 굵기로 보여야 한다.
    await js(`(() => { const s = Lens.source(lens); window.mark = s; state.tool = 'pen'; state.color.pen = '#e5342b'; state.width.pen = 4; refresh();
      const x = s.x + .75 * s.w; ev('pointerdown', x, s.y + .2 * s.h); for (let i = 1; i < 9; i++) ev('pointermove', x, s.y + (.2 + .05 * i) * s.h); ev('pointerup', x, s.y + .6 * s.h); })()`);
    await wait(1500);
    const reds = (img, x, y) => { const { width, height } = img.getSize(); const b = img.toBitmap(); const row = Math.round(y * height) * width;
      let n = 0; for (let i = 0; i < width; i++) { const o = (row + i) * 4; if (b[o + 2] > 120 && b[o + 2] > 1.8 * b[o + 1] && b[o + 2] > 1.8 * b[o] && Math.abs(i / width - x) < .05) n++; } return n / width; };
    const pcLens = await lens.webContents.capturePage();
    const box = await js("(() => { const b = $('lens').getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }; })()");
    const padLens = await pad.webContents.capturePage(box);
    fs.writeFileSync(path.join(OUT, 'lens.png'), pcLens.toPNG()); await shot(pad, 'lens-pad.png');
    r.lens.magnifies = reds(pcLens, .75, .4) > 0.005;
    r.lens.padMagnifies = reds(padLens, .75, .4) > 0.005;
    // 렌즈 위에서 끌면 쓰이지 않고 PC의 렌즈가 따라온다
    const was = lens.getBounds();
    await js(`(() => { const go = (type, x) => $('lens').dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 31, pointerType: 'touch', isPrimary: true, clientX: x, clientY: 200 }));
      const sent = count; go('pointerdown', 500); go('pointermove', 400); go('pointermove', 300); go('pointerup', 300); window.noInk = count === sent; })()`);
    r.lens.padDrags = Boolean(await until(() => lens.getBounds().x < was.x - 100, 3000, '렌즈 옮기기')) && await js('noInk');
    await js("document.querySelector('[data-lens=in]').click(); 0");
    r.lens.zoomIn = Boolean(await until(() => js('lens.z === 3'), 3000, '렌즈 배율'));
    // PC에서 실제 마우스로 끌기
    const B = lens.getBounds(), S = screen.getPrimaryDisplay().bounds;
    const lx = (B.x + B.width / 2) / S.width, ly = (B.y + B.height / 3) / S.height;
    osMouse('down', lx, ly); for (let i = 1; i <= 8; i++) { osMouse('move', lx + i * .02, ly); await wait(20); } osMouse('up', lx + .16, ly); await wait(300);
    r.lens.pcDrags = lens.getBounds().x > B.x + S.width * .1;
    await lens.webContents.executeJavaScript("document.querySelector('[data-lens=off]').click(); 0").catch(() => {});
    r.lens.closes = Boolean(await until(() => !getLens() && js("$('lens').hidden"), 3000, '렌즈 닫기'));

    const reply = js("new Promise((ok) => { ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.t === 'saved') ok(m.name); }); document.getElementById('save').click(); })");
    saved = path.join(app.getPath('pictures'), 'PadBoard', await reply);
    r.savedBytes = fs.statSync(saved).size;

    await js("document.getElementById('clear').click()");
    r.clearMs = await js('frameWait(() => !red(.33,.3) && !red(.33,.62), 3000)');

    // PC 창을 내려도 전송이 계속되는지, 초당 몇 장인지
    await shot(control, 'control.png');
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
    await until(() => pad2.webContents.executeJavaScript("document.getElementById('cover').hidden && video.videoWidth > 0"), WINDOW, '둘째 패드');
    await shot(pad2, 'pad2.png');
    r.twoPads = server.clients.size;
    r.firstStill = await js("pc.connectionState");

    // 창이 멈춰도 스스로 살아나 다시 쓸 수 있는지
    r.revive = { awake: isAwake() };
    const reborn = new Promise((ok) => overlay.webContents.once('did-finish-load', () => ok(true)));
    process.kill(overlay.webContents.getOSProcessId());
    if (!await Promise.race([reborn, wait(WINDOW)])) throw new Error('판서 창이 되살아나지 않음');
    await wait(500);
    await js("state.tool = 'pen'; state.color.pen = '#e5342b'; state.width.pen = 4; refresh(); ev('pointerdown', .1, .6); ev('pointermove', .2, .6); ev('pointerup', .2, .6); 0");
    r.revive.overlay = await js('frameWait(() => red(.15, .6), 4000)');
    await js('window.oldPc = pc; 0');
    const killed = Date.now();
    process.kill(control.webContents.getOSProcessId());
    await until(() => js("pc !== oldPc && pc.connectionState === 'connected' && document.getElementById('cover').hidden"), 30000, 'PC 창 되살리기');
    r.revive.ms = Date.now() - killed;
    await js("ev('pointerdown', .1, .65); ev('pointermove', .2, .65); ev('pointerup', .2, .65); 0");
    r.revive.control = await js('frameWait(() => red(.15, .65), 4000)');

    // 연결이 끊겨도 스스로 돌아오는지, 키를 바꾸면 막히는지
    await js("window.oldWs = ws; 0");
    server.clients.values().next().value.terminate();
    await until(() => js("ws !== oldWs && ws.readyState === 1 && document.getElementById('cover').hidden"), WINDOW, '재연결');
    r.reconnected = true;
    server.renewToken();
    await until(() => js("document.getElementById('coverTitle').textContent.startsWith('QR')"), 3000, '키 만료');
    r.oldKeyRejected = true;
    }
    console.log(JSON.stringify(r, null, 1));
    const all = (o) => Object.values(o).every((v) => v !== null && v !== false);
    const first = () => {
      const z = r.zoom;
      const zoomOk = z.zoom > 3 && Math.abs(z.px - 0.33) < 0.02 && Math.abs(z.py - 0.7) < 0.02 && z.noInk && z.panned === -40 &&
        z.palmIgnored && z.inkMs !== null && z.resetShown && z.sameVideo && all(r.fingerStroke);
      return zoomOk && [r.shapes, r.board, r.mouse, r.scroll, r.pc, r.fresh, r.palm, r.quit, r.turn].every(all) &&
        [...r.roundTripMs, r.eraseMs, r.undoMs, r.lostUp, r.laser.seen, r.laser.gone, r.pageClearsInk, r.pageUndo].every((v) => v !== null) &&
        r.trustedPen.kinds === 'pentrue' && r.trustedPen.inkMs !== null && r.lostTouch && r.keys.join() === 'PageDown,PageUp' &&
        r.fingerOffAfterPen && r.touchIgnored && r.videoKeepsPlaying;
    };
    const second = () => all(r.start) && all(r.lens) && all(r.revive) && r.clearMs !== null && r.fpsMinimized >= 15 && r.twoPads === 2 && r.reconnected && r.oldKeyRejected;
    code = all(r.widths) && (PART === '2' || first()) && (PART === '1' || second()) ? 0 : 1;
  } catch (err) {
    console.error(err, JSON.stringify(partial));
  } finally {
    if (saved && fs.existsSync(saved)) fs.unlinkSync(saved); // 시험으로 만든 파일만 지운다
    console.log(logs.slice(0, 30).join('\n'));
    console.log(code ? 'E2E 실패' : 'E2E 통과');
    app.exit(code);
  }
};
