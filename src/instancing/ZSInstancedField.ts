import {
  Color,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Sphere,
  StaticDrawUsage,
  Vector3,
  type BufferGeometry,
  type ColorRepresentation,
  type Material,
} from 'three';

export interface ZSInstancedFieldOptions {
  geometry: BufferGeometry;
  material: Material | Material[];
  /** Hard upper bound of instances. */
  capacity: number;
  /** Instances per internally culled draw chunk. Default: 512. */
  chunkSize?: number;
  /** Use dynamic draw buffers when instance data changes often. */
  dynamic?: boolean;
  frustumCulled?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  renderOrder?: number;
  name?: string;
}

export interface ZSVector3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const UP = new Vector3(0, 1, 0);

/**
 * A chunked instanced field.
 *
 * Large populations are split into `chunkSize` chunks so the GPU can still
 * frustum-cull broad groups of instances. Keep writes spatially coherent (for
 * example tile by tile) to make each chunk's bounds tight. Data is uploaded and
 * bounds are recomputed only in `commit()`, so setup can touch thousands of
 * instances without redundant GPU traffic.
 *
 * Geometry and material are never disposed by this class: they may be shared.
 */
export class ZSInstancedField extends Group {
  readonly geometry: BufferGeometry;
  readonly material: Material | Material[];
  readonly capacity: number;
  readonly chunkSize: number;
  readonly chunkTotal: number;
  readonly dynamic: boolean;
  override readonly frustumCulled: boolean;

  private readonly _chunks: Array<InstancedMesh | null>;
  private readonly _dirtyData = new Set<number>();
  private readonly _dirtyColors = new Set<number>();
  private readonly _dirtyBounds = new Set<number>();
  private readonly _matrix = new Matrix4();
  private readonly _quaternion = new Quaternion();
  private readonly _position = new Vector3();
  private readonly _scale = new Vector3();
  private readonly _color = new Color();

  private _count = 0;
  private _allocated = 0;
  private _countDirty = false;
  private _allBoundsDirty = false;
  private _needsCommit = false;
  private _disposed = false;

  constructor(options: ZSInstancedFieldOptions) {
    super();
    if (!Number.isInteger(options.capacity) || options.capacity < 0) {
      throw new Error('[ZSjs] ZSInstancedField capacity must be a non-negative integer.');
    }
    const chunkSize = Math.floor(options.chunkSize ?? 512);
    if (!Number.isFinite(chunkSize) || chunkSize < 1) {
      throw new Error('[ZSjs] ZSInstancedField chunkSize must be at least 1.');
    }

    this.geometry = options.geometry;
    this.material = options.material;
    this.capacity = options.capacity;
    this.chunkSize = chunkSize;
    this.chunkTotal = Math.ceil(options.capacity / chunkSize);
    this.dynamic = options.dynamic === true;
    this.frustumCulled = options.frustumCulled !== false;
    this.name = options.name ?? 'ZSInstancedField';
    this.castShadow = options.castShadow === true;
    this.receiveShadow = options.receiveShadow === true;
    this.renderOrder = options.renderOrder ?? 0;
    this._chunks = new Array<InstancedMesh | null>(this.chunkTotal).fill(null);
  }

  override get count(): number {
    return this._count;
  }

  get allocatedChunks(): number {
    return this._allocated;
  }

  get needsCommit(): boolean {
    return this._needsCommit;
  }

  get disposed(): boolean {
    return this._disposed;
  }

  setCount(count: number): this {
    this._assertAlive();
    if (!Number.isFinite(count)) throw new Error('[ZSjs] Instance count must be a number.');
    const next = Math.max(0, Math.min(this.capacity, Math.floor(count)));
    if (next === this._count) return this;
    this._count = next;
    this._countDirty = true;
    this._allBoundsDirty = true;
    this._needsCommit = true;
    return this;
  }

  /**
   * Appends one instance at the current count and returns its index.
   * Call `commit()` once after a batch of writes.
   */
  addInstance(matrix: Matrix4, color?: ColorRepresentation): number {
    this._assertAlive();
    if (this._count >= this.capacity) {
      throw new RangeError(`[ZSjs] ZSInstancedField capacity ${this.capacity} exceeded.`);
    }
    const index = this._count;
    this._writeMatrix(index, matrix);
    if (color !== undefined) this._writeColor(index, color);
    this._count++;
    this._countDirty = true;
    this._allBoundsDirty = true;
    this._needsCommit = true;
    return index;
  }

  setMatrixAt(index: number, matrix: Matrix4): this {
    this._assertIndex(index);
    this._writeMatrix(index, matrix);
    this._needsCommit = true;
    return this;
  }

