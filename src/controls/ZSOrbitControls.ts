import {
  MathUtils,
  PerspectiveCamera,
  Quaternion,
  Spherical,
  Vector3,
} from 'three';
import { ZSEmitter } from '../core/emitter.js';
import { clamp } from '../core/quality.js';
import type { ZSVector3Like } from '../instancing/ZSInstancedField.js';

export interface ZSOrbitControlsOptions {
  target?: ZSVector3Like;
  enableDamping?: boolean;
  dampingFactor?: number;
  enablePan?: boolean;
  enableRotate?: boolean;
  enableZoom?: boolean;
  minDistance?: number;
  maxDistance?: number;
  minPolarAngle?: number;
  maxPolarAngle?: number;
  rotateSpeed?: number;
  zoomSpeed?: number;
  panSpeed?: number;
  autoRotate?: boolean;
  /** Degrees per second. */
  autoRotateSpeed?: number;
}

export interface ZSOrbitControlsEvents {
  change: void;
  start: void;
  end: void;
}

interface PointerRecord {
  x: number;
  y: number;
  button: number;
}

type InteractionMode = 'none' | 'rotate' | 'pan';

const EPSILON = 1e-5;
const TWO_PI = Math.PI * 2;

/**
 * A small orbit controller designed for ZSjs' render loop.
 *
 * `update(dt)` is called from the rendered frame, so damping only burns cycles
 * while the camera is actually moving. Pointer input nudges the camera once and
 * emits `change`, which lets an on-demand viewer schedule the next frame.
 */
export class ZSOrbitControls {
  readonly camera: PerspectiveCamera;
  readonly domElement: HTMLElement;
  readonly target = new Vector3();

  enableDamping: boolean;
  dampingFactor: number;
  enablePan: boolean;
  enableRotate = true;
  enableZoom: boolean;
  minDistance: number;
  maxDistance: number;
  minPolarAngle: number;
  maxPolarAngle: number;
  rotateSpeed: number;
  zoomSpeed: number;
  panSpeed: number;
  autoRotate: boolean;
  autoRotateSpeed: number;

  private readonly _events = new ZSEmitter<ZSOrbitControlsEvents>();
  private readonly _spherical = new Spherical();
  private readonly _desired = new Spherical();
  private readonly _initialSpherical = new Spherical();
  private readonly _initialPosition = new Vector3();
  private readonly _initialQuaternion = new Quaternion();
  private readonly _initialTarget = new Vector3();
  private readonly _appliedTarget = new Vector3();
  private readonly _targetDelta = new Vector3();
  private readonly _offset = new Vector3();
  private readonly _right = new Vector3();
  private readonly _up = new Vector3();
  private readonly _move = new Vector3();
  private readonly _pointers = new Map<number, PointerRecord>();
  private readonly _previousTouchAction: string;

  private _mode: InteractionMode = 'none';
  private _lastCenterX = 0;
  private _lastCenterY = 0;
  private _lastPinchDistance = 0;
  private _interacting = false;
  private _enabled = true;
  private _disposed = false;

  private readonly _onPointerDown = (event: PointerEvent): void => this._handlePointerDown(event);
  private readonly _onPointerMove = (event: PointerEvent): void => this._handlePointerMove(event);
  private readonly _onPointerUp = (event: PointerEvent): void => this._handlePointerUp(event);
  private readonly _onLostPointerCapture = (event: PointerEvent): void =>
    this._handleLostPointerCapture(event);
  private readonly _onWheel = (event: WheelEvent): void => this._handleWheel(event);
  private readonly _onContextMenu = (event: Event): void => event.preventDefault();

