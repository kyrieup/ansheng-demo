import * as THREE from 'three';
import { tideToWaterY, TYPE } from '../world.js';

const MIRROR_OPACITY = 0.32;
const MIRROR_REED_MAX = 10;

function ghostMaterials(root, bag) {
  root.traverse((obj) => {
    if (!obj.material) return;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    const next = list.map((mat) => {
      const cm = mat.clone();
      cm.transparent = true;
      cm.opacity = MIRROR_OPACITY;
      cm.depthWrite = false;
      bag.push(cm);
      return cm;
    });
    obj.material = Array.isArray(obj.material) ? next : next[0];
    obj.castShadow = false;
  });
}

export function createMirrors(scene) {
  const group = new THREE.Group();
  group.name = 'mirrors';
  scene.add(group);
  return {
    group,
    mats: [],
    ducks: [],
    reedGhosts: [],
    dummy: new THREE.Object3D(),
    tmpMat: new THREE.Matrix4(),
  };
}

function clearMirrors(m) {
  while (m.group.children.length) {
    m.group.remove(m.group.children[0]);
  }
  for (const mat of m.mats) mat.dispose();
  m.mats = [];
  m.ducks = [];
  m.reedGhosts = [];
}

function pickMirrorReeds(reeds, max) {
  if (!reeds?.length || max <= 0) return [];
  const shore = reeds.filter((r) => r.type === TYPE.river || r.type === TYPE.harbor);
  const pool = shore.length ? shore : reeds;
  const n = Math.min(max, pool.length);
  const out = [];
  for (let i = 0; i < n; i++) out.push(pool[Math.floor((i + 0.5) * pool.length / n)]);
  return out;
}

/** Duck clones + a few near-shore reed instances. Never clone every glTF cluster. */
export function rebuildMirrors(m, wetland, tide) {
  clearMirrors(m);
  if (!wetland) {
    applyTideMirrors(m, tide);
    return;
  }

  const picks = pickMirrorReeds(wetland.reeds, MIRROR_REED_MAX);
  if (wetland.reedBatches && picks.length) {
    const dummy = m.dummy;
    const tmp = m.tmpMat;
    const bySlot = { 'reed-dense': [], 'reed-sparse': [] };
    for (const r of picks) {
      if (bySlot[r.slot]) bySlot[r.slot].push(r);
    }
    for (const slot of Object.keys(bySlot)) {
      const list = bySlot[slot];
      const parts = wetland.reedBatches[slot];
      if (!list.length || !parts) continue;
      for (const p of parts) {
        const ghostMat = p.mesh.material.clone();
        ghostMat.transparent = true;
        ghostMat.opacity = MIRROR_OPACITY;
        ghostMat.depthWrite = false;
        m.mats.push(ghostMat);
        const ghost = new THREE.InstancedMesh(p.mesh.geometry, ghostMat, list.length);
        ghost.count = list.length;
        ghost.frustumCulled = false;
        ghost.castShadow = false;
        ghost.receiveShadow = false;
        ghost.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        for (let i = 0; i < list.length; i++) {
          const r = list[i];
          dummy.position.set(r.x, 0, r.z);
          dummy.rotation.set(0, r.yaw, r.lean);
          dummy.scale.set(1, Math.max(0.001, r.grow || 1), 1);
          dummy.updateMatrix();
          tmp.copy(dummy.matrix).multiply(p.local);
          ghost.setMatrixAt(i, tmp);
        }
        ghost.instanceMatrix.needsUpdate = true;
        m.group.add(ghost);
        m.reedGhosts.push({ part: p, mesh: ghost, list });
      }
    }
  }

  for (const b of wetland.liveBirds.values()) {
    if (b.species !== 'duck') continue;
    const c = b.mesh.clone(true);
    ghostMaterials(c, m.mats);
    m.group.add(c);
    m.ducks.push({ src: b.mesh, clone: c });
  }

  applyTideMirrors(m, tide);
}

/** Tide only moves water plane / opacity. No recloning. */
export function applyTideMirrors(m, tide) {
  const wy = tideToWaterY(tide);
  m.group.visible = tide >= 0.46;
  m.group.scale.y = -1;
  m.group.position.y = 2 * wy;
  const fade = THREE.MathUtils.smoothstep(tide, 0.46, 0.72);
  const op = MIRROR_OPACITY * fade;
  for (const mat of m.mats) mat.opacity = op;
}

/** Follow grow / bob without cloning the tree. */
export function syncMirrors(m, wetland) {
  if (!m || !wetland) return;
  if (m.reedGhosts?.length) {
    const dummy = m.dummy;
    const tmp = m.tmpMat;
    const wind = Math.sin(wetland.time * 1.15) * 0.05;
    for (const g of m.reedGhosts) {
      for (let i = 0; i < g.list.length; i++) {
        const r = g.list[i];
        dummy.position.set(r.x, 0, r.z);
        dummy.rotation.set(wind * 0.2, r.yaw, r.lean + wind * 0.35);
        const vis = (r.grow || 0) > 0.02 ? 1 : 0.001;
        dummy.scale.set(vis, Math.max(0.001, r.grow || 0.001), vis);
        dummy.updateMatrix();
        tmp.copy(dummy.matrix).multiply(g.part.local);
        g.mesh.setMatrixAt(i, tmp);
      }
      g.mesh.instanceMatrix.needsUpdate = true;
    }
  }
  for (const d of m.ducks) {
    d.clone.position.copy(d.src.position);
    d.clone.rotation.copy(d.src.rotation);
    d.clone.visible = d.src.visible;
  }
}
