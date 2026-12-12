import {
  Color,
  NoToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  SRGBColorSpace,
  Scene,
  WebGLRenderer,
  type Camera,
  type ColorRepresentation,
  type ToneMapping,
  type WebGLRendererParameters,
} from 'three';
import { ZSEmitter } from './emitter.js';
import { ZSFramePacer } from './frame-pacer.js';
import {
  ZSAdaptiveResolution,
  clamp,
  resolveQualityProfile,
  type ZSQualityOverrides,
  type ZSQualityPreset,
  type ZSQualityProfile,
  type ZSQualitySnapshot,
  type ZSResolvedQuality,
} from './quality.js';
import type {
  ZSFrameHandler,
  ZSFrameStats,
  ZSRenderMode,
  ZSResizeState,
  ZSViewerEvents,
  ZSViewerOptions,
  ZSVisibilityState,
} from './types.js';

const DEFAULT_CLEAR_COLOR = 0x000000;
const STATS_WINDOW_MS = 500;
const OFFSCREEN_MARGIN = '96px';
const QUALITY_PRESETS = new Set<ZSQualityPreset>(['auto', 'eco', 'balanced', 'high']);

function resolveContainer(target: string | HTMLElement): HTMLElement {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    throw new Error('[ZSjs] ZSViewer requires a browser environment.');
  }
  if (typeof target === 'string') {
    const element = document.querySelector<HTMLElement>(target);
    if (!element) throw new Error(`[ZSjs] Container not found: ${target}`);
    return element;
  }
  if (!(target instanceof HTMLElement)) {
    throw new Error('[ZSjs] ZSViewer expects a container element or selector.');
  }
  return target;
}

/**
 * ZSjs runtime: renderer, camera, frame governor, adaptive resolution and stats.
 *
 * The defaults lean towards low footprint: no MSAA, no shadow maps, a capped DPR
 * and a frame loop that can be paused automatically. Every option can be raised.
 */
export class ZSViewer {
  readonly container: HTMLElement;
  readonly domElement: HTMLCanvasElement;
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: Camera;

