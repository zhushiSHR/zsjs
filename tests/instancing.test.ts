import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial, Vector3 } from 'three';
import { ZSInstancedField } from '../src/index.js';

function distance(a: Vector3, b: Vector3): number {
  return a.distanceTo(b);
}

test('instanced field chunks, culls and batches transforms', () => {
  const geometry = new BoxGeometry(1, 1, 1);
  const material = new MeshBasicMaterial();
  const field = new ZSInstancedField({
    geometry,
    material,
    capacity: 5,
    chunkSize: 2,
    name: 'test-field',
  });
  assert.ok(field instanceof Group);
  assert.equal(field.count, 0);

  field.setTransformAt(0, { x: 1, y: 0, z: 0 }, 1);
  field.setTransformAt(1, { x: 2, y: 0, z: 0 }, 1);
  field.setTransformAt(2, { x: 10, y: 0, z: 0 }, 1);
  field.setCount(3).commit();

  assert.equal(field.count, 3);
  assert.equal(field.children.length, 2);
  assert.equal(field.allocatedChunks, 2);
  const first = field.children[0];
  const second = field.children[1];
  assert.ok(first instanceof InstancedMesh);
  assert.ok(second instanceof InstancedMesh);
  assert.equal(first.count, 2);
  assert.equal(second.count, 1);
  assert.equal(first.visible, true);
  assert.equal(second.visible, true);
  assert.ok(first.boundingSphere && !first.boundingSphere.isEmpty());

  const matrix = new Matrix4();
  field.getMatrixAt(2, matrix);
  assert.equal(matrix.elements[12], 10);

  field.setCount(1).commit();
  assert.equal(first.count, 1);
  assert.equal(second.count, 0);
  assert.equal(second.visible, false);
  assert.equal(field.children.length, 2, 'allocated chunks are reused');

  field.setColorAt(0, 0xff0000).commit();
  assert.ok(first.instanceColor);
  assert.equal(first.instanceColor?.array[0], 1);
  assert.equal(first.instanceColor?.array[1], 0);

  field.dispose();
  assert.equal(field.children.length, 0);
  assert.equal(field.disposed, true);
  assert.throws(() => field.setCount(1), /disposed/);
  geometry.dispose();
  material.dispose();
});

test('instanced field appends and computes tight bounds per chunk', () => {
  const geometry = new BoxGeometry(1, 1, 1);
  const material = new MeshBasicMaterial();
  const field = new ZSInstancedField({
    geometry,
    material,
    capacity: 8,
    chunkSize: 4,
  });
  const matrix = new Matrix4();
  for (let i = 0; i < 8; i++) {
    matrix.makeTranslation(i * 10, 0, 0);
    const index = field.addInstance(matrix, i % 2 === 0 ? 0x00ffff : 0xffaa00);
    assert.equal(index, i);
  }
  field.commit();
  assert.equal(field.count, 8);
  assert.equal(field.children.length, 2);

  const first = field.children[0];
  const second = field.children[1];
  assert.ok(first instanceof InstancedMesh);
  assert.ok(second instanceof InstancedMesh);
  assert.ok(first.boundingSphere && second.boundingSphere);
  assert.ok(
    distance(first.boundingSphere.center, new Vector3(15, 0, 0)) < 20,
    'first chunk stays on the left side of the field',
  );
  assert.ok(first.boundingSphere.center.x < second.boundingSphere.center.x);

  assert.throws(() => field.setMatrixAt(99, matrix), /outside/);
  assert.throws(() => field.addInstance(matrix), /capacity/);

  field.dispose();
  geometry.dispose();
  material.dispose();
});
