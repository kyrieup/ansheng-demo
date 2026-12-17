import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ART_PATHS } from '../config/look.js';
import { TYPE } from '../world.js';

const FLAP = ['wing_l1', 'wing_l2', 'wing_r1', 'wing_r2'];

export const ART_SLOT_GLBS = [
  'sparrow',
  'sandpiper',
  'duck',
  'heron',
  'dragonfly',
  'reed',
  'reed-dense',
  'reed-sparse',
  'dish',
];

export const FAUNA_FILES = Object.fromEntries(
  ['sparrow', 'sandpiper', 'duck', 'heron', 'dragonfly'].map((n) => [n, `${n}.glb`])
);

const gltf = Object.fromEntries(ART_SLOT_GLBS.map((n) => [n, null]));

async function loadGltf(url) {
  try {
    const isolated = new GLTFLoader();
    const asset = await isolated.loadAsync(url);
    return asset.scene;
  } catch (err) {
    console.error(`[art] failed to load required ${url}`, err);
    throw err;
  }
}

function isWingNode(obj) {
  const n = (obj.name || '').toLowerCase();
  return n.startsWith('wing_') || n.includes('wing');
}

function eachMaterial(obj, fn) {
  if (!obj.material) return;
  const list = Array.isArray(obj.material) ? obj.material : [obj.material];
  for (const mat of list) {
    if (mat) fn(mat);
  }
}

/** Keep glTF Standard (metal 0 / rough 0.88). Never convert to Basic. Never extra-scale. */
function prepareArtRoot(root, role) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    eachMaterial(obj, (mat) => {
      mat.toneMapped = true;
      if ('metalness' in mat && (mat.metalness == null || mat.metalness > 0.2)) mat.metalness = 0;
    });
    if (role === 'dish') {
      const n = (obj.name || '').toLowerCase();
      obj.receiveShadow = true;
      obj.castShadow = n === 'lip' || n.includes('lip');
      eachMaterial(obj, (mat) => {
        mat.fog = false;
      });
      return;
    }
    if (role === 'dragonfly') {
      // Translucent wings must receive light, stay small, and must not shadow as a black cross.
      obj.castShadow = false;
      obj.receiveShadow = !isWingNode(obj);
      eachMaterial(obj, (mat) => {
        mat.fog = false;
      });
      if (isWingNode(obj)) {
        eachMaterial(obj, (mat) => {
          mat.transparent = true;
          mat.depthWrite = false;
          mat.side = THREE.DoubleSide;
          if (mat.opacity >= 0.95) mat.opacity = 0.55;
          if ('roughness' in mat) mat.roughness = Math.min(mat.roughness ?? 0.88, 0.72);
        });
      }
      return;
    }
    if (role === 'reed') {
      obj.castShadow = true;
      obj.receiveShadow = true;
      eachMaterial(obj, (mat) => {
        mat.fog = false;
      });
      const n = (obj.name || '').toLowerCase();
      if (n.includes('head') || n.includes('seed') || n.includes('flower') || n.includes('spike')) {
        // Unlit head so dawn fill cannot bleach #A07848 into white toothpicks.
        obj.material = new THREE.MeshBasicMaterial({
          color: 0xa07848,
          toneMapped: false,
          fog: false,
        });
      }
      return;
    }
    const isDuck = root.userData.species === 'duck';
    obj.castShadow = true;
    obj.receiveShadow = !isDuck;
    eachMaterial(obj, (mat) => {
      mat.fog = false;
      if (!isDuck) return;
      mat.toneMapped = false;
      if (mat.emissive) {
        mat.emissive.setHex(0x8a7050);
        mat.emissiveIntensity = 0.55;
      }
    });
  });
}

function cloneArt(src, extras, role) {
  const g = src.clone(true);
  g.scale.set(1, 1, 1);
  g.position.set(0, 0, 0);
  g.rotation.set(0, 0, 0);
  Object.assign(g.userData, extras);
  if (role) prepareArtRoot(g, role);
  return g;
}

function requireArt(name) {
  const src = gltf[name];
  if (!src) {
    const err = new Error(`[art] required glTF not loaded: /art/${name}.glb`);
    console.error(err.message);
    throw err;
  }
  return src;
}

function tagDragonfly(root) {
  const wings = [];
  for (const name of FLAP) {
    const node = root.getObjectByName(name);
    if (node) wings.push(node);
  }
  root.userData.flapWings = wings;
  return root;
}

export async function loadSlots() {
  await Promise.all(
    ART_SLOT_GLBS.map(async (key) => {
      const url = key === 'dish' ? ART_PATHS.dish : `/art/${key}.glb`;
      gltf[key] = await loadGltf(url);
      const role = key === 'dish' ? 'dish' : key === 'dragonfly' ? 'dragonfly' : key.startsWith('reed') ? 'reed' : 'bird';
      prepareArtRoot(gltf[key], role);
    })
  );
  return gltf;
}