  constructor(
    camera: PerspectiveCamera,
    domElement: HTMLElement,
    options: ZSOrbitControlsOptions = {},
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.target.copy(options.target ?? { x: 0, y: 0, z: 0 });
    this.enableDamping = options.enableDamping !== false;
    this.dampingFactor = clamp(options.dampingFactor ?? 0.12, 0.01, 1);
    this.enablePan = options.enablePan !== false;
    this.enableRotate = options.enableRotate !== false;
    this.enableZoom = options.enableZoom !== false;
    this.minDistance = Math.max(0.01, options.minDistance ?? 0.5);
    this.maxDistance = Math.max(this.minDistance, options.maxDistance ?? Infinity);
    this.minPolarAngle = clamp(options.minPolarAngle ?? 0.05, 0.001, Math.PI - 0.001);
    this.maxPolarAngle = clamp(
      options.maxPolarAngle ?? Math.PI - 0.05,
      this.minPolarAngle,
      Math.PI - 0.001,
    );
    this.rotateSpeed = Math.max(0.001, options.rotateSpeed ?? 1);
    this.zoomSpeed = Math.max(0.001, options.zoomSpeed ?? 1);
    this.panSpeed = Math.max(0.001, options.panSpeed ?? 1);
    this.autoRotate = options.autoRotate === true;
    this.autoRotateSpeed = options.autoRotateSpeed ?? 8;

    const offset = this.camera.position.clone().sub(this.target);
    if (offset.lengthSq() < EPSILON) offset.set(0, 0, 1);
    this._spherical.setFromVector3(offset);
    this._spherical.makeSafe();
    this._spherical.radius = clamp(this._spherical.radius, this.minDistance, this.maxDistance);
    this._spherical.phi = clamp(this._spherical.phi, this.minPolarAngle, this.maxPolarAngle);
    this._desired.copy(this._spherical);
    this._appliedTarget.copy(this.target);
    this._applyCamera();

    this._initialPosition.copy(this.camera.position);
    this._initialQuaternion.copy(this.camera.quaternion);
    this._initialTarget.copy(this.target);
    this._initialSpherical.copy(this._spherical);

    this._previousTouchAction = domElement.style.touchAction;
    domElement.style.touchAction = 'none';
    domElement.addEventListener('pointerdown', this._onPointerDown);
    domElement.addEventListener('pointermove', this._onPointerMove);
    domElement.addEventListener('pointerup', this._onPointerUp);
    domElement.addEventListener('pointercancel', this._onPointerUp);
    domElement.addEventListener('lostpointercapture', this._onLostPointerCapture);
    domElement.addEventListener('wheel', this._onWheel, { passive: false });
    domElement.addEventListener('contextmenu', this._onContextMenu);
  }

  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    this._enabled = value;
    if (!value && this._pointers.size > 0) this._endInteraction();
  }

  get interacting(): boolean {
    return this._interacting;
  }

  onChange(listener: () => void): () => void {
    return this._events.on('change', listener);
  }

  onStart(listener: () => void): () => void {
    return this._events.on('start', listener);
  }

  onEnd(listener: () => void): () => void {
    return this._events.on('end', listener);
  }

  /** Restores the camera and target captured at construction time. */
  reset(): void {
    this.target.copy(this._initialTarget);
    this._appliedTarget.copy(this._initialTarget);
    this._spherical.copy(this._initialSpherical);
    this._desired.copy(this._initialSpherical);
    this.camera.position.copy(this._initialPosition);
    this.camera.quaternion.copy(this._initialQuaternion);
    this.camera.updateMatrixWorld();
    this._notifyChange();
  }

  /**
   * Moves the camera towards the desired orientation. Call once per rendered
   * frame, before rendering.
   * @returns `true` when the camera changed.
   */
  update(deltaSeconds = 1 / 60): boolean {
    if (this._disposed || !this.enabled) return false;
    const dt = clamp(deltaSeconds, 0.001, 0.1);
    let changed = this._syncTarget();

    if (this.autoRotate && this._pointers.size === 0) {
      this._desired.theta -= MathUtils.degToRad(this.autoRotateSpeed) * dt;
    }

    this._clampDesired();
    const thetaDelta = this._desired.theta - this._spherical.theta;
    const phiDelta = this._desired.phi - this._spherical.phi;
    const radiusDelta = this._desired.radius - this._spherical.radius;
    const moving =
      Math.abs(thetaDelta) > EPSILON ||
      Math.abs(phiDelta) > EPSILON ||
      Math.abs(radiusDelta) > 1e-4;

    if (!moving) {
      if (changed) this._notifyChange();
      return changed;
    }

    if (this.enableDamping) {
      const alpha = 1 - Math.pow(1 - clamp(this.dampingFactor, 0.01, 1), dt * 60);
      this._spherical.theta += thetaDelta * alpha;
      this._spherical.phi += phiDelta * alpha;
      this._spherical.radius += radiusDelta * alpha;
    } else {
      this._spherical.copy(this._desired);
    }

    if (
      Math.abs(this._desired.theta - this._spherical.theta) < 1e-4 &&
      Math.abs(this._desired.phi - this._spherical.phi) < 1e-4 &&
      Math.abs(this._desired.radius - this._spherical.radius) < 1e-4
    ) {
      this._spherical.copy(this._desired);
    }

    this._spherical.makeSafe();
    this._spherical.phi = clamp(this._spherical.phi, this.minPolarAngle, this.maxPolarAngle);
    this._spherical.radius = clamp(
      this._spherical.radius,
      Math.min(this.minDistance, this.maxDistance),
      Math.max(this.minDistance, this.maxDistance),
    );
    this._applyCamera();
    this._notifyChange();
    return true;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    this.domElement.removeEventListener('pointermove', this._onPointerMove);
    this.domElement.removeEventListener('pointerup', this._onPointerUp);
    this.domElement.removeEventListener('pointercancel', this._onPointerUp);
    this.domElement.removeEventListener('lostpointercapture', this._onLostPointerCapture);
    this.domElement.removeEventListener('wheel', this._onWheel);
    this.domElement.removeEventListener('contextmenu', this._onContextMenu);
    this._releasePointers();
    this.domElement.style.touchAction = this._previousTouchAction;
    this._events.clear();
  }

  private _syncTarget(): boolean {
    if (this.target.equals(this._appliedTarget)) return false;
    this._targetDelta.copy(this.target).sub(this._appliedTarget);
    this.camera.position.add(this._targetDelta);
    this._appliedTarget.copy(this.target);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
    return true;
  }

  private _applyCamera(): void {
    this._offset.setFromSpherical(this._spherical);
    this.camera.position.copy(this.target).add(this._offset);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  private _clampDesired(): void {
    this._desired.phi = clamp(this._desired.phi, this.minPolarAngle, this.maxPolarAngle);
    this._desired.radius = clamp(
      this._desired.radius,
      Math.min(this.minDistance, this.maxDistance),
      Math.max(this.minDistance, this.maxDistance),
    );
  }

  private _rotateBy(dx: number, dy: number): void {
    if (!this.enableRotate) return;
    const height = Math.max(1, this.domElement.clientHeight);
    this._desired.theta -= (TWO_PI * dx * this.rotateSpeed) / height;
    this._desired.phi -= (TWO_PI * dy * this.rotateSpeed) / height;
    this._clampDesired();
    this.update(1 / 60);
  }

  private _dollyBy(factor: number): void {
    if (!this.enableZoom) return;
    this._desired.radius = clamp(
      this._desired.radius * factor,
      Math.min(this.minDistance, this.maxDistance),
      Math.max(this.minDistance, this.maxDistance),
    );
  }

  private _panBy(dx: number, dy: number): void {
    if (!this.enablePan) return;
    const height = Math.max(1, this.domElement.clientHeight);
    const distance = this.camera.position.distanceTo(this.target);
    const worldHeight =
      (2 * Math.tan(MathUtils.degToRad(this.camera.fov) / 2) * distance) /
      Math.max(0.0001, this.camera.zoom);
    const scale = (worldHeight / height) * this.panSpeed;
    this._right.setFromMatrixColumn(this.camera.matrixWorld, 0);
    this._up.setFromMatrixColumn(this.camera.matrixWorld, 1);
    this._move
      .copy(this._right)
      .multiplyScalar(-dx * scale)
      .addScaledVector(this._up, dy * scale);
    this.target.add(this._move);
    this.camera.position.add(this._move);
    this._appliedTarget.copy(this.target);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
    this._notifyChange();
  }

  private _handlePointerDown(event: PointerEvent): void {
    if (!this.enabled || this._disposed) return;
    if (event.pointerType === 'mouse' && event.button > 2) return;
    try {
      this.domElement.setPointerCapture?.(event.pointerId);
    } catch {
      // Pointer capture can fail when the element is detached; interaction
      // still works while the pointer stays over the canvas.
    }
    this._pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      button: event.button,
    });

    if (!this._interacting) {
      this._interacting = true;
      this._events.emit('start', undefined);
    }

    if (this._pointers.size === 1) {
      this._mode =
        event.button === 0 && !event.shiftKey && this.enableRotate ? 'rotate' : 'pan';
    } else {
      this._mode = 'pan';
      this._resetGestureBaseline();
    }
    event.preventDefault();
  }

  private _handlePointerMove(event: PointerEvent): void {
    const record = this._pointers.get(event.pointerId);
    if (!record || !this.enabled) return;
    const dx = event.clientX - record.x;
    const dy = event.clientY - record.y;
    record.x = event.clientX;
    record.y = event.clientY;
    if (dx === 0 && dy === 0) return;

    if (this._pointers.size >= 2) {
      const centerX = this._centerX();
      const centerY = this._centerY();
      const distance = this._pinchDistance();
      if (this._lastPinchDistance > 0) {
        this._panBy(centerX - this._lastCenterX, centerY - this._lastCenterY);
        if (this.enableZoom) this._dollyBy(this._lastPinchDistance / Math.max(1, distance));
        this.update(1 / 60);
      }
      this._lastCenterX = centerX;
      this._lastCenterY = centerY;
      this._lastPinchDistance = distance;
    } else if (this._mode === 'pan') {
      this._panBy(dx, dy);
    } else {
      this._rotateBy(dx, dy);
    }
    event.preventDefault();
  }

  private _handlePointerUp(event: PointerEvent): void {
    if (!this._pointers.has(event.pointerId)) return;
    this._pointers.delete(event.pointerId);
    this._safeReleasePointer(event.pointerId);

    if (this._pointers.size === 0) {
      this._endInteraction();
    } else {
      this._resetGestureBaseline();
      const only = this._pointers.values().next().value as PointerRecord | undefined;
      this._mode = only?.button === 0 && this.enableRotate ? 'rotate' : 'pan';
    }
  }

  private _handleLostPointerCapture(event: PointerEvent): void {
    if (!this._pointers.has(event.pointerId)) return;
    this._pointers.delete(event.pointerId);
    if (this._pointers.size === 0) {
      this._endInteraction();
    } else {
      this._resetGestureBaseline();
    }
  }

  private _handleWheel(event: WheelEvent): void {
    if (!this.enabled || !this.enableZoom) return;
    event.preventDefault();
    const unit =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.domElement.clientHeight : 1;
    const delta = event.deltaY * unit;
    this._dollyBy(Math.exp(delta * 0.0012 * this.zoomSpeed));
    this.update(1 / 60);
  }

  private _resetGestureBaseline(): void {
    this._lastCenterX = this._centerX();
    this._lastCenterY = this._centerY();
    this._lastPinchDistance = this._pinchDistance();
  }

  private _centerX(): number {
    let total = 0;
    for (const pointer of this._pointers.values()) total += pointer.x;
    return this._pointers.size > 0 ? total / this._pointers.size : 0;
  }

  private _centerY(): number {
    let total = 0;
    for (const pointer of this._pointers.values()) total += pointer.y;
    return this._pointers.size > 0 ? total / this._pointers.size : 0;
  }

  private _pinchDistance(): number {
    const pointers = [...this._pointers.values()];
    if (pointers.length < 2) return 0;
    return Math.hypot(pointers[0].x - pointers[1].x, pointers[0].y - pointers[1].y);
  }

  private _endInteraction(): void {
    this._releasePointers();
    this._mode = 'none';
    this._lastPinchDistance = 0;
    if (this._interacting) {
      this._interacting = false;
      this._events.emit('end', undefined);
    }
  }

  private _releasePointers(): void {
    for (const pointerId of this._pointers.keys()) {
      this._safeReleasePointer(pointerId);
    }
    this._pointers.clear();
  }

  private _safeReleasePointer(pointerId: number): void {
    try {
      if (this.domElement.hasPointerCapture?.(pointerId)) {
        this.domElement.releasePointerCapture(pointerId);
      }
    } catch {
      // The pointer may already have been released by the browser.
    }
  }

  private _notifyChange(): void {
    this._events.emit('change', undefined);
  }
}
