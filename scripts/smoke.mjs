#!/usr/bin/env node
/**
 * Browser smoke test against an already-running CDP browser.
 *
 *   msedge --headless=new --remote-debugging-port=9333 ...
 *   npm run smoke
 */
import assert from 'node:assert/strict';

const cdpBase = process.env.ZSJS_CDP ?? 'http://127.0.0.1:9333';
const url = process.env.ZSJS_URL ?? 'http://127.0.0.1:4173/';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const targets = await fetch(`${cdpBase}/json/list`).then((response) => response.json());
const page = targets.find((target) => target.type === 'page');
assert.ok(page, 'No CDP page target. Start a headless browser first.');

const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
const consoleMessages = [];
const exceptions = [];
const failedResponses = [];

ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
    return;
  }
  if (message.method === 'Runtime.consoleAPICalled') {
    consoleMessages.push({
      type: message.params.type,
      text: message.params.args
        .map((argument) => argument.value ?? argument.description ?? argument.type)
        .join(' '),
    });
  } else if (message.method === 'Runtime.exceptionThrown') {
    const details = message.params.exceptionDetails;
    exceptions.push(details.exception?.description ?? details.text);
  } else if (message.method === 'Network.responseReceived') {
    if (message.params.response.status >= 400) {
      failedResponses.push({
        status: message.params.response.status,
        url: message.params.response.url,
      });
    }
  } else if (message.method === 'Network.loadingFailed') {
    failedResponses.push({ status: 0, url: message.params.errorText });
  }
});

await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', () => reject(new Error('CDP WebSocket error')), { once: true });
});

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 30000);
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
  }
  return result.result?.value;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});
consoleMessages.length = 0;
exceptions.length = 0;
failedResponses.length = 0;
await send('Page.navigate', { url: `${url}?smoke=${Date.now()}` });

const deadline = Date.now() + 45000;
let ready = false;
while (Date.now() < deadline) {
  await sleep(400);
  const state = await evaluate(`({
    ready: document.documentElement.dataset.zsReady,
    error: document.documentElement.dataset.zsError
  })`);
  if (state.error) throw new Error(state.error);
  if (state.ready === 'true') {
    ready = true;
    break;
  }
}
assert.ok(ready, 'Demo did not become ready in time.');
await sleep(800);

const initial = await evaluate(`(() => {
  const host = document.querySelector('zs-viewer');
  const viewer = host.viewer;
  return {
    running: viewer.isRunning,
    quality: viewer.quality,
    stats: viewer.stats,
    info: window.__ZSJS_DEMO__.scene.info,
    canvas: !!viewer.domElement,
    hostTag: host.tagName.toLowerCase()
  };
})()`);
assert.equal(initial.hostTag, 'zs-viewer');
assert.equal(initial.canvas, true);
assert.equal(initial.running, true);
assert.ok(initial.info.buildingCount > 500);
assert.ok(initial.stats.drawCalls > 0);

await evaluate(`document.querySelector('[data-quality="eco"]').click()`);
await sleep(700);
const eco = await evaluate(`({
  requested: document.querySelector('zs-viewer').viewer.quality.requested,
  targetFps: document.querySelector('zs-viewer').viewer.quality.targetFps,
  maxPixelRatio: document.querySelector('zs-viewer').viewer.quality.maxPixelRatio,
  pressed: document.querySelector('[data-quality="eco"]').getAttribute('aria-pressed')
})`);
assert.equal(eco.requested, 'eco');
assert.equal(eco.targetFps, 30);
assert.equal(eco.maxPixelRatio, 1);
assert.equal(eco.pressed, 'true');

await evaluate(`document.querySelector('#btn-pause').click()`);
await sleep(250);
const paused = await evaluate(`({
  running: document.querySelector('zs-viewer').viewer.isRunning,
  pausedAttr: document.querySelector('zs-viewer').hasAttribute('paused'),
  css: document.documentElement.classList.contains('is-paused')
})`);
assert.equal(paused.running, false);
assert.equal(paused.pausedAttr, true);
assert.equal(paused.css, true);

