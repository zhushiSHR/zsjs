import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  FogExp2,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  OctahedronGeometry,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Points,
  Quaternion,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  UniformsLib,
  UniformsUtils,
  Vector3,
} from 'three';
import {
  ZSInstancedField,
  disposeScene,
  type ZSViewer,
} from '../src/index.js';

const UP = new Vector3(0, 1, 0);
const GRID = 79;
const SPACING = 1.9;
const CITY_RADIUS = 60;
const PLAZA_RADIUS = 17.5;
const CHUNK_SIZE = 384;

interface Building {
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  rotation: number;
  color: number;
  capColor: number;
  antennaHeight: number;
  podiumHeight: number;
  podiumPad: number;
  tile: number;
}

export interface ZSDemoSceneInfo {
  readonly buildingCount: number;
  readonly instanceCount: number;
  readonly antennaCount: number;
  readonly chunkCount: number;
}

export interface ZSDemoScene {
  readonly info: ZSDemoSceneInfo;
  update(deltaSeconds: number): void;
  dispose(): void;
}

const GROUND_VERTEX = /* glsl */ `
  varying vec3 vWorldPosition;
  #include <fog_pars_vertex>

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    vec4 mvPosition = viewMatrix * worldPosition;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const GROUND_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uBase;
  uniform vec3 uLine;
  uniform vec3 uAccent;
  varying vec3 vWorldPosition;
  #include <fog_pars_fragment>

  float gridLine(vec2 point, float scale) {
    vec2 coord = point / scale;
    vec2 grid = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
    return 1.0 - min(min(grid.x, grid.y), 1.0);
  }

  void main() {
    float distanceToCenter = length(vWorldPosition.xz);
    float fade = 1.0 - smoothstep(44.0, 132.0, distanceToCenter);
    float fine = gridLine(vWorldPosition.xz, 3.8) * 0.24;
    float avenue = gridLine(vWorldPosition.xz, 19.0) * 0.9;
    vec3 color = uBase;
    color += uLine * (fine + avenue) * fade;

    float pulsePosition = mod(distanceToCenter - uTime * 6.0, 46.0);
    float pulse = exp(-pulsePosition * pulsePosition * 0.055);
    color += uAccent * pulse * 0.12 * fade;

    float plaza = exp(-distanceToCenter * 0.045);
    color += uAccent * plaza * 0.12;

    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

const SHARD_VERTEX = /* glsl */ `
  varying vec3 vNormalView;
  varying vec3 vViewDirection;
  varying vec3 vObjectPosition;

  void main() {
    vObjectPosition = position;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDirection = -mvPosition.xyz;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const SHARD_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCoreColor;
  uniform vec3 uHotColor;
  varying vec3 vNormalView;
  varying vec3 vViewDirection;
  varying vec3 vObjectPosition;

  void main() {
    vec3 normalValue = normalize(vNormalView);
    vec3 viewValue = normalize(vViewDirection);
    float fresnel = pow(1.0 - abs(dot(normalValue, viewValue)), 2.4);
    float band = smoothstep(0.4, 0.5, abs(fract(vObjectPosition.y * 0.8 - uTime * 0.24) - 0.5));
    vec3 color = mix(uCoreColor, uHotColor, clamp(fresnel * 1.35 + band * 0.1, 0.0, 1.0));
    float alpha = 0.08 + fresnel * 0.72 + band * 0.04;
    gl_FragColor = vec4(color * (0.65 + fresnel * 1.65), alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const BEAM_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BEAM_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uColor;
  varying vec2 vUv;

  void main() {
    float verticalFade = smoothstep(0.0, 0.16, vUv.y) * (1.0 - smoothstep(0.68, 1.0, vUv.y));
    float flow = 0.5 + 0.5 * sin(vUv.y * 42.0 - uTime * 3.2);
    float side = 0.55 + 0.45 * sin(vUv.x * 12.566);
    float alpha = verticalFade * (0.018 + 0.055 * flow) * side;
    gl_FragColor = vec4(uColor, alpha);
    #include <colorspace_fragment>
  }
`;

const GLOW_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const GLOW_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uColor;
  varying vec2 vUv;

  void main() {
    float radius = length(vUv - 0.5) * 2.0;
    float core = pow(max(0.0, 1.0 - radius), 3.0);
    float ringPattern = smoothstep(0.028, 0.0, abs(fract(radius * 3.2 - uTime * 0.045) - 0.5) - 0.46);
    float angle = atan(vUv.y - 0.5, vUv.x - 0.5);
    float spokes = pow(max(0.0, cos(angle * 12.0)), 26.0);
    float rim = smoothstep(0.84, 0.94, radius) * (1.0 - smoothstep(0.96, 1.0, radius));
    float alpha = core * 0.07 + ringPattern * 0.2 + spokes * (1.0 - radius) * 0.1 + rim * 0.3;
    gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 0.7));
    #include <colorspace_fragment>
  }
`;

const MOTE_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aPhase;
  attribute float aSize;
  attribute vec3 aColor;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    float life = fract((position.y + uTime * (0.8 + aPhase * 1.7)) / 46.0);
    vec3 animated = position;
    animated.y = life * 46.0;
    animated.x += sin(uTime * 0.24 + aPhase * 12.0) * 1.2;
    animated.z += cos(uTime * 0.19 + aPhase * 9.0) * 1.2;

    vec4 mvPosition = modelViewMatrix * vec4(animated, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = clamp(aSize * uPixelRatio * (100.0 / max(1.0, -mvPosition.z)), 1.0, 9.0);
    float fadeByDepth = 1.0 - smoothstep(45.0, 155.0, -mvPosition.z);
    vAlpha = sin(life * 3.14159265) * (0.22 + aPhase * 0.62) * fadeByDepth;
    vColor = aColor;
  }
`;

const MOTE_FRAGMENT = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vec2 centered = gl_PointCoord - 0.5;
    float distanceToCenter = length(centered);
    if (distanceToCenter > 0.5) discard;
    float halo = smoothstep(0.5, 0.05, distanceToCenter);
    gl_FragColor = vec4(vColor, halo * vAlpha);
    #include <colorspace_fragment>
  }
`;

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uGlow;
  varying vec3 vDirection;

  void main() {
    float height = clamp(vDirection.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 color = mix(uHorizon, uZenith, smoothstep(0.46, 0.82, height));
    float horizon = exp(-pow(max(vDirection.y + 0.04, 0.0) * 6.0, 2.0));
    color += uGlow * horizon * 0.24;
    float band = smoothstep(0.09, 0.0, abs(vDirection.y - 0.015));
    color += uGlow * band * 0.08;
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function paletteColor(random: () => number, target: Color): number {
  if (random() < 0.035) {
    target.setHSL(0.075 + random() * 0.035, 0.34, 0.11 + random() * 0.08);
  } else {
    target.setHSL(0.525 + random() * 0.055, 0.16 + random() * 0.3, 0.085 + random() * 0.12);
  }
  return target.getHex();
}

function accentColor(random: () => number, target: Color): number {
  const value = random();
  if (value < 0.7) target.setHSL(0.47, 0.7, 0.43 + random() * 0.13);
  else if (value < 0.87) target.setHSL(0.085, 0.84, 0.47 + random() * 0.12);
  else if (value < 0.95) target.setHSL(0.925, 0.68, 0.5 + random() * 0.1);
  else target.setHSL(0.5, 0.28, 0.58);
  return target.getHex();
}

function createBuildings(): Building[] {
  const random = mulberry32(0x5a17c0de);
  const scratchColor = new Color();
  const buildings: Building[] = [];
  const half = (GRID - 1) / 2;

  for (let gridZ = -half; gridZ <= half; gridZ++) {
    for (let gridX = -half; gridX <= half; gridX++) {
      if (Math.abs(gridX) % 10 === 0 || Math.abs(gridZ) % 10 === 0) continue;
      if (random() < 0.04) continue;

      const x = gridX * SPACING + (random() - 0.5) * 0.55;
      const z = gridZ * SPACING + (random() - 0.5) * 0.55;
      const radius = Math.hypot(x, z);
      if (radius > CITY_RADIUS || radius < PLAZA_RADIUS) continue;
      if (radius > 51 && random() < (radius - 51) / 16) continue;

      const downtown = Math.exp(-Math.pow((radius - 32) / 17, 2));
      const roll = Math.pow(random(), 1.55);
      let height = 1.3 + roll * (4 + 19 * downtown);
      if (radius < 26) height = Math.min(height, 2.8 + (radius - PLAZA_RADIUS) * 0.55);
      if (radius > 46) height *= 0.82;
      if (height > 12 && random() < 0.035) height += 4 + random() * 10;
      height = Math.min(height, 34);

      const width = 0.65 + random() * 0.55 + (height > 14 ? 0.08 : 0);
      const depth = 0.65 + random() * 0.55 + (height > 14 ? 0.08 : 0);
      const rotation = (random() - 0.5) * 0.12;
      const antennaHeight = height > 16 && random() < 0.17 ? 2 + random() * 6.5 : 0;
      const podiumHeight = height > 7 && random() < 0.68 ? 1 + random() * 2.2 : 0;

      buildings.push({
        x,
        z,
        width,
        depth,
        height,
        rotation,
        color: paletteColor(random, scratchColor),
        capColor: accentColor(random, scratchColor),
        antennaHeight,
        podiumHeight,
        podiumPad: 0.22 + random() * 0.4,
        tile:
          Math.floor((x + CITY_RADIUS) / 12) * 100 +
          Math.floor((z + CITY_RADIUS) / 12),
      });
    }
  }

  // A deliberate low ring around the plaza frames the central core.
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * Math.PI * 2;
    const radius = 21.4;
    const height = 2.4 + random() * 3.3;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    buildings.push({
      x,
      z,
      width: 0.62,
      depth: 0.62,
      height,
      rotation: -angle,
      color: paletteColor(random, scratchColor),
      capColor: accentColor(random, scratchColor),
      antennaHeight: 0,
      podiumHeight: 0,
      podiumPad: 0,
      tile:
        Math.floor((x + CITY_RADIUS) / 12) * 100 +
        Math.floor((z + CITY_RADIUS) / 12),
    });
  }

  // Keep each instanced chunk spatially coherent so frustum culling is useful.
  buildings.sort((a, b) => a.tile - b.tile);

  return buildings;
}

function createSkyline(
  buildings: Building[],
  scene: Scene,
): { fields: ZSInstancedField[]; antennaCount: number; podiumCount: number } {
  const towerGeometry = new BoxGeometry(1, 1, 1);
  towerGeometry.translate(0, 0.5, 0);
  const capGeometry = new BoxGeometry(1, 1, 1);
  const antennaGeometry = new BoxGeometry(1, 1, 1);
  antennaGeometry.translate(0, 0.5, 0);

  const towerMaterial = new MeshLambertMaterial({
    color: 0xffffff,
    emissive: 0x040a0d,
    emissiveIntensity: 0.9,
  });
  const capMaterial = new MeshBasicMaterial({ color: 0xffffff });
  const antennaMaterial = new MeshBasicMaterial({ color: 0xffffff });

  const podiumCount = buildings.reduce(
    (count, building) => count + (building.podiumHeight > 0 ? 1 : 0),
    0,
  );
  const towers = new ZSInstancedField({
    geometry: towerGeometry,
    material: towerMaterial,
    capacity: buildings.length + podiumCount,
    chunkSize: CHUNK_SIZE,
    name: 'city:towers',
  });
  const caps = new ZSInstancedField({
    geometry: capGeometry,
    material: capMaterial,
    capacity: buildings.length,
    chunkSize: CHUNK_SIZE,
    name: 'city:caps',
  });
  const antennaCount = buildings.reduce(
    (count, building) => count + (building.antennaHeight > 0 ? 1 : 0),
    0,
  );
  const antennas = new ZSInstancedField({
    geometry: antennaGeometry,
    material: antennaMaterial,
    capacity: Math.max(1, antennaCount),
    chunkSize: 256,
    name: 'city:antennas',
  });

  const matrix = new Matrix4();
  const position = new Vector3();
  const scale = new Vector3();
  const rotation = new Quaternion();

  for (const building of buildings) {
    rotation.setFromAxisAngle(UP, building.rotation);
    position.set(building.x, 0, building.z);
    scale.set(building.width, building.height, building.depth);
    matrix.compose(position, rotation, scale);
    towers.addInstance(matrix, building.color);

    if (building.podiumHeight > 0) {
      scale.set(
        building.width + building.podiumPad,
        building.podiumHeight,
        building.depth + building.podiumPad,
      );
      matrix.compose(position, rotation, scale);
      towers.addInstance(matrix, building.color);
    }

    position.set(building.x, building.height - 0.09, building.z);
    scale.set(building.width * 1.035, 0.18, building.depth * 1.035);
    matrix.compose(position, rotation, scale);
    caps.addInstance(matrix, building.capColor);

    if (building.antennaHeight > 0) {
      position.set(building.x, building.height + 0.03, building.z);
      scale.set(0.045, building.antennaHeight, 0.045);
      matrix.compose(position, rotation, scale);
      antennas.addInstance(matrix, building.capColor);
    }
  }

  towers.commit();
  caps.commit();
  if (antennaCount > 0) antennas.commit();
  scene.add(towers, caps, antennas);

  return { fields: [towers, caps, antennas], antennaCount, podiumCount };
}

export function createDemoScene(viewer: ZSViewer): ZSDemoScene {
  const random = mulberry32(0x2a1c9e);
  const scene = viewer.scene;
  const background = new Color(0x061012);
  scene.background = background;
  scene.fog = new FogExp2(0x061012, 0.0076);

  const skyMaterial = new ShaderMaterial({
    uniforms: {
      uZenith: { value: new Color(0x010304) },
      uHorizon: { value: new Color(0x071517) },
      uGlow: { value: new Color(0x1f5c55) },
    },
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    side: BackSide,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  });
  const sky = new Mesh(new SphereGeometry(270, 32, 16), skyMaterial);
  sky.position.y = 18;
  sky.renderOrder = -100;
  scene.add(sky);

  const camera = viewer.camera as PerspectiveCamera;
  if (camera.isPerspectiveCamera) {
    camera.fov = 41;
    camera.near = 0.5;
    camera.far = 500;
    camera.position.set(55, 50, 72);
    camera.updateProjectionMatrix();
    camera.lookAt(0, 8, 0);
  }

  const hemisphere = new HemisphereLight(0x9ad9e8, 0x040709, 1.7);
  const keyLight = new DirectionalLight(0xc1f0ff, 2.65);
  keyLight.position.set(-36, 78, 24);
  const fillLight = new DirectionalLight(0x4f9cab, 0.9);
  fillLight.position.set(60, 26, 80);
  const coreLight = new PointLight(0x43ffd2, 140, 58, 2);
  coreLight.position.set(0, 18, 0);
  scene.add(hemisphere, keyLight, fillLight, coreLight);

  const buildings = createBuildings();
  const { fields, antennaCount, podiumCount } = createSkyline(buildings, scene);

  const daisMaterial = new MeshLambertMaterial({
    color: 0x071011,
    emissive: 0x03110f,
    emissiveIntensity: 1.1,
  });
  const dais = new Mesh(new CylinderGeometry(19.4, 20.2, 0.4, 72, 1), daisMaterial);
  dais.position.y = 0.17;
  dais.name = 'plaza-dais';
  scene.add(dais);

  const groundMaterial = new ShaderMaterial({
    uniforms: UniformsUtils.merge([
      UniformsLib.fog,
      {
        uTime: { value: 0 },
        uBase: { value: new Color(0x071012) },
        uLine: { value: new Color(0x286b6f) },
        uAccent: { value: new Color(0x5dffe0) },
      },
    ]),
    vertexShader: GROUND_VERTEX,
    fragmentShader: GROUND_FRAGMENT,
    fog: true,
  });
  const ground = new Mesh(new PlaneGeometry(2000, 2000), groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.06;
  ground.name = 'ground';
  scene.add(ground);

  const glowMaterial = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new Color(0x45ffd9) },
    },
    vertexShader: GLOW_VERTEX,
    fragmentShader: GLOW_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    toneMapped: false,
  });
  const glowDisc = new Mesh(new CircleGeometry(20.4, 64), glowMaterial);
  glowDisc.rotation.x = -Math.PI / 2;
  glowDisc.position.y = 0.44;
  glowDisc.renderOrder = 2;
  scene.add(glowDisc);

  const ringGroup = new Group();
  ringGroup.position.y = 0;
  const ringMaterialColors = [0x5dffe0, 0xffb86b, 0xff6f9d];
  const ringRadii = [10, 13.2, 16.4];
  const ringPivots: Group[] = [];
  for (let index = 0; index < 3; index++) {
    const pivot = new Group();
    pivot.position.y = 11 + index * 3;
    pivot.rotation.y = index * 0.7;
    pivot.rotation.z = (index - 1) * 0.16;
    const material = new MeshBasicMaterial({
      color: ringMaterialColors[index],
      transparent: true,
      opacity: 0.62 - index * 0.08,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    material.toneMapped = false;
    const ring = new Mesh(new TorusGeometry(ringRadii[index], 0.032 + index * 0.007, 5, 144), material);
    ring.rotation.x = Math.PI / 2 + (index - 1) * 0.17;
    ring.rotation.y = (index - 1) * 0.12;
    pivot.add(ring);
    ringGroup.add(pivot);
    ringPivots.push(pivot);
  }
  scene.add(ringGroup);

  const shardMaterial = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uCoreColor: { value: new Color(0x073f3b) },
      uHotColor: { value: new Color(0x75ffe6) },
    },
    vertexShader: SHARD_VERTEX,
    fragmentShader: SHARD_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    toneMapped: false,
  });
  const shardGeometry = new OctahedronGeometry(4.4, 0);
  const shard = new Mesh(shardGeometry, shardMaterial);
  shard.position.y = 22;
  shard.scale.set(0.94, 2.35, 0.94);
  shard.renderOrder = 4;
  scene.add(shard);

  const shellMaterial = new MeshBasicMaterial({
    color: 0x7dffe6,
    wireframe: true,
    transparent: true,
    opacity: 0.1,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  shellMaterial.toneMapped = false;
  const shell = new Mesh(new OctahedronGeometry(4.7, 0), shellMaterial);
  shell.position.y = 22;
  shell.scale.set(0.94, 2.35, 0.94);
  shell.renderOrder = 5;
  scene.add(shell);

  const innerGeometry = new OctahedronGeometry(1.1, 0);
  const innerMaterial = new MeshBasicMaterial({
    color: 0xd4fff7,
    transparent: true,
    opacity: 0.86,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  innerMaterial.toneMapped = false;
  const innerShard = new Mesh(innerGeometry, innerMaterial);
  innerShard.position.y = 22;
  innerShard.scale.set(0.7, 3.4, 0.7);
  innerShard.renderOrder = 5;
  scene.add(innerShard);

  const beamMaterial = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new Color(0x4effd8) },
    },
    vertexShader: BEAM_VERTEX,
    fragmentShader: BEAM_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    toneMapped: false,
  });
  const beam = new Mesh(new CylinderGeometry(4.8, 1.2, 64, 28, 1, true), beamMaterial);
  beam.position.y = 32;
  beam.renderOrder = 3;
  scene.add(beam);

  const floorRingMaterial = new MeshBasicMaterial({
    color: 0x45e7cd,
    transparent: true,
    opacity: 0.38,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  floorRingMaterial.toneMapped = false;
  for (const radius of [7.8, 12.4, 18.7, 20.2]) {
    const ring = new Mesh(new TorusGeometry(radius, 0.022, 4, 144), floorRingMaterial);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.48;
    scene.add(ring);
  }

  const linePoints: number[] = [];
  const avenueStep = SPACING * 10;
  for (let avenue = -3; avenue <= 3; avenue++) {
    const coordinate = avenue * avenueStep;
    for (const direction of [-1, 1]) {
      const start = 20.4 * direction;
      const end = (CITY_RADIUS + 9) * direction;
      linePoints.push(coordinate, 0.055, start, coordinate, 0.055, end);
      linePoints.push(start, 0.055, coordinate, end, 0.055, coordinate);
    }
  }
  for (let spoke = 0; spoke < 12; spoke++) {
    const angle = (spoke / 12) * Math.PI * 2;
    linePoints.push(
      Math.cos(angle) * 5.4,
      0.46,
      Math.sin(angle) * 5.4,
      Math.cos(angle) * 20,
      0.46,
      Math.sin(angle) * 20,
    );
  }
  const lineGeometry = new BufferGeometry();
  lineGeometry.setAttribute('position', new BufferAttribute(new Float32Array(linePoints), 3));
  const lineMaterial = new LineBasicMaterial({
    color: 0x46dfc9,
    transparent: true,
    opacity: 0.26,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  lineMaterial.toneMapped = false;
  const guideLines = new LineSegments(lineGeometry, lineMaterial);
  guideLines.renderOrder = 1;
  scene.add(guideLines);

  const moteCount = 2100;
  const positions = new Float32Array(moteCount * 3);
  const phases = new Float32Array(moteCount);
  const sizes = new Float32Array(moteCount);
  const colors = new Float32Array(moteCount * 3);
  const color = new Color();
  for (let i = 0; i < moteCount; i++) {
    const radius = 7 + Math.pow(random(), 0.62) * 76;
    const angle = random() * Math.PI * 2;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = random() * 46;
    positions[i * 3 + 2] = Math.sin(angle) * radius;
    phases[i] = random();
    sizes[i] = 1.2 + random() * 2.8;
    if (random() < 0.72) color.setHSL(0.47, 0.8, 0.62);
    else color.setHSL(0.085, 0.9, 0.67);
    color.toArray(colors, i * 3);
  }
  const moteGeometry = new BufferGeometry();
  moteGeometry.setAttribute('position', new BufferAttribute(positions, 3));
  moteGeometry.setAttribute('aPhase', new BufferAttribute(phases, 1));
  moteGeometry.setAttribute('aSize', new BufferAttribute(sizes, 1));
  moteGeometry.setAttribute('aColor', new BufferAttribute(colors, 3));
  moteGeometry.computeBoundingSphere();
  const moteMaterial = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
    },    vertexShader: MOTE_VERTEX,
    fragmentShader: MOTE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    toneMapped: false,
  });
  const motes = new Points(moteGeometry, moteMaterial);
  motes.frustumCulled = false;
  motes.renderOrder = 6;
  scene.add(motes);

  let elapsed = 0;
  let disposed = false;
  const info: ZSDemoSceneInfo = {
    buildingCount: buildings.length,
    instanceCount: buildings.length + podiumCount + buildings.length + antennaCount,
    antennaCount,
    chunkCount: fields.reduce((total, field) => total + field.allocatedChunks, 0),
  };

  console.info(
    `[ZSjs demo] ${info.buildingCount.toLocaleString()} buildings, ` +
      `${info.instanceCount.toLocaleString()} instances, ` +
      `${info.chunkCount} instanced draw chunks`,
  );

  return {
    info,
    update(deltaSeconds: number): void {
      if (disposed) return;
      elapsed += Math.min(deltaSeconds, 0.05);
      groundMaterial.uniforms.uTime.value = elapsed;
      glowMaterial.uniforms.uTime.value = elapsed;
      beamMaterial.uniforms.uTime.value = elapsed;
      shardMaterial.uniforms.uTime.value = elapsed;
      moteMaterial.uniforms.uTime.value = elapsed;
      moteMaterial.uniforms.uPixelRatio.value = viewer.renderer.getPixelRatio();

      shard.rotation.y = elapsed * 0.17;
      shard.rotation.x = Math.sin(elapsed * 0.33) * 0.08;
      shard.position.y = 22 + Math.sin(elapsed * 0.55) * 0.35;
      shell.rotation.y = -elapsed * 0.11;
      shell.position.y = shard.position.y;
      innerShard.rotation.y = -elapsed * 0.34;
      innerShard.rotation.z = elapsed * 0.12;
      innerShard.position.y = shard.position.y;

      for (let index = 0; index < ringPivots.length; index++) {
        const pivot = ringPivots[index];
        const direction = index % 2 === 0 ? 1 : -1;
        pivot.rotation.y += deltaSeconds * 0.032 * direction;
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      // Dispose materials and geometries while the instanced meshes are still
      // attached, then release their instanced buffers.
      disposeScene(scene);
      for (const field of fields) field.dispose();
    },
  };
}