  /**
   * Convenience transform for common static content. Rotation is around Y only;
   * use `setMatrixAt` for full quaternions.
   */
  setTransformAt(
    index: number,
    position: ZSVector3Like,
    scale: number | ZSVector3Like = 1,
    rotationY = 0,
  ): this {
    this._assertIndex(index);
    this._position.set(position.x, position.y, position.z);
    if (typeof scale === 'number') this._scale.setScalar(scale);
    else this._scale.set(scale.x, scale.y, scale.z);
    this._quaternion.setFromAxisAngle(UP, rotationY);
    this._matrix.compose(this._position, this._quaternion, this._scale);
    this._writeMatrix(index, this._matrix);
    this._needsCommit = true;
    return this;
  }

  setColorAt(index: number, color: ColorRepresentation): this {
    this._assertIndex(index);
    this._writeColor(index, color);
    this._needsCommit = true;
    return this;
  }

  getMatrixAt(index: number, target: Matrix4): Matrix4 {
    this._assertIndex(index);
    const chunk = this._chunks[Math.floor(index / this.chunkSize)];
    if (!chunk) return target.identity();
    return target.fromArray(
      chunk.instanceMatrix.array as Float32Array,
      (index % this.chunkSize) * 16,
    );
  }

  /**
   * Uploads dirty instance buffers, updates chunk draw counts and recomputes
   * only the bounding spheres needed by the frustum culler.
   */
  commit(): this {
    if (this._disposed || !this._needsCommit) return this;

    for (let chunkIndex = 0; chunkIndex < this.chunkTotal; chunkIndex++) {
      const mesh = this._chunks[chunkIndex];
      if (!mesh) continue;

      const localCount = Math.max(
        0,
        Math.min(this.chunkSize, this._count - chunkIndex * this.chunkSize),
      );
      if (this._countDirty || mesh.count !== localCount) mesh.count = localCount;
      mesh.visible = localCount > 0;

      if (this._dirtyData.has(chunkIndex)) {
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (this._dirtyColors.has(chunkIndex) && mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
      if (localCount > 0 && (this._allBoundsDirty || this._dirtyBounds.has(chunkIndex))) {
        mesh.computeBoundingSphere();
      }
    }

    this._dirtyData.clear();
    this._dirtyColors.clear();
    this._dirtyBounds.clear();
    this._countDirty = false;
    this._allBoundsDirty = false;
    this._needsCommit = false;
    return this;
  }

  override dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    for (const mesh of this._chunks) {
      if (!mesh) continue;
      mesh.dispose();
      mesh.removeFromParent();
    }
    this._chunks.fill(null);
    this._allocated = 0;
    this.clear();
    this._dirtyData.clear();
    this._dirtyColors.clear();
    this._dirtyBounds.clear();
  }

  private _ensureChunk(index: number): InstancedMesh {
    const chunkIndex = Math.floor(index / this.chunkSize);
    const existing = this._chunks[chunkIndex];
    if (existing) return existing;

    const mesh = new InstancedMesh(this.geometry, this.material, this.chunkSize);
    mesh.name = `${this.name}:${chunkIndex}`;
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = this.frustumCulled;
    mesh.castShadow = this.castShadow;
    mesh.receiveShadow = this.receiveShadow;
    mesh.renderOrder = this.renderOrder;
    mesh.matrixAutoUpdate = false;
    mesh.boundingSphere = new Sphere();
    mesh.boundingSphere.makeEmpty();
    mesh.instanceMatrix.setUsage(this.dynamic ? DynamicDrawUsage : StaticDrawUsage);
    this._chunks[chunkIndex] = mesh;
    this._allocated++;
    this.add(mesh);
    return mesh;
  }

  private _writeMatrix(index: number, matrix: Matrix4): void {
    const mesh = this._ensureChunk(index);
    matrix.toArray(
      mesh.instanceMatrix.array as Float32Array,
      (index % this.chunkSize) * 16,
    );
    const chunkIndex = Math.floor(index / this.chunkSize);
    this._dirtyData.add(chunkIndex);
    this._dirtyBounds.add(chunkIndex);
  }

  private _writeColor(index: number, color: ColorRepresentation): void {
    const mesh = this._ensureChunk(index);
    if (!mesh.instanceColor) {
      const attribute = new InstancedBufferAttribute(
        new Float32Array(this.chunkSize * 3).fill(1),
        3,
      );
      attribute.setUsage(this.dynamic ? DynamicDrawUsage : StaticDrawUsage);
      mesh.instanceColor = attribute;
    }
    this._color.set(color).toArray(
      mesh.instanceColor.array as Float32Array,
      (index % this.chunkSize) * 3,
    );
    this._dirtyColors.add(Math.floor(index / this.chunkSize));
  }

  private _assertIndex(index: number): void {
    this._assertAlive();
    if (!Number.isInteger(index) || index < 0 || index >= this.capacity) {
      throw new RangeError(
        `[ZSjs] Instance index ${index} outside [0, ${this.capacity - 1}].`,
      );
    }
  }

  private _assertAlive(): void {
    if (this._disposed) throw new Error('[ZSjs] ZSInstancedField has been disposed.');
  }
}
