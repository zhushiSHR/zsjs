import type { Camera, ColorRepresentation, Scene, ToneMapping, WebGLRendererParameters } from 'three';
import type { ZSQualityPreset, ZSQualitySnapshot } from './quality.js';
import type { ZSViewer } from './ZSViewer.js';

export type ZSRenderMode = 'continuous' | 'on-demand';

export interface ZSViewerOptions {
  /** Optional scene. If omitted, ZSjs creates one. */
  scene?: Scene;
  /** Optional camera. Perspective cameras keep their aspect in sync with the canvas. */
  camera?: Camera;
  /** Renderer constructor options. `canvas` is managed by ZSjs. */
  renderer?: Omit<WebGLRendererParameters, 'canvas'>;
  /** Scene background. Pass `null` to keep it transparent. */
  background?: ColorRepresentation | null;
  fov?: number;
  near?: number;
  far?: number;
  toneMapping?: ToneMapping;
  toneMappingExposure?: number;
  /** Quality ladder. `auto` uses coarse device hints once at startup. */
  quality?: ZSQualityPreset;
  adaptiveResolution?: boolean;
  maxPixelRatio?: number;
  minResolutionScale?: number;
  /** Explicit FPS cap. Takes precedence over the preset. */
  targetFps?: number;
  /** `continuous` renders every paced frame; `on-demand` draws only when invalidated. */
  renderMode?: ZSRenderMode;
  autoStart?: boolean;
  pauseWhenHidden?: boolean;
  pauseWhenOffscreen?: boolean;
  /** Enable the shadow map. Off by default because it changes GPU cost a lot. */
  shadows?: boolean;
}

export interface ZSResizeState {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly resolutionScale: number;
}

export interface ZSVisibilityState {
  readonly running: boolean;
  readonly documentVisible: boolean;
  readonly onScreen: boolean;
  readonly active: boolean;
}

export interface ZSFrameStats {
  readonly fps: number;
  /** CPU time spent inside renderer.render(), smoothed. */
  readonly cpuMs: number;
  readonly frameIntervalMs: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly lines: number;
  readonly points: number;
  readonly geometries: number;
  readonly textures: number;
  readonly programs: number;
  readonly width: number;
  readonly height: number;
  readonly renderWidth: number;
  readonly renderHeight: number;
  readonly pixelRatio: number;
  readonly resolutionScale: number;
  readonly quality: ZSQualitySnapshot;
  readonly renderMode: ZSRenderMode;
  readonly running: boolean;
  readonly timestamp: number;
}

export interface ZSViewerEvents {
  stats: ZSFrameStats;
  resize: ZSResizeState;
  quality: ZSQualitySnapshot;
  visibility: ZSVisibilityState;
  contextlost: Event;
  contextrestored: void;
  error: Error;
  disposed: void;
}

export type ZSFrameHandler = (deltaSeconds: number, viewer: ZSViewer) => void;