  private readonly _events = new ZSEmitter<ZSViewerEvents>();
  private readonly _frameHandlers = new Set<ZSFrameHandler>();
  private readonly _adaptive = new ZSAdaptiveResolution();
  private readonly _pacer = new ZSFramePacer();
  private readonly _qualityOverrides: ZSQualityOverrides;
  private readonly _onWindowResize = (): void => this._syncSize();
  private readonly _onVisibilityChange = (): void => this._handleDocumentVisibility();
  private readonly _onContextLost = (event: Event): void => this._handleContextLost(event);
  private readonly _onContextRestored = (): void => this._handleContextRestored();
  private readonly _onIntersection: IntersectionObserverCallback = (entries): void => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const next = entry.isIntersecting;
    if (next === this._onScreen) return;
    this._onScreen = next;
    this._refreshActivity();
  };
  private readonly _tick = (time: number): void => this._handleTick(time);

  private _requestedQuality: ZSQualityPreset;
  private _resolvedQuality: ZSResolvedQuality;
  private _profile: ZSQualityProfile;
  private _adaptiveEnabled: boolean;
  private _targetFpsOverride: number | undefined;
  private _resolutionScale = 1;
  private _basePixelRatio = 1;
  private _pixelRatio = 1;
  private _devicePixelRatio = 1;

  private _renderMode: ZSRenderMode;
  private _width = 1;
  private _height = 1;
  private _running = false;
  private _disposed = false;
  private _documentVisible = true;
  private _onScreen = true;
  private _contextLost = false;
  private _dirty = false;
  private _rafId = 0;
  private _forceNextFrame = true;
  private _lastRenderStart = 0;
  private _lastRenderTime = 0;
  private _emaFrameInterval = 0;
  private _emaCpuMs = 0;
  private _fpsWindowStart = 0;
  private _fpsCount = 0;
  private _lastStats: ZSFrameStats | null = null;

  private _resizeObserver: ResizeObserver | null = null;
  private _intersectionObserver: IntersectionObserver | null = null;
  private _usingWindowResize = false;
  private readonly _pauseWhenHidden: boolean;
  private readonly _pauseWhenOffscreen: boolean;

  constructor(target: string | HTMLElement, options: ZSViewerOptions = {}) {
    this.container = resolveContainer(target);
    if (this.container instanceof HTMLCanvasElement) {
      throw new Error('[ZSjs] Pass the canvas parent container, not the canvas itself.');
    }

    this._pauseWhenHidden = options.pauseWhenHidden !== false;
    this._pauseWhenOffscreen = options.pauseWhenOffscreen !== false;
    this._renderMode = options.renderMode === 'on-demand' ? 'on-demand' : 'continuous';
    this._qualityOverrides = {
      maxPixelRatio: options.maxPixelRatio,
      minResolutionScale: options.minResolutionScale,
      targetFps: options.targetFps,
      adaptiveResolution: options.adaptiveResolution,
    };
    this._targetFpsOverride = options.targetFps;

    this._requestedQuality = options.quality ?? 'auto';
    if (!QUALITY_PRESETS.has(this._requestedQuality)) {
      throw new Error(`[ZSjs] Unknown quality preset: ${String(this._requestedQuality)}`);
    }
    const quality = resolveQualityProfile(this._requestedQuality, this._qualityOverrides);
    this._resolvedQuality = quality.resolved;
    this._profile = quality.profile;
    this._adaptiveEnabled = quality.adaptive;
    this._pacer.configure(this._profile.targetFps);

    this.domElement = document.createElement('canvas');
    this.domElement.className = 'zs-canvas';
    this.domElement.style.display = 'block';
    this.domElement.style.width = '100%';
    this.domElement.style.height = '100%';

    const rendererParameters: WebGLRendererParameters = {
      canvas: this.domElement,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
      alpha: false,
      ...options.renderer,
    };
    try {
      this.renderer = new WebGLRenderer(rendererParameters);
    } catch (error) {
      throw new Error(
        '[ZSjs] Could not create a WebGL 2 context. Check browser support and GPU availability.',
        { cause: error },
      );
    }

    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = options.toneMapping ?? NoToneMapping;
    this.renderer.toneMappingExposure = options.toneMappingExposure ?? 1;
    this.renderer.shadowMap.enabled = options.shadows === true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.info.autoReset = false;
    this.renderer.setClearColor(DEFAULT_CLEAR_COLOR, 1);

    this.scene = options.scene ?? new Scene();
    if (options.background !== undefined) {
      this.scene.background =
        options.background === null ? null : new Color(options.background);
    }
    this.camera =
      options.camera ??
      new PerspectiveCamera(options.fov ?? 50, 1, options.near ?? 0.1, options.far ?? 1000);
    if (!options.camera) this.camera.position.set(0, 0, 5);
    this.camera.updateMatrixWorld();

    this.container.appendChild(this.domElement);
    this._documentVisible = !document.hidden;
    this._setupObservers();
    this._adaptive.configure(
      this._profile.minResolutionScale,
      1,
      this._profile.targetFps,
      this._adaptiveEnabled,
    );
    this._adaptive.reset(1);
    this._syncSize(true);

    if (options.autoStart !== false) this.start();
  }

  get isRunning(): boolean {
    return this._running;
  }

  get isDisposed(): boolean {
    return this._disposed;
  }

  get active(): boolean {
    return this._canRun();
  }

  get renderMode(): ZSRenderMode {
    return this._renderMode;
  }

  get quality(): ZSQualitySnapshot {
    return this._qualitySnapshot();
  }

  get stats(): ZSFrameStats {
    return this._lastStats ?? this._buildStats(0);
  }

  get targetFps(): number {
    return this._profile.targetFps;
  }

  on<K extends keyof ZSViewerEvents>(
    type: K,
    listener: (payload: ZSViewerEvents[K]) => void,
  ): () => void {
    return this._events.on(type, listener);
  }

  onBeforeRender(handler: ZSFrameHandler): () => void {
    this._frameHandlers.add(handler);
    return () => this._frameHandlers.delete(handler);
  }

  start(): void {
    if (this._disposed) throw new Error('[ZSjs] Viewer has been disposed.');
    if (this._running) return;
    this._running = true;
    this._dirty = true;
    this._resetTiming();
    this._notifyVisibility();
    this._schedule();
  }

  stop(): void {
    if (!this._running) {
      this._cancelFrame();
      return;
    }
    this._running = false;
    this._dirty = true;
    this._cancelFrame();
    this._notifyVisibility();
    this._emitStats(0);
  }

  setRenderMode(mode: ZSRenderMode): void {
    if (mode !== 'continuous' && mode !== 'on-demand') {
      throw new Error(`[ZSjs] Unknown render mode: ${String(mode)}`);
    }
    if (this._disposed || mode === this._renderMode) return;
    this._renderMode = mode;
    this._dirty = true;
    this._cancelFrame();
    this._lastRenderStart = 0;
    this._pacer.reset();
    this._forceNextFrame = true;
    this._schedule();
  }

  setQuality(preset: ZSQualityPreset): ZSQualitySnapshot {
    if (this._disposed) return this._qualitySnapshot();
    if (!QUALITY_PRESETS.has(preset)) {
      throw new Error(`[ZSjs] Unknown quality preset: ${String(preset)}`);
    }
    this._requestedQuality = preset;
    const quality = resolveQualityProfile(preset, {
      ...this._qualityOverrides,
      targetFps: this._targetFpsOverride,
    });
    this._resolvedQuality = quality.resolved;
    this._profile = quality.profile;
    this._adaptiveEnabled = quality.adaptive;
    this._resolutionScale = 1;
    this._pacer.configure(this._profile.targetFps);
    this._adaptive.configure(
      this._profile.minResolutionScale,
      1,
      this._profile.targetFps,
      this._adaptiveEnabled,
    );
    this._adaptive.reset(1);
    this._basePixelRatio = Math.min(this._devicePixelRatio, this._profile.maxPixelRatio);
    this._pixelRatio = Math.max(0.5, this._basePixelRatio * this._resolutionScale);
    this.renderer.setPixelRatio(this._pixelRatio);
    this.renderer.setSize(this._width, this._height, false);
    this._lastRenderStart = 0;
    this._forceNextFrame = true;
    const snapshot = this._qualitySnapshot();
    this._events.emit('quality', snapshot);
    this.invalidate();
    return snapshot;
  }

  setBackground(background: ColorRepresentation | null): void {
    this.scene.background = background === null ? null : new Color(background);
    this.invalidate();
  }

  /** Changes the frame cap without rebuilding the renderer or canvas. */
  setTargetFps(fps: number): number {
    if (this._disposed) return this._profile.targetFps;
    const next = Math.round(clamp(fps, 15, 240));
    if (next === this._profile.targetFps) return next;
    this._targetFpsOverride = next;
    this._profile = { ...this._profile, targetFps: next };
    this._adaptive.configure(
      this._profile.minResolutionScale,
      1,
      next,
      this._adaptiveEnabled,
    );
    this._adaptive.reset(this._resolutionScale);
    this._lastRenderStart = 0;
    this._pacer.configure(next);
    this._forceNextFrame = true;
    this._events.emit('quality', this._qualitySnapshot());
    this.invalidate();
    return next;
  }

  /** Requests exactly one frame in on-demand mode; harmless in continuous mode. */
  invalidate(): void {
    if (this._disposed) return;
    this._dirty = true;
    this._schedule();
  }

  /** Renders synchronously. Useful for thumbnails, tests and explicit export flows. */
  renderNow(): void {
    if (this._disposed || this._contextLost) return;
    this._renderFrame(performance.now(), true);
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._running = false;
    this._cancelFrame();
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this._intersectionObserver?.disconnect();
    this._intersectionObserver = null;
    if (this._usingWindowResize) window.removeEventListener('resize', this._onWindowResize);
    if (this._pauseWhenHidden) {
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
    }
    this.domElement.removeEventListener('webglcontextlost', this._onContextLost);
    this.domElement.removeEventListener('webglcontextrestored', this._onContextRestored);
    this._frameHandlers.clear();
    this.renderer.info.autoReset = true;
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.domElement.remove();
    this._events.emit('disposed', undefined);
    this._events.clear();
    this._lastStats = null;
  }

  private _setupObservers(): void {
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this._syncSize());
      this._resizeObserver.observe(this.container);
    } else {
      window.addEventListener('resize', this._onWindowResize, { passive: true });
      this._usingWindowResize = true;
    }

    if (this._pauseWhenOffscreen && typeof IntersectionObserver !== 'undefined') {
      this._intersectionObserver = new IntersectionObserver(this._onIntersection, {
        rootMargin: OFFSCREEN_MARGIN,
        threshold: 0,
      });
      this._intersectionObserver.observe(this.container);
    }

    if (this._pauseWhenHidden) {
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }
    this.domElement.addEventListener('webglcontextlost', this._onContextLost, false);
    this.domElement.addEventListener('webglcontextrestored', this._onContextRestored, false);
  }

  private _syncSize(force = false): void {
    if (this._disposed) return;
    const width = Math.max(1, Math.round(this.container.clientWidth));
    const height = Math.max(1, Math.round(this.container.clientHeight));
    const dpr = window.devicePixelRatio || 1;
    if (!force && width === this._width && height === this._height && dpr === this._devicePixelRatio) {
      return;
    }

    this._width = width;
    this._height = height;
    this._devicePixelRatio = dpr;
    this._basePixelRatio = Math.min(dpr, this._profile.maxPixelRatio);
    this._pixelRatio = Math.max(0.5, this._basePixelRatio * this._resolutionScale);

    this.renderer.setPixelRatio(this._pixelRatio);
    this.renderer.setSize(width, height, false);

    const camera = this.camera as PerspectiveCamera;
    if (camera.isPerspectiveCamera) {
      const aspect = width / height;
      if (Math.abs(camera.aspect - aspect) > 1e-4) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
    }

    this._adaptive.reset(this._resolutionScale);
    this._lastRenderStart = 0;
    this._pacer.reset();
    this._forceNextFrame = true;
    const payload: ZSResizeState = {
      width,
      height,
      pixelRatio: this._pixelRatio,
      resolutionScale: this._resolutionScale,
    };
    this._events.emit('resize', payload);
    this.invalidate();
  }

  private _handleTick(time: number): void {
    this._rafId = 0;
    if (!this._canRun()) return;
    if (this._renderMode === 'on-demand' && !this._dirty) return;

    if (!this._pacer.shouldRender(time, this._forceNextFrame)) {
      this._schedule();
      return;
    }

    try {
      this._renderFrame(time, false);
    } catch (error) {
      const wrapped =
        error instanceof Error ? error : new Error(`[ZSjs] Unknown render error: ${String(error)}`);
      this._events.emit('error', wrapped);
      this.stop();
      return;
    }

    if (this._renderMode === 'continuous' || this._dirty) this._schedule();
  }

  private _renderFrame(now: number, manual: boolean): void {
    if (this._disposed || this._contextLost) return;
    const interval =
      this._lastRenderStart > 0 && !manual ? Math.max(0, now - this._lastRenderStart) : 0;
    const delta =
      this._lastRenderTime > 0
        ? clamp((now - this._lastRenderTime) / 1000, 0.0005, 0.1)
        : 1 / 60;

    this._dirty = false;
    this._forceNextFrame = false;
    this._lastRenderStart = now;

    if (this._frameHandlers.size > 0) {
      for (const handler of this._frameHandlers) {
        try {
          handler(delta, this);
        } catch (error) {
          this._reportError(error);
        }
      }
    }

    this.renderer.info.reset();
    const cpuStart = performance.now();
    this.renderer.render(this.scene, this.camera);
    const cpuMs = performance.now() - cpuStart;
    this._lastRenderTime = now;

    if (!manual) {
      this._pacer.markRendered(now);
    }

    if (interval > 0) {
      this._emaFrameInterval =
        this._emaFrameInterval === 0
          ? interval
          : this._emaFrameInterval + (interval - this._emaFrameInterval) * 0.12;
      if (!manual && this._renderMode === 'continuous' && this._adaptiveEnabled) {
        const nextScale = this._adaptive.sample(interval, now);
        if (nextScale !== null) this._applyResolutionScale(nextScale);
      }
    }
    this._emaCpuMs = this._emaCpuMs === 0 ? cpuMs : this._emaCpuMs + (cpuMs - this._emaCpuMs) * 0.1;

    if (this._fpsWindowStart === 0) this._fpsWindowStart = now;
    this._fpsCount++;
    if (this._lastStats === null || now - this._fpsWindowStart >= STATS_WINDOW_MS) {
      const elapsed = now - this._fpsWindowStart;
      const fps = elapsed > 0 ? (this._fpsCount * 1000) / elapsed : 0;
      this._fpsWindowStart = now;
      this._fpsCount = 0;
      this._emitStats(fps);
    }
  }

  private _applyResolutionScale(scale: number): void {
    const next = clamp(scale, this._profile.minResolutionScale, 1);
    if (Math.abs(next - this._resolutionScale) < 0.001) return;
    this._resolutionScale = next;
    this._basePixelRatio = Math.min(this._devicePixelRatio, this._profile.maxPixelRatio);
    this._pixelRatio = Math.max(0.5, this._basePixelRatio * next);
    this.renderer.setPixelRatio(this._pixelRatio);
    this.renderer.setSize(this._width, this._height, false);
    this._pacer.reset();
    this._forceNextFrame = true;
    this._events.emit('quality', this._qualitySnapshot());
    this.invalidate();
  }

  private _handleDocumentVisibility(): void {
    const visible = !document.hidden;
    if (visible === this._documentVisible) return;
    this._documentVisible = visible;
    this._refreshActivity();
  }

  private _refreshActivity(): void {
    if (this._disposed) return;
    if (this._canRun()) {
      this._resetTiming();
      this._dirty = true;
      this._forceNextFrame = true;
      this._schedule();
    } else {
      this._cancelFrame();
    }
    this._notifyVisibility();
  }

  private _handleContextLost(event: Event): void {
    if (this._disposed) return;
    event.preventDefault();
    this._contextLost = true;
    this._cancelFrame();
    this._events.emit('contextlost', event);
  }

  private _handleContextRestored(): void {
    if (this._disposed) return;
    this._contextLost = false;
    this._syncSize(true);
    this._events.emit('contextrestored', undefined);
    this._resetTiming();
    this.invalidate();
  }

  private _canRun(): boolean {
    return (
      this._running &&
      !this._disposed &&
      !this._contextLost &&
      this._documentVisible &&
      this._onScreen
    );
  }

  private _schedule(): void {
    if (this._rafId !== 0 || !this._canRun()) return;
    if (this._renderMode === 'on-demand' && !this._dirty) return;
    this._rafId = requestAnimationFrame(this._tick);
  }

  private _cancelFrame(): void {
    if (this._rafId === 0) return;
    cancelAnimationFrame(this._rafId);
    this._rafId = 0;
  }

  private _resetTiming(): void {
    this._lastRenderStart = 0;
    this._pacer.reset();
    this._lastRenderTime = 0;
    this._fpsWindowStart = 0;
    this._fpsCount = 0;
    this._emaFrameInterval = 0;
    this._adaptive.reset(this._resolutionScale);
  }

  private _qualitySnapshot(): ZSQualitySnapshot {
    return {
      requested: this._requestedQuality,
      resolved: this._resolvedQuality,
      maxPixelRatio: this._profile.maxPixelRatio,
      minResolutionScale: this._profile.minResolutionScale,
      targetFps: this._profile.targetFps,
      adaptive: this._adaptiveEnabled,
      resolutionScale: this._resolutionScale,
      basePixelRatio: this._basePixelRatio,
      pixelRatio: this._pixelRatio,
    };
  }

  private _buildStats(fps: number): ZSFrameStats {
    const info = this.renderer.info;
    return {
      fps,
      cpuMs: this._emaCpuMs,
      frameIntervalMs: this._emaFrameInterval,
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      lines: info.render.lines,
      points: info.render.points,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs?.length ?? 0,
      width: this._width,
      height: this._height,
      renderWidth: Math.floor(this._width * this._pixelRatio),
      renderHeight: Math.floor(this._height * this._pixelRatio),
      pixelRatio: this._pixelRatio,
      resolutionScale: this._resolutionScale,
      quality: this._qualitySnapshot(),
      renderMode: this._renderMode,
      running: this._running,
      timestamp: performance.now(),
    };
  }

  private _emitStats(fps: number): void {
    this._lastStats = this._buildStats(fps);
    this._events.emit('stats', this._lastStats);
  }

  private _notifyVisibility(): void {
    const payload: ZSVisibilityState = {
      running: this._running,
      documentVisible: this._documentVisible,
      onScreen: this._onScreen,
      active: this._canRun(),
    };
    this._events.emit('visibility', payload);
  }

  private _reportError(error: unknown): void {
    const wrapped =
      error instanceof Error ? error : new Error(`[ZSjs] Unknown error: ${String(error)}`);
    console.error('[ZSjs]', wrapped);
    this._events.emit('error', wrapped);
  }

  /** Exposed for advanced consumers that need to restore a custom tone mapping. */
  setToneMapping(mapping: ToneMapping, exposure = 1): void {
    this.renderer.toneMapping = mapping;
    this.renderer.toneMappingExposure = exposure;
    this.invalidate();
  }
}
