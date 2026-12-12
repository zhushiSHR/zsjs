import {
  ZSViewerElement,
  ZSOrbitControls,
  defineZSViewer,
  type ZSFrameStats,
  type ZSQualityPreset,
  type ZSQualitySnapshot,
  type ZSViewer,
} from '../src/index.js';
import type { PerspectiveCamera } from 'three';
import { createDemoScene, type ZSDemoScene } from './scene.js';

declare global {
  interface Window {
    __ZSJS_DEMO__?: {
      viewer: ZSViewer;
      scene: ZSDemoScene;
      controls: ZSOrbitControls;
    };
  }
}

const QUALITY_VALUES = new Set<ZSQualityPreset>(['auto', 'eco', 'balanced', 'high']);
const integerFormatter = new Intl.NumberFormat('en-US');
const compactFormatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

function setText(id: string, value: string): void {
  const element = document.getElementById(id);
  if (element && element.textContent !== value) element.textContent = value;
}

function queryQualityFromUrl(): ZSQualityPreset | null {
  const value = new URLSearchParams(window.location.search).get('quality');
  return value && QUALITY_VALUES.has(value as ZSQualityPreset) ? (value as ZSQualityPreset) : null;
}

function showFailure(error: unknown): void {
  const boot = document.getElementById('boot');
  const status = document.getElementById('boot-status');
  const message = error instanceof Error ? error.message : String(error);
  boot?.classList.add('is-error');
  if (status) status.textContent = message;
  document.documentElement.dataset.zsError = message;
  console.error('[ZSjs demo]', error);
}

async function start(): Promise<void> {
  const boot = byId<HTMLDivElement>('boot');
  const status = byId<HTMLParagraphElement>('boot-status');

  defineZSViewer();
  const host = document.querySelector<ZSViewerElement>('#viewer');
  if (!host) throw new Error('The <zs-viewer> stage was not found.');

  host.addEventListener(
    'zs-error',
    (event) => {
      showFailure((event as CustomEvent<{ error: Error }>).detail.error);
    },
    { once: true },
  );

  const viewer = host.viewer ?? (await host.ready);
  const forcedQuality = queryQualityFromUrl();
  if (forcedQuality) {
    host.setAttribute('quality', forcedQuality);
  }

  status.textContent = '正在生成实例化城市…';
  await nextFrame();

  const demo = createDemoScene(viewer);
  const camera = viewer.camera as PerspectiveCamera;
  if (!camera.isPerspectiveCamera) {
    throw new Error('The demo expects a perspective camera.');
  }

  const controls = new ZSOrbitControls(camera, viewer.domElement, {
    target: { x: 0, y: 8, z: 0 },
    enableDamping: true,
    dampingFactor: 0.09,
    minDistance: 22,
    maxDistance: 155,
    minPolarAngle: 0.2,
    maxPolarAngle: Math.PI * 0.48,
    rotateSpeed: 0.8,
    zoomSpeed: 0.9,
    panSpeed: 0.85,
  });
  controls.onChange(() => viewer.invalidate());
  viewer.onBeforeRender((delta) => {
    controls.update(delta);
    demo.update(delta);
  });

  const qualityButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.seg[data-quality]'),
  );
  const qualityTag = byId<HTMLSpanElement>('quality-tag');
  const pauseButton = byId<HTMLButtonElement>('btn-pause');
  const pauseLabel = byId<HTMLSpanElement>('pause-label');
  const pauseIcon = byId<HTMLSpanElement>('pause-icon');
  const statusText = byId<HTMLSpanElement>('status-text');
  const resetButton = byId<HTMLButtonElement>('btn-reset');

  const syncQuality = (quality: ZSQualitySnapshot): void => {
    for (const button of qualityButtons) {
      const selected = button.dataset.quality === quality.requested;
      button.setAttribute('aria-pressed', String(selected));
    }
    qualityTag.textContent = `${quality.resolved.toUpperCase()}${quality.adaptive ? ' · ADAPTIVE' : ''}`;
  };

  const syncPausedUi = (): void => {
    const paused = !viewer.isRunning;
    document.documentElement.classList.toggle('is-paused', paused);
    pauseButton.setAttribute('aria-pressed', String(paused));
    pauseLabel.textContent = paused ? '继续' : '暂停';
    pauseIcon.textContent = paused ? '▶' : 'Ⅱ';
    statusText.textContent = paused ? 'PAUSED / LOW POWER' : 'LIVE TELEMETRY';
  };

  const syncStats = (stats: ZSFrameStats): void => {
    const fps = viewer.isRunning ? Math.round(stats.fps) : 0;
    setText('stat-fps', String(fps));
    setText('stat-draws', String(stats.drawCalls));
    setText('stat-triangles', compactFormatter.format(stats.triangles));
    setText('stat-dpr', `${stats.pixelRatio.toFixed(2).replace(/\.?0+$/, '')}×`);
    const root = document.documentElement;
    root.dataset.zsFps = String(fps);
    root.dataset.zsDraws = String(stats.drawCalls);
    root.dataset.zsTriangles = String(stats.triangles);
    root.dataset.zsDpr = stats.pixelRatio.toFixed(2);
    root.dataset.zsScale = stats.resolutionScale.toFixed(2);
    root.dataset.zsRunning = String(stats.running);
    syncPausedUi();
  };

  const setQuality = (quality: ZSQualityPreset): void => {
    host.setAttribute('quality', quality);
  };

  for (const button of qualityButtons) {
    button.addEventListener('click', () => {
      const value = button.dataset.quality as ZSQualityPreset | undefined;
      if (value && QUALITY_VALUES.has(value)) setQuality(value);
    });
  }

  pauseButton.addEventListener('click', () => {
    host.paused = !host.paused;
    syncPausedUi();
  });

  resetButton.addEventListener('click', () => {
    controls.reset();
    viewer.invalidate();
  });

  document.addEventListener('keydown', (event) => {
    if (event.repeat) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('button, input, textarea, select, [contenteditable="true"]')) {
      return;
    }
    if (event.code === 'Space') {
      event.preventDefault();
      host.paused = !host.paused;
      syncPausedUi();
    } else if (event.key.toLowerCase() === 'r') {
      controls.reset();
      viewer.invalidate();
    }
  });

  viewer.on('quality', syncQuality);
  viewer.on('stats', syncStats);
  viewer.on('visibility', syncPausedUi);
  syncQuality(viewer.quality);

  byId<HTMLElement>('stat-instances').textContent = integerFormatter.format(demo.info.instanceCount);
  document.documentElement.dataset.zsInstances = String(demo.info.instanceCount);
  document.documentElement.dataset.zsBuildings = String(demo.info.buildingCount);
  document.documentElement.dataset.zsChunks = String(demo.info.chunkCount);

  window.__ZSJS_DEMO__ = { viewer, scene: demo, controls };

  await nextFrame();
  await nextFrame();
  syncStats(viewer.stats);
  syncPausedUi();

  document.documentElement.classList.add('is-ready');
  document.documentElement.dataset.zsReady = 'true';
  boot.classList.add('is-done');
  window.setTimeout(() => boot.remove(), 900);
}

start().catch((error) => {
  showFailure(error);
});
