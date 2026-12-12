export type ZSQualityPreset = 'auto' | 'eco' | 'balanced' | 'high';
export type ZSResolvedQuality = Exclude<ZSQualityPreset, 'auto'>;

export interface ZSQualityProfile {
  readonly maxPixelRatio: number;
  readonly minResolutionScale: number;
  readonly targetFps: number;
}

export interface ZSQualityOverrides {
  readonly maxPixelRatio?: number;
  readonly minResolutionScale?: number;
  readonly targetFps?: number;
  readonly adaptiveResolution?: boolean;
}

export interface ZSQualitySnapshot extends ZSQualityProfile {
  readonly requested: ZSQualityPreset;
  readonly resolved: ZSResolvedQuality;
  readonly adaptive: boolean;
  readonly resolutionScale: number;
  readonly basePixelRatio: number;
  readonly pixelRatio: number;
}

export const ZS_QUALITY_PROFILES: Readonly<Record<ZSResolvedQuality, ZSQualityProfile>> = {
  eco: { maxPixelRatio: 1, minResolutionScale: 0.6, targetFps: 30 },
  balanced: { maxPixelRatio: 1.5, minResolutionScale: 0.7, targetFps: 60 },
  high: { maxPixelRatio: 2, minResolutionScale: 0.8, targetFps: 60 },
};

interface NavigatorWithHints extends Navigator {
  readonly deviceMemory?: number;
  readonly userAgentData?: {
    readonly mobile?: boolean;
  };
  readonly connection?: {
    readonly saveData?: boolean;
    readonly effectiveType?: string;
  };
}

/**
 * Picks a conservative quality profile from cheap device hints.
 * Autodetection is intentionally simple: it runs once and never fingerprints.
 */
export function detectQualityPreset(): ZSResolvedQuality {
  if (typeof navigator === 'undefined') return 'balanced';

  const nav = navigator as NavigatorWithHints;
  const ua = nav.userAgent ?? '';
  const cores = nav.hardwareConcurrency ?? 4;
  // deviceMemory is Chromium-only. Unknown memory should not punish Safari or
  // Firefox, so it falls back to the value assumed by the "high" branch.
  const memory = nav.deviceMemory ?? 8;
  const iPadDesktopUa = /Macintosh/i.test(ua) && nav.maxTouchPoints > 1;
  const isMobile =
    nav.userAgentData?.mobile === true ||
    iPadDesktopUa ||
    /Android|iPhone|iPad|iPod|Mobile|Silk/i.test(ua);
  const connection = nav.connection;

  if (connection?.saveData === true || /(^|-)2g$/.test(connection?.effectiveType ?? '')) {
    return 'eco';
  }
  if (isMobile) {
    return cores >= 8 && memory >= 6 ? 'balanced' : 'eco';
  }
  if (cores <= 4 || memory <= 4) return 'eco';
  if (cores >= 8 && memory >= 8) return 'high';
  return 'balanced';
}

export function resolveQualityPreset(preset: ZSQualityPreset): ZSResolvedQuality {
  return preset === 'auto' ? detectQualityPreset() : preset;
}

export function resolveQualityProfile(
  requested: ZSQualityPreset,
  overrides: ZSQualityOverrides = {},
): { resolved: ZSResolvedQuality; profile: ZSQualityProfile; adaptive: boolean } {
  const resolved = resolveQualityPreset(requested);
  const base = ZS_QUALITY_PROFILES[resolved];
  const maxPixelRatio = clamp(overrides.maxPixelRatio ?? base.maxPixelRatio, 0.5, 4);
  const minResolutionScale = clamp(
    overrides.minResolutionScale ?? base.minResolutionScale,
    0.25,
    1,
  );
  const targetFps = Math.round(clamp(overrides.targetFps ?? base.targetFps, 15, 240));
  return {
    resolved,
    adaptive: overrides.adaptiveResolution !== false,
    profile: { maxPixelRatio, minResolutionScale, targetFps },
  };
}

/**
 * Resolution governor that trades pixels for a stable frame budget.
 *
 * It is deliberately tiny and allocation-free: a single EMA and a time-gated
 * state machine. Sparse / on-demand frames should never be fed to it, because
 * their intervals describe user activity rather than GPU load.
 */
export class ZSAdaptiveResolution {
  private _scale = 1;
  private _ema = 0;
  private _hasEma = false;
  private _samples = 0;
  private _lastChangeAt = 0;
  private _min = 0.7;
  private _max = 1;
  private _targetFps = 60;
  private _enabled = true;

  get scale(): number {
    return this._scale;
  }

  configure(min: number, max: number, targetFps: number, enabled = true): void {
    this._min = clamp(min, 0.25, 1);
    this._max = clamp(max, this._min, 1);
    this._targetFps = clamp(targetFps, 15, 240);
    this._enabled = enabled;
    this.reset(this._scale);
  }

  reset(scale = this._scale): void {
    this._scale = clamp(scale, this._min, this._max);
    this._ema = 0;
    this._hasEma = false;
    this._samples = 0;
    this._lastChangeAt = 0;
  }

  /**
   * Feeds one measured render interval.
   * @returns The next scale when a change is warranted, otherwise `null`.
   */
  sample(intervalMs: number, now: number): number | null {
    if (!this._enabled) return null;
    if (!Number.isFinite(intervalMs) || intervalMs < 4 || intervalMs > 250) return null;

    if (!this._hasEma) {
      this._ema = intervalMs;
      this._hasEma = true;
      this._samples = 1;
      if (this._lastChangeAt === 0) this._lastChangeAt = now;
      return null;
    }

    this._ema += (intervalMs - this._ema) * 0.16;
    this._samples++;

    if (this._samples < 14) return null;
    if (this._lastChangeAt !== 0 && now - this._lastChangeAt < 650) return null;

    const budget = 1000 / this._targetFps;
    if (this._ema > budget * 1.16 + 1) {
      if (this._scale <= this._min + 0.001) return null;
      const severe = this._ema > budget * 1.6;
      const next = clamp(this._scale - (severe ? 0.09 : 0.05), this._min, this._max);
      return this._commit(next, now);
    }

    // Upscaling is intentionally slow and only after a long stable window;
    // a scene parked at 60 Hz vsync would otherwise oscillate every second.
    const stable = this._ema <= budget * 1.04;
    if (stable && now - this._lastChangeAt > 2400 && this._scale < this._max - 0.001) {
      const next = clamp(this._scale + 0.04, this._min, this._max);
      return this._commit(next, now);
    }

    return null;
  }

  private _commit(next: number, now: number): number | null {
    if (Math.abs(next - this._scale) < 0.001) return null;
    this._scale = next;
    this._lastChangeAt = now;
    this._hasEma = false;
    this._ema = 0;
    this._samples = 0;
    return next;
  }
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
