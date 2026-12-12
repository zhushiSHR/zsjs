import { clamp } from './quality.js';

/**
 * Deadline-based frame pacer.
 *
 * A naive "skip until `elapsed >= interval`" check renders at 48 FPS on a
 * 144 Hz display when 60 FPS is requested, because it always waits for three
 * refresh ticks instead of alternating between two and three. This pacer keeps
 * an ideal deadline and advances it by the requested interval, so the average
 * frame rate converges on the target while never exceeding the display rate.
 */
export class ZSFramePacer {
  private _targetFps = 60;
  private _nextFrameAt = 0;

  constructor(targetFps = 60) {
    this.configure(targetFps);
  }

  get targetFps(): number {
    return this._targetFps;
  }

  get nextFrameAt(): number {
    return this._nextFrameAt;
  }

  configure(targetFps: number): void {
    this._targetFps = clamp(targetFps, 15, 240);
    this.reset();
  }

  reset(): void {
    this._nextFrameAt = 0;
  }

  shouldRender(now: number, force = false): boolean {
    if (force || this._nextFrameAt === 0) return true;
    return now + 1 >= this._nextFrameAt;
  }

  /** Call after a real render. `now` must be on the same clock as `shouldRender`. */
  markRendered(now: number): void {
    const interval = 1000 / this._targetFps;
    if (this._nextFrameAt === 0 || now - this._nextFrameAt > interval) {
      this._nextFrameAt = now + interval;
    } else {
      this._nextFrameAt += interval;
    }
  }
}
