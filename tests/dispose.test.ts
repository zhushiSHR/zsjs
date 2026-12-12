import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, DataTexture, Mesh, MeshBasicMaterial, Scene } from 'three';
import { disposeScene } from '../src/index.js';

test('disposeScene releases unique geometry, material and texture resources', () => {
  const scene = new Scene();
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  const sharedMaterial = new MeshBasicMaterial();
  const texture = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  material.map = texture;
  const meshA = new Mesh(geometry, material);
  const meshB = new Mesh(geometry, sharedMaterial);
  scene.add(meshA, meshB);
  scene.background = texture;

  let geometryDisposals = 0;
  let materialDisposals = 0;
  let textureDisposals = 0;
  geometry.addEventListener('dispose', () => geometryDisposals++);
  material.addEventListener('dispose', () => materialDisposals++);
  sharedMaterial.addEventListener('dispose', () => materialDisposals++);
  texture.addEventListener('dispose', () => textureDisposals++);

  disposeScene(scene);
  assert.equal(geometryDisposals, 1);
  assert.equal(materialDisposals, 2);
  assert.equal(textureDisposals, 1, 'same texture used twice is disposed once');
});

test('disposeScene can keep shared materials and geometry', () => {
  const scene = new Scene();
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  scene.add(new Mesh(geometry, material));
  let geometryDisposals = 0;
  let materialDisposals = 0;
  geometry.addEventListener('dispose', () => geometryDisposals++);
  material.addEventListener('dispose', () => materialDisposals++);

  disposeScene(scene, { geometries: false, materials: false });
  assert.equal(geometryDisposals, 0);
  assert.equal(materialDisposals, 0);

  disposeScene(scene);
  assert.equal(geometryDisposals, 1);
  assert.equal(materialDisposals, 1);
});
