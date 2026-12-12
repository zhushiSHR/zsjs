import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ZS_QUALITY_PROFILES,
  ZSAdaptiveResolution,
  resolveQualityPreset,
  resolveQualityProfile,
} from '../src/index.js';

test('quality profiles expose progressively higher ceilings', () => {
  assert.ok(ZS_QUALITY_PROFILES.eco.maxPixelRatio < ZS_QUALITY_PROFILES.balanced.maxPixelRatio);
  assert.ok(ZS_QUALITY_PROFILES.balanced.maxPixelRatio < ZS_QUALITY_PROFILES.high.maxPixelRatio);
  assert.equal(ZS_QUALITY_PROFILES.eco.targetFps, 30);
  assert.equal(resolveQualityPreset('high'), 'high');
});

test('explicit quality overrides win and are clamped', () => {
  const resolved = resolveQualityProfile('eco', {
    maxPixelRatio: 9,
    minResolutionScale: 0.01,
    targetFps: 500,
    adaptiveResolution: false,
  });
  assert.equal(resolved.resolved, 'eco');
  assert.equal(resolved.profile.maxPixelRatio, 4);
  assert.equal(resolved.profile.minResolutionScale, 0.25);
  assert.equal(resolved.profile.targetFps, 240);
  assert.equal(resolved.adaptive, false);
});

function feed(
  governor: ZSAdaptiveResolution,
  intervalMs: number,
  startNow: number,
  count: number,
): { now: number; scales: number[] } {
  let now = startNow;
  const scales: number[] = [];
  for (let i = 0; i < count; i++) {
    now += intervalMs;
    const next = governor.sample(intervalMs, now);
    if (next !== null) scales.push(next);
  }
  return { now, scales };
}

test('adaptive resolution lowers pixel load under a missed frame budget', () => {
  const governor = new ZSAdaptiveResolution();
  governor.configure(0.6, 1, 60, true);
  const result = feed(governor, 34, 1000, 220);
  assert.ok(result.scales.length > 2);
  assert.equal(governor.scale, 0.6);
});

test('adaptive resolution recovers slowly once frames are stable', () => {
  const governor = new ZSAdaptiveResolution();
  governor.configure(0.6, 1, 60, true);
  const down = feed(governor, 34, 1000, 220);
  assert.equal(governor.scale, 0.6);
  const up = feed(governor, 16.5, down.now + 16, 600);
  assert.ok(up.scales.length > 0, 'expected at least one increase');
  assert.ok(governor.scale > 0.6);
});

test('adaptive resolution ignores tab-resume gaps and disabled mode', () => {
  const governor = new ZSAdaptiveResolution();
  governor.configure(0.6, 1, 60, true);
  governor.sample(16, 1000);
  assert.equal(governor.sample(5000, 7000), null);
  const disabled = new ZSAdaptiveResolution();
  disabled.configure(0.6, 1, 60, false);
  const result = feed(disabled, 80, 1000, 100);
  assert.equal(result.scales.length, 0);
  assert.equal(disabled.scale, 1);
});
