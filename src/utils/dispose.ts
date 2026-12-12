import type {
  BufferGeometry,
  Material,
  Object3D,
  Scene,
  Texture,
  Uniform,
} from 'three';

export interface ZSDisposeOptions {
  geometries?: boolean;
  materials?: boolean;
  textures?: boolean;
}

type MaterialWithUniforms = Material & {
  uniforms?: Record<string, Uniform>;
};

/**
 * Disposes GPU resources owned by an object tree.
 *
 * Shared resources are deduplicated. Callers that share geometry / materials
 * with objects outside this tree should disable the relevant category.
 */
export function disposeScene(root: Object3D, options: ZSDisposeOptions = {}): void {
  const disposeGeometries = options.geometries !== false;
  const disposeMaterials = options.materials !== false;
  const disposeTextures = options.textures !== false;
  if (!disposeGeometries && !disposeMaterials && !disposeTextures) return;

  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();

  root.traverse((object) => {
    const renderable = object as Object3D & {
      geometry?: BufferGeometry;
      material?: Material | Material[];
      isSkinnedMesh?: boolean;
      skeleton?: { dispose?: () => void };
    };
    if (disposeGeometries && renderable.geometry) geometries.add(renderable.geometry);
    if (disposeMaterials && renderable.material) {
      const list = Array.isArray(renderable.material)
        ? renderable.material
        : [renderable.material];
      for (const material of list) materials.add(material);
    }
    if (renderable.isSkinnedMesh && renderable.skeleton?.dispose) {
      renderable.skeleton.dispose();
    }
  });

  if (disposeTextures && (root as Scene).isScene) {
    const scene = root as Scene;
    if (scene.background && (scene.background as Texture).isTexture) {
      textures.add(scene.background as Texture);
    }
    if (scene.environment) textures.add(scene.environment);
  }

  if (disposeTextures) {
    for (const material of materials) {
      for (const value of Object.values(material)) {
        const maybeTexture = value as Texture | null;
        if (maybeTexture && maybeTexture.isTexture) textures.add(maybeTexture);
      }
      const uniforms = (material as MaterialWithUniforms).uniforms;
      if (uniforms) {
        for (const uniform of Object.values(uniforms)) collectUniformTextures(uniform, textures);
      }
    }
    for (const texture of textures) texture.dispose();
  }
  if (disposeMaterials) {
    for (const material of materials) material.dispose();
  }
  if (disposeGeometries) {
    for (const geometry of geometries) geometry.dispose();
  }
}

function collectUniformTextures(uniform: Uniform, textures: Set<Texture>): void {
  const value = uniform.value;
  if (!value) return;
  if ((value as Texture).isTexture) {
    textures.add(value as Texture);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry && (entry as Texture).isTexture) textures.add(entry as Texture);
    }
  }
}
