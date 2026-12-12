#!/usr/bin/env node
/**
 * Dev-only screenshot/smoke helper for an already-running Edge/Chrome instance:
 *   msedge --headless=new --remote-debugging-port=9333 ...
 *   node scripts/cdp-capture.mjs --url http://127.0.0.1:4173/ --out screenshots/demo.png
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const cdpBase = getArg('--cdp', 'http://127.0.0.1:9333');
const url = getArg('--url', 'http://127.0.0.1:4173/');
const outPath = resolve(getArg('--out', 'screenshots/demo.png'));
const width = Number(getArg('--width', '1440'));
const height = Number(getArg('--height', '900'));
const scale = Number(getArg('--scale', '1'));
const mobile = args.includes('--mobile');
const settleMs = Number(getArg('--settle', '1600'));
const readyTimeoutMs = Number(getArg('--timeout', '45000'));

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

const targets = await fetch(`${cdpBase}/json/list`).then((response) => response.json());
const page = targets.find((target) => target.type === 'page');
if (!page) throw new Error('No CDP page target found.');

const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
const consoleMessages = [];
const exceptions = [];

ws.addEventListener('message', (event) => {
  let message;
  try {
    message = JSON.parse(event.data);
  } catch {
    return;
  }
  if (message.id && pending.has(message.id)) {
    const { resolve: resolveRpc, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolveRpc(message.result);
    return;
  }
  if (message.method === 'Runtime.consoleAPICalled') {
    const text = message.params.args
      .map((argument) => argument.value ?? argument.description ?? argument.type)
      .join(' ');
    consoleMessages.push({ type: message.params.type, text });
  } else if (message.method === 'Runtime.exceptionThrown') {
    const detail = message.params.exceptionDetails;
    exceptions.push(detail.exception?.description ?? detail.text);
  } else if (message.method === 'Log.entryAdded') {
    consoleMessages.push({
      type: message.params.entry.level,
      text: message.params.entry.text,
    });
  }
});

await new Promise((resolveOpen, reject) => {
  ws.addEventListener('open', resolveOpen, { once: true });
  ws.addEventListener('error', () => reject(new Error('CDP WebSocket error')), { once: true });
});

function send(method, params = {}) {
  return new Promise((resolveRpc, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve: resolveRpc, reject });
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
  width,
  height,
  deviceScaleFactor: scale,
  mobile,
});
await send('Page.navigate', { url });

const deadline = Date.now() + readyTimeoutMs;
let state = null;
while (Date.now() < deadline) {
  await sleep(400);
  state = await evaluate(`(() => ({
    ready: document.documentElement.dataset.zsReady ?? null,
    error: document.documentElement.dataset.zsError ?? null,
    fps: document.documentElement.dataset.zsFps ?? null,
    draws: document.documentElement.dataset.zsDraws ?? null,
    triangles: document.documentElement.dataset.zsTriangles ?? null,
    scale: document.documentElement.dataset.zsScale ?? null,
    instances: document.documentElement.dataset.zsInstances ?? null
  }))()`);
  if (state?.ready === 'true' || state?.error) break;
}

await sleep(settleMs);

const diagnostics = await evaluate(`(() => {
  const root = document.documentElement;
  const demo = window.__ZSJS_DEMO__;
  const canvas = document.querySelector('zs-viewer')?.shadowRoot?.querySelector('canvas');
  const gl = canvas?.getContext('webgl2');
  const debugInfo = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    ready: root.dataset.zsReady ?? null,
    error: root.dataset.zsError ?? null,
    fps: root.dataset.zsFps ?? null,
    draws: root.dataset.zsDraws ?? null,
    triangles: root.dataset.zsTriangles ?? null,
    dpr: root.dataset.zsDpr ?? null,
    scale: root.dataset.zsScale ?? null,
    running: root.dataset.zsRunning ?? null,
    instances: root.dataset.zsInstances ?? null,
    buildings: root.dataset.zsBuildings ?? null,
    chunks: root.dataset.zsChunks ?? null,
    bootVisible: !!document.getElementById('boot'),
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
    gpu: canvas ? {
      version: gl ? gl.getParameter(gl.VERSION) : null,
      renderer: debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : null
    } : null,
    quality: demo?.viewer?.quality ?? null,
    stats: demo?.viewer?.stats ?? null,
    info: demo?.scene?.info ?? null,
    hud: {
      fps: document.getElementById('stat-fps')?.textContent,
      draws: document.getElementById('stat-draws')?.textContent,
      triangles: document.getElementById('stat-triangles')?.textContent,
      dpr: document.getElementById('stat-dpr')?.textContent,
      instances: document.getElementById('stat-instances')?.textContent,
      quality: document.getElementById('quality-tag')?.textContent
    }
  };
})()`);

const screenshot = await send('Page.captureScreenshot', {
  format: 'png',
  fromSurface: true,
  captureBeyondViewport: false,
});
await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, Buffer.from(screenshot.data, 'base64'));
ws.close();

console.log(JSON.stringify({
  url,
  screenshot: outPath,
  diagnostics,
  console: consoleMessages.slice(-30),
  exceptions,
}, null, 2));
