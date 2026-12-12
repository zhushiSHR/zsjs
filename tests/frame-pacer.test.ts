import test from 'node:test';
import assert from 'node:assert/strict';
import { ZSFramePacer } from '../src/core/frame-pacer.js';

function simulate(refreshHz: number, targetFps: number, seconds: number): number {
  const pacer = new ZSFramePacer(targetFps);
  const refreshMs = 1000 / refreshHz;
  let frames = 0;
  const end = seconds * 1000;
  for (let now = 0; now <= end; now += refreshMs) {
    if (pacer.shouldRender(now)) {
      frames++;
      pacer.markRendered(now);
    }
  }
  return frames;
}

test('frame pacer converges to 60 Hz on a 144 Hz display', () => {
  const frames = simulate(144, 60, 2);
  assert.ok(Math.abs(frames - 120) <= 1, `expected about 120 frames, got ${frames}`);
});

test('frame pacer does not waste refresh ticks on a 60 Hz display', () => {
  const frames = simulate(60, 60, 2);
  assert.ok(Math.abs(frames - 120) <= 1, `expected about 120 frames, got ${frames}`);
});

test('frame pacer honors lower caps on high-refresh displays', () => {
  const frames = simulate(144, 30, 2);
  assert.ok(Math.abs(frames - 60) <= 1, `expected about 60 frames, got ${frames}`);
});

test('frame pacer can be forced and reset', () => {
  const pacer = new ZSFramePacer(60);
  assert.equal(pacer.shouldRender(1000), true);
  pacer.markRendered(1000);
  assert.equal(pacer.shouldRender(1005), false);
  assert.equal(pacer.shouldRender(1005, true), true);
  pacer.reset();
  assert.equal(pacer.shouldRender(1010), true);
  pacer.configure(30);
  assert.equal(pacer.targetFps, 30);
});
