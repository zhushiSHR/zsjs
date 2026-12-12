import { ZSViewer } from '../core/ZSViewer.js';
import type { ZSQualityPreset } from '../core/quality.js';
import type { ZSRenderMode, ZSViewerOptions } from '../core/types.js';

const HTMLElementBase: typeof HTMLElement =
  typeof HTMLElement === 'undefined'
    ? (class {} as unknown as typeof HTMLElement)
    : HTMLElement;

const VALID_QUALITY = new Set<ZSQualityPreset>(['auto', 'eco', 'balanced', 'high']);
const SHADOW_STYLE = `
  :host {
    display: block;
    position: relative;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    contain: layout paint style;
    background: #000;
  }
  .stage {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .stage canvas {
    outline: none;
  }
  .overlay {
    position: absolute;
    inset: 0;
    display: block;
    pointer-events: none;
    z-index: 1;
  }
  ::slotted(*) {
    pointer-events: auto;
  }
  .fallback {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 24px;
    box-sizing: border-box;
    color: #c7d3dd;
    font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    text-align: center;
    background: #070a0d;
  }
`;

/**
 * Framework-agnostic wrapper: `<zs-viewer quality="auto" render-mode="continuous">`.
 *
 * The element owns a ZSViewer and disposes it when disconnected, releasing the
 * WebGL context. Access `el.ready` / the `viewer` property to build a scene.
 */
export class ZSViewerElement extends HTMLElementBase {
  static get observedAttributes(): string[] {
    return ['quality', 'render-mode', 'max-fps', 'paused', 'background'];
  }

  private _stage: HTMLDivElement | null = null;
  private _viewer: ZSViewer | null = null;
  private _readyPromise: Promise<ZSViewer> | null = null;
  private _readyResolve: ((viewer: ZSViewer) => void) | null = null;
  private _readyReject: ((error: Error) => void) | null = null;
  private _lastError: Error | null = null;

  constructor() {
    super();
    if (typeof document === 'undefined' || typeof this.attachShadow !== 'function') return;
    const root = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = SHADOW_STYLE;
    this._stage = document.createElement('div');
    this._stage.className = 'stage';
    this._stage.setAttribute('part', 'stage');
    const overlay = document.createElement('slot');
    overlay.name = 'overlay';
    overlay.className = 'overlay';
    root.append(style, this._stage, overlay);
  }

  get viewer(): ZSViewer | null {
    return this._viewer;
  }

  get paused(): boolean {
    return this.hasAttribute('paused');
  }

  set paused(value: boolean) {
    this.toggleAttribute('paused', value);
  }

  get quality(): ZSQualityPreset {
    const attr = this.getAttribute('quality');
    return attr && VALID_QUALITY.has(attr as ZSQualityPreset)
      ? (attr as ZSQualityPreset)
      : 'auto';
  }

  set quality(value: ZSQualityPreset) {
    this.setAttribute('quality', value);
  }

  get renderMode(): ZSRenderMode {
    return this.getAttribute('render-mode') === 'on-demand' ? 'on-demand' : 'continuous';
  }

  set renderMode(value: ZSRenderMode) {
    this.setAttribute('render-mode', value);
  }

  /** Resolves once this element has created its renderer. */
  get ready(): Promise<ZSViewer> {
    if (this._viewer) return Promise.resolve(this._viewer);
    if (this._lastError) return Promise.reject(this._lastError);
    if (!this._readyPromise) {
      this._readyPromise = new Promise<ZSViewer>((resolve, reject) => {
        this._readyResolve = resolve;
        this._readyReject = reject;
      });
    }
    return this._readyPromise;
  }

  connectedCallback(): void {
    if (this._viewer || !this._stage) return;
    this._lastError = null;
    this._createViewer();
  }

  disconnectedCallback(): void {
    this._viewer?.dispose();
    this._viewer = null;
    if (this._readyReject) {
      const error = new Error('[ZSjs] <zs-viewer> was disconnected before it became ready.');
      this._readyReject(error);
    }
    this._readyPromise = null;
    this._readyResolve = null;
    this._readyReject = null;
  }

  attributeChangedCallback(name: string, oldValue: string | null, value: string | null): void {
    if (oldValue === value || !this._viewer) return;
    switch (name) {
      case 'quality':
        this._viewer.setQuality(this.quality);
        break;
      case 'render-mode':
        this._viewer.setRenderMode(this.renderMode);
        break;
      case 'max-fps': {
        if (value === null) break;
        const fps = Number(value);
        if (Number.isFinite(fps)) this._viewer.setTargetFps(fps);
        break;
      }
      case 'paused':
        if (value !== null) this._viewer.stop();
        else this._viewer.start();
        break;
      case 'background':
        this._viewer.setBackground(value ?? null);
        break;
    }
  }

  private _createViewer(): void {
    if (!this._stage) return;
    const stage = this._stage;
    stage.querySelector('.fallback')?.remove();
    const maxFps = Number(this.getAttribute('max-fps') ?? '');
    const background = this.getAttribute('background');
    const options: ZSViewerOptions = {
      quality: this.quality,
      renderMode: this.renderMode,
      autoStart: !this.hasAttribute('paused'),
      pauseWhenHidden: true,
      pauseWhenOffscreen: true,
    };
    if (Number.isFinite(maxFps) && maxFps > 0) options.targetFps = maxFps;
    if (background) options.background = background;

    try {
      const viewer = new ZSViewer(stage, options);
      this._viewer = viewer;
      this._lastError = null;
      this._readyResolve?.(viewer);
      this._readyResolve = null;
      this._readyReject = null;
      this.dispatchEvent(
        new CustomEvent<{ viewer: ZSViewer }>('zs-ready', {
          detail: { viewer },
          bubbles: true,
          composed: true,
        }),
      );
    } catch (cause) {
      const error =
        cause instanceof Error ? cause : new Error(`[ZSjs] Failed to start viewer: ${String(cause)}`);
      this._lastError = error;
      this._readyReject?.(error);
      this._readyReject = null;
      const fallback = document.createElement('div');
      fallback.className = 'fallback';
      fallback.textContent = 'WebGL 2 is unavailable. ZSjs needs a WebGL 2 capable browser.';
      stage.append(fallback);
      this.dispatchEvent(
        new CustomEvent<{ error: Error }>('zs-error', {
          detail: { error },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }
}

/** Registers the custom element. Safe to call more than once. */
export function defineZSViewer(tagName = 'zs-viewer'): void {
  if (typeof customElements === 'undefined') {
    throw new Error('[ZSjs] defineZSViewer() requires a browser with Custom Elements support.');
  }
  if (!customElements.get(tagName)) customElements.define(tagName, ZSViewerElement);
}