await evaluate(`document.querySelector('#btn-pause').click()`);
await sleep(500);
assert.equal(
  await evaluate(`document.querySelector('zs-viewer').viewer.isRunning`),
  true,
  'viewer should resume',
);

const beforeDrag = await evaluate(`(() => {
  const viewer = document.querySelector('zs-viewer').viewer;
  const rect = viewer.domElement.getBoundingClientRect();
  return {
    x: viewer.camera.position.x,
    y: viewer.camera.position.y,
    z: viewer.camera.position.z,
    centerX: rect.left + rect.width / 2,
    centerY: rect.top + rect.height / 2
  };
})()`);
await send('Input.dispatchMouseEvent', {
  type: 'mousePressed',
  x: beforeDrag.centerX,
  y: beforeDrag.centerY,
  button: 'left',
  buttons: 1,
  clickCount: 1,
});
for (let step = 1; step <= 4; step++) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: beforeDrag.centerX + step * 28,
    y: beforeDrag.centerY + step * 6,
    button: 'left',
    buttons: 1,
  });
  await sleep(35);
}
await send('Input.dispatchMouseEvent', {
  type: 'mouseReleased',
  x: beforeDrag.centerX + 112,
  y: beforeDrag.centerY + 24,
  button: 'left',
  buttons: 0,
  clickCount: 1,
});
await sleep(450);
const afterDrag = await evaluate(`(() => {
  const camera = document.querySelector('zs-viewer').viewer.camera;
  return { x: camera.position.x, y: camera.position.y, z: camera.position.z };
})()`);
const cameraDelta = Math.hypot(
  afterDrag.x - beforeDrag.x,
  afterDrag.y - beforeDrag.y,
  afterDrag.z - beforeDrag.z,
);
assert.ok(cameraDelta > 0.05, `camera should orbit after drag, delta=${cameraDelta}`);

await evaluate(`document.querySelector('[data-quality="auto"]').click()`);
await sleep(600);

await evaluate(`(() => {
  const viewer = document.querySelector('zs-viewer').viewer;
  const controls = window.__ZSJS_DEMO__.controls;
  controls.enabled = false;
  window.__smokeFrames = 0;
  viewer.onBeforeRender(() => { window.__smokeFrames++; });
  viewer.setRenderMode('on-demand');
  viewer.invalidate();
})()`);
await sleep(500);
const onDemandFramesA = await evaluate('window.__smokeFrames');
await sleep(700);
const onDemandFramesB = await evaluate('window.__smokeFrames');
assert.equal(onDemandFramesB, onDemandFramesA, 'on-demand mode should stop drawing');
await evaluate(`document.querySelector('zs-viewer').viewer.invalidate()`);
await sleep(260);
const onDemandFramesC = await evaluate('window.__smokeFrames');
assert.ok(onDemandFramesC > onDemandFramesB, 'invalidate() should schedule one more frame');
await evaluate(`(() => {
  window.__ZSJS_DEMO__.controls.enabled = true;
  document.querySelector('zs-viewer').viewer.setRenderMode('continuous');
})()`);
await sleep(400);

const finalState = await evaluate(`(() => {
  const viewer = document.querySelector('zs-viewer').viewer;
  return {
    quality: viewer.quality,
    stats: viewer.stats,
    error: document.documentElement.dataset.zsError ?? null
  };
})()`);
assert.equal(finalState.error, null);
assert.equal(exceptions.length, 0, `runtime exceptions: ${exceptions.join('\n')}`);

const unexpectedConsoleErrors = consoleMessages.filter(
  (message) => message.type === 'error' && !message.text.includes('favicon'),
);
assert.equal(
  unexpectedConsoleErrors.length,
  0,
  `console errors: ${JSON.stringify(unexpectedConsoleErrors)}`,
);

console.log(
  JSON.stringify(
    {
      ok: true,
      initial,
      eco,
      paused,
      cameraDelta: Number(cameraDelta.toFixed(3)),
      onDemandFrames: [onDemandFramesA, onDemandFramesB, onDemandFramesC],
      finalQuality: finalState.quality,
      failedResponses,
      console: consoleMessages.slice(-20),
    },
    null,
    2,
  ),
);
ws.close();