export function setMats(_palette) {}

export function hasGltf(name) {
  return !!gltf[name];
}

/**
 * Wet-grass / lush / narrow → reed-dense.glb (root leaf mass).
 * Shallow marsh / river → reed-sparse.glb (see-through, no extra root blob).
 * reed.glb is the single-plant fallback only — never the wet-grass cluster.
 */
export function reedSlotName(density) {
  const d = String(density ?? 'lush').toLowerCase().trim();
  if (
    d === 'lush' ||
    d === 'dense' ||
    d === 'narrow' ||
    d === 'wet-grass' ||
    d === 'wetgrass' ||
    d === 'reed-dense'
  ) {
    return 'reed-dense';
  }
  if (d === 'sparse' || d === 'river' || d === 'shallow' || d === 'shallow-marsh' || d === 'reed-sparse') {
    return 'reed-sparse';
  }
  return 'reed';
}

export function reedTemplate(density) {
  return requireArt(reedSlotName(density));
}

/** Hard cap. Greybox used InstancedMesh; glTF clusters must not clone a scene per plant. */
export const MAX_REED_CLUSTERS = 72;

const REED_CLUSTER_SLOTS = ['reed-dense', 'reed-sparse'];

function meshLocalToRoot(root, obj) {
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  return new THREE.Matrix4().multiplyMatrices(rootInv, obj.matrixWorld);
}

/**
 * One InstancedMesh per template mesh (stems / heads / leaves). Shared geometry.
 * Wet-grass → reed-dense.glb, shallow → reed-sparse.glb. Never reed.glb for clusters.
 */
export function createReedBatches(max = MAX_REED_CLUSTERS) {
  const batches = {};
  for (const slot of REED_CLUSTER_SLOTS) {
    const src = requireArt(slot);
    if (slot === 'reed-dense' && !src.getObjectByName('leaves')) {
      const err = new Error('[art] wet-grass must instance reed-dense.glb (root leaf mass), not reed.glb');
      console.error(err.message);
      throw err;
    }
    src.updateMatrixWorld(true);
    const parts = [];
    src.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      obj.updateMatrixWorld(true);
      const mat = Array.isArray(obj.material) ? obj.material[0].clone() : obj.material.clone();
      const mesh = new THREE.InstancedMesh(obj.geometry, mat, max);
      mesh.name = `${slot}:${obj.name || 'part'}`;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      parts.push({
        mesh,
        local: meshLocalToRoot(src, obj),
        slot,
        part: String(obj.name || '').toLowerCase(),
      });
    });
    batches[slot] = parts;
  }
  return batches;
}

export function clusterSlotForType(type) {
  if (type === TYPE.narrow) return 'reed-dense';
  return 'reed-sparse';
}

function fauna(species, kind, name_zh) {
  const role = species === 'dragonfly' ? 'dragonfly' : 'bird';
  const g = cloneArt(requireArt(species), { kind, species, name_zh }, role);
  if (species === 'dragonfly') tagDragonfly(g);
  return g;
}

export function makeSparrow() {
  return fauna('sparrow', 'bird', '雀');
}

export function makeSandpiper() {
  return fauna('sandpiper', 'bird', '鹬');
}

export function makeDuck() {
  return fauna('duck', 'bird', '鸭');
}

export function makeHeron() {
  return fauna('heron', 'bird', '鹭');
}

export function makeDragonfly() {
  return fauna('dragonfly', 'dragonfly', '蜻蜓');
}

export function makeReedCluster(density = 'lush', type) {
  let slot = type != null ? clusterSlotForType(type) : reedSlotName(density);
  const src = requireArt(slot);
  if (slot === 'reed-dense' && !src.getObjectByName('leaves')) {
    const err = new Error('[art] wet-grass must clone reed-dense.glb (root leaf mass), not reed.glb');
    console.error(err.message);
    throw err;
  }
  const g = cloneArt(src, { kind: 'reed', species: 'reed', name_zh: '芦苇', density, artSlot: slot }, 'reed');
  g.name = slot;
  g.scale.set(1, 1, 1);
  return g;
}

export function makeDish() {
  return cloneArt(requireArt('dish'), { kind: 'dish', name_zh: '托盘' }, 'dish');
}

export function makeBird(species) {
  if (species === 'duck') return makeDuck();
  if (species === 'sandpiper') return makeSandpiper();
  if (species === 'heron') return makeHeron();
  if (species === 'dragonfly') return makeDragonfly();
  return makeSparrow();
}

export { gltf };
