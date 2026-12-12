export { ZSViewer } from './core/ZSViewer.js';
export {
  ZS_QUALITY_PROFILES,
  ZSAdaptiveResolution,
  detectQualityPreset,
  resolveQualityPreset,
  resolveQualityProfile,
} from './core/quality.js';
export { ZSInstancedField } from './instancing/ZSInstancedField.js';
export { ZSOrbitControls } from './controls/ZSOrbitControls.js';
export { ZSViewerElement, defineZSViewer } from './elements/ZSViewerElement.js';
export { disposeScene } from './utils/dispose.js';

export type {
  ZSQualityPreset,
  ZSResolvedQuality,
  ZSQualityProfile,
  ZSQualityOverrides,
  ZSQualitySnapshot,
} from './core/quality.js';
export type {
  ZSFrameHandler,
  ZSFrameStats,
  ZSRenderMode,
  ZSResizeState,
  ZSViewerEvents,
  ZSViewerOptions,
  ZSVisibilityState,
} from './core/types.js';
export type {
  ZSInstancedFieldOptions,
  ZSVector3Like,
} from './instancing/ZSInstancedField.js';
export type {
  ZSOrbitControlsEvents,
  ZSOrbitControlsOptions,
} from './controls/ZSOrbitControls.js';
export type { ZSDisposeOptions } from './utils/dispose.js';

export const ZSJS_VERSION = '0.1.0';
