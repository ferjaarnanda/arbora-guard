import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { dedup, prune, draco } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { generateAllTextures } from './textures.mjs';

const REQUIRED_NAMES = [
  'enclosure_body',
  'enclosure_lid',
  'solar_panel',
  'antenna_lora',
  'acoustic_membrane',
  'ratchet_strap_top',
  'ratchet_strap_bottom',
  'louver_vent',
  'pcb_esp32s3',
  'mic_inmp441',
  'imu_mpu6050',
  'aluminum_plate',
  'sensor_bme280',
  'sensor_gas',
  'mosfet_irlz44n',
  'module_lora_sx1278',
  'battery_18650_a',
  'battery_18650_b',
  'charger_cn3791',
  'ldo_ht7333',
  'tree_trunk',
];

// Helper: rounded rectangle THREE.Shape centered at (0, 0)
function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  const cr = Math.min(r, hw, hh);
  s.moveTo(-hw + cr, -hh);
  s.lineTo(hw - cr, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + cr);
  s.lineTo(hw, hh - cr);
  s.quadraticCurveTo(hw, hh, hw - cr, hh);
  s.lineTo(-hw + cr, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - cr);
  s.lineTo(-hw, -hh + cr);
  s.quadraticCurveTo(-hw, -hh, -hw + cr, -hh);
  return s;
}

function roundedRectPath(w, h, r) {
  const p = new THREE.Path();
  const hw = w / 2;
  const hh = h / 2;
  const cr = Math.min(r, hw, hh);
  p.moveTo(-hw + cr, -hh);
  p.lineTo(hw - cr, -hh);
  p.quadraticCurveTo(hw, -hh, hw, -hh + cr);
  p.lineTo(hw, hh - cr);
  p.quadraticCurveTo(hw, hh, hw - cr, hh);
  p.lineTo(-hw + cr, hh);
  p.quadraticCurveTo(-hw, hh, -hw, hh - cr);
  p.lineTo(-hw, -hh + cr);
  p.quadraticCurveTo(-hw, -hh, -hw + cr, -hh);
  return p;
}

// Project world-Y-aligned UVs onto 3D-printed PETG meshes so FDM layer lines stay strictly horizontal on ALL faces
function projectHorizontalLayerUVs(geom, scale = 12) {
  const pos = geom.attributes.position;
  if (!geom.attributes.normal) geom.computeVertexNormals();
  const norm = geom.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const nz = Math.abs(norm.getZ(i));
    // Horizontal axis u follows dominant surface tangent, v ALWAYS follows world Y (print build height)
    const uCoord = nx > nz ? z : x;
    uv[i * 2] = uCoord * scale;
    uv[i * 2 + 1] = y * scale;
  }
  geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geom;
}

// Deterministic noise for tree trunk organic displacement
function trunkNoise(x, y, z) {
  return (
    Math.sin(x * 34 + y * 5.2 + z * 19) * 0.45 +
    Math.cos(x * 71 - y * 9.5 + z * 53) * 0.3 +
    Math.sin(x * 127 + y * 17.3 - z * 97) * 0.15 +
    Math.cos(x * 211 + y * 31.1 + z * 163) * 0.1
  );
}

// Shared exact trunk surface radius + organic sway sampler (guarantees ZERO strap/saddle clipping!)
const TRUNK_H = 1.48;
const TRUNK_Z = -0.195;
const TRUNK_R_REF = 0.148;
function sampleTrunkSurface(vy, ang) {
  const tY = (TRUNK_H / 2 - vy) / TRUNK_H; // 0 at top, 1 at bottom
  const r0 = 0.141 + tY * (0.162 - 0.141);
  const flare = vy < -0.45 ? Math.pow((-0.45 - vy) / 0.29, 1.8) * 0.024 * (0.7 + 0.3 * Math.sin(ang * 5)) : 0;
  const swayX = Math.sin(vy * 1.35) * 0.007;
  const ridge =
    Math.sin(ang * 18 + Math.sin(vy * 4) * 0.6) * 0.0030 +
    trunkNoise(Math.cos(ang) * 0.3, vy, Math.sin(ang) * 0.3) * 0.0042;
  const vzUnit = Math.cos(ang);
  const inMountBand = Math.abs(vy) < 0.125 && vzUnit > 0.46;
  let finalR = r0 + flare + (inMountBand ? Math.min(ridge, 0.0005) : ridge);
  if (inMountBand) {
    finalR = Math.min(finalR, TRUNK_R_REF);
  }
  return { r: finalR, swayX };
}

// Material factory that records texture keys for direct glTF-Transform embedding
function makeMat(name, opts) {
  const mat = new THREE.MeshStandardMaterial({
    name,
    color: opts.color ?? 0xffffff,
    roughness: opts.roughness ?? 0.5,
    metalness: opts.metalness ?? 0.0,
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 1.0,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1.0,
    side: opts.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });
  mat.userData.gltfTextures = {
    albedo: opts.albedoKey || null,
    normal: opts.normalKey || null,
    normalScale: opts.normalScale ?? 1.0,
    mr: opts.mrKey || null,
  };
  return mat;
}

function buildArboraGuardScene() {
  const scene = new THREE.Scene();
  scene.name = 'ARBORA_GUARD_ROOT';

  // Shared PBR Materials
  const M = {
    petgOlive: makeMat('PETG_Olive_Matte', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'petg_albedo',
      normalKey: 'petg_normal',
      normalScale: 0.7,
      mrKey: 'petg_mr',
    }),
    petgDarkOlive: makeMat('PETG_Dark_Olive', {
      color: 0x2f3926,
      roughness: 0.68,
      metalness: 0.03,
      normalKey: 'petg_normal',
      normalScale: 0.55,
    }),
    lidBadge: makeMat('Lid_Branding_Plate', {
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.25,
      albedoKey: 'lid_badge_albedo',
    }),
    rubberBlack: makeMat('EPDM_Rubber_Black', {
      color: 0x181b19,
      roughness: 0.88,
      metalness: 0.02,
    }),
    absBlack: makeMat('ABS_Matte_Black', {
      color: 0x1d2022,
      roughness: 0.54,
      metalness: 0.05,
    }),
    darkMesh: makeMat('Hydrophobic_Mesh_Dark', {
      color: 0x121513,
      roughness: 0.92,
      metalness: 0.08,
    }),
    stainlessSteel: makeMat('Stainless_Steel', {
      color: 0xc8cfd6,
      roughness: 0.26,
      metalness: 0.92,
    }),
    gunmetal: makeMat('Anodized_Gunmetal', {
      color: 0x2a2f33,
      roughness: 0.36,
      metalness: 0.82,
    }),
    brushedAlum: makeMat('Brushed_Aluminum_6061', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'aluminum_albedo',
      normalKey: 'aluminum_normal',
      normalScale: 0.6,
      mrKey: 'aluminum_mr',
    }),
    frameAlum: makeMat('Solar_Frame_Aluminum', {
      color: 0xc9d0d6,
      roughness: 0.32,
      metalness: 0.88,
    }),
    brassGold: makeMat('Brass_Gold_SMA', {
      color: 0xd8a846,
      roughness: 0.24,
      metalness: 0.94,
    }),
    solarCells: makeMat('Solar_Monocrystalline', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'solar_albedo',
      normalKey: 'solar_normal',
      normalScale: 0.55,
      mrKey: 'solar_mr',
    }),
    solarGlass: makeMat('Solar_Tempered_Glass', {
      color: 0xd8eeff,
      roughness: 0.06,
      metalness: 0.08,
      transparent: true,
      opacity: 0.16,
    }),
    smokedLens: makeMat('Smoked_LED_Lens', {
      color: 0x1a381e,
      roughness: 0.14,
      metalness: 0.05,
      transparent: true,
      opacity: 0.72,
    }),
    strapNylon: makeMat('Ratchet_Strap_Nylon', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'strap_albedo',
      normalKey: 'strap_normal',
      normalScale: 1.15,
      mrKey: 'strap_mr',
      doubleSided: true,
    }),
    bark: makeMat('Tree_Bark_PBR', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'bark_albedo',
      normalKey: 'bark_normal',
      normalScale: 1.8,
      mrKey: 'bark_mr',
    }),
    woodRings: makeMat('Tree_Wood_Rings', {
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.0,
      albedoKey: 'wood_rings_albedo',
    }),
    eptfe: makeMat('ePTFE_Membrane', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'eptfe_albedo',
      normalKey: 'eptfe_normal',
      normalScale: 0.8,
      mrKey: 'eptfe_mr',
    }),
    esp32Pcb: makeMat('PCB_ESP32S3_Green', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'esp32_pcb_albedo',
      mrKey: 'esp32_pcb_mr',
    }),
    esp32PcbEdge: makeMat('PCB_FR4_Green', {
      color: 0x165a2e,
      roughness: 0.45,
      metalness: 0.05,
    }),
    esp32Shield: makeMat('ESP32_RF_Shield', {
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.88,
      albedoKey: 'esp32_shield_albedo',
    }),
    loraPcb: makeMat('PCB_LoRa_Teal', {
      color: 0x145348,
      roughness: 0.42,
      metalness: 0.08,
    }),
    loraShield: makeMat('LoRa_SX1278_Shield', {
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.88,
      albedoKey: 'lora_shield_albedo',
    }),
    mpuPcb: makeMat('PCB_MPU6050_Blue', {
      color: 0xffffff,
      roughness: 0.4,
      metalness: 0.08,
      albedoKey: 'mpu_pcb_albedo',
    }),
    bmePcb: makeMat('PCB_BME280_Purple', {
      color: 0xffffff,
      roughness: 0.4,
      metalness: 0.08,
      albedoKey: 'bme_pcb_albedo',
    }),
    gasPcb: makeMat('PCB_Gas_Crimson', {
      color: 0x7c1d24,
      roughness: 0.42,
      metalness: 0.08,
    }),
    gasMesh: makeMat('Gas_Sensor_Mesh', {
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      albedoKey: 'gas_mesh_albedo',
      normalKey: 'gas_mesh_normal',
      normalScale: 1.2,
      mrKey: 'gas_mesh_mr',
    }),
    mosfetBody: makeMat('MOSFET_IRLZ44N_Face', {
      color: 0xffffff,
      roughness: 0.48,
      metalness: 0.05,
      albedoKey: 'mosfet_albedo',
    }),
    icBlack: makeMat('IC_Epoxy_Black', {
      color: 0x1a1c1f,
      roughness: 0.42,
      metalness: 0.08,
    }),
    chargerPcb: makeMat('PCB_Charger_Navy', {
      color: 0x163868,
      roughness: 0.4,
      metalness: 0.08,
    }),
    ldoPcb: makeMat('PCB_LDO_Emerald', {
      color: 0x1f6b3e,
      roughness: 0.4,
      metalness: 0.08,
    }),
    micPcb: makeMat('PCB_INMP441_Black', {
      color: 0x1c1e26,
      roughness: 0.38,
      metalness: 0.1,
    }),
    terminalGreen: makeMat('Screw_Terminal_Green', {
      color: 0x208844,
      roughness: 0.5,
      metalness: 0.04,
    }),
    trimpotBlue: makeMat('Trimpot_Blue', {
      color: 0x1f62b5,
      roughness: 0.45,
      metalness: 0.05,
    }),
    capacitorAmber: makeMat('Tantalum_Cap_Amber', {
      color: 0xd99b26,
      roughness: 0.38,
      metalness: 0.06,
    }),
    batteryBlue: makeMat('Battery_18650_PVC', {
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.08,
      albedoKey: 'battery_albedo',
    }),
    whiteInsulator: makeMat('PVC_White_Ring', {
      color: 0xeef2f6,
      roughness: 0.45,
      metalness: 0.02,
    }),
    ledGreenGlow: makeMat('Status_LED_Active', {
      color: 0x5ba37a,
      roughness: 0.2,
      metalness: 0.0,
      emissive: 0x5ba37a,
      emissiveIntensity: 2.0,
    }),
    ledAmberGlow: makeMat('Charge_LED_Amber', {
      color: 0xd4a64a,
      roughness: 0.2,
      metalness: 0.0,
      emissive: 0xd4a64a,
      emissiveIntensity: 1.4,
    }),
    antennaAccent: makeMat('Antenna_Sage_Ring', {
      color: 0x5ba37a,
      roughness: 0.48,
      metalness: 0.12,
    }),
    wireRed: makeMat('Wire_Red_Power', { color: 0xd62828, roughness: 0.46, metalness: 0.04 }),
    wireBlack: makeMat('Wire_Black_GND', { color: 0x181a1c, roughness: 0.5, metalness: 0.04 }),
    wireYellow: makeMat('Wire_Yellow_Sig', { color: 0xeec438, roughness: 0.46, metalness: 0.04 }),
    wireBlue: makeMat('Wire_Blue_I2C', { color: 0x2a7de1, roughness: 0.46, metalness: 0.04 }),
    wireGreen: makeMat('Wire_Green_I2S', { color: 0x26a85c, roughness: 0.46, metalness: 0.04 }),
    wireOrange: makeMat('Wire_Orange_SPI', { color: 0xe67e22, roughness: 0.46, metalness: 0.04 }),
    wireWhite: makeMat('Wire_White_Clk', { color: 0xe4e8ec, roughness: 0.48, metalness: 0.04 }),
    wirePurple: makeMat('Wire_Purple_CS', { color: 0x8e44ad, roughness: 0.46, metalness: 0.04 }),
  };

  function addMesh(parent, geom, mat, pos = [0, 0, 0], rot = [0, 0, 0], name = '') {
    const m = new THREE.Mesh(geom, mat);
    if (name) m.name = name;
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(rot[0], rot[1], rot[2]);
    parent.add(m);
    return m;
  }

  // Helper to add a hex-socket M4/M3 screw head
  function addSocketScrew(parent, x, y, z, radius, depth, axis = 'z') {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    if (axis === 'z') g.rotation.x = Math.PI / 2;
    else if (axis === 'x') g.rotation.z = -Math.PI / 2;
    addMesh(g, new THREE.CylinderGeometry(radius, radius * 0.94, depth, 18), M.stainlessSteel);
    addMesh(g, new THREE.CylinderGeometry(radius * 0.48, radius * 0.48, depth * 0.45, 6), M.gunmetal, [0, depth * 0.32, 0]);
    parent.add(g);
  }

  // Helper to add a row of 2.54mm gold header pins
  function addPinHeader(parent, count, pitch, startPos, dir = 'y', pinLen = 0.006, facingAxis = 'z') {
    const grp = new THREE.Group();
    grp.position.set(startPos[0], startPos[1], startPos[2]);
    const shroudLen = count * pitch + 0.0008;
    const shroudGeom =
      dir === 'y'
        ? new THREE.BoxGeometry(0.0025, shroudLen, 0.0024)
        : new THREE.BoxGeometry(shroudLen, 0.0025, 0.0024);
    addMesh(grp, shroudGeom, M.absBlack);
    for (let i = 0; i < count; i++) {
      const offset = (i - (count - 1) / 2) * pitch;
      const px = dir === 'x' ? offset : 0;
      const py = dir === 'y' ? offset : 0;
      const pinG =
        facingAxis === 'z'
          ? new THREE.BoxGeometry(0.00075, 0.00075, pinLen)
          : new THREE.BoxGeometry(0.00075, pinLen, 0.00075);
      addMesh(grp, pinG, M.brassGold, [px, py, facingAxis === 'z' ? pinLen * 0.25 : 0]);
    }
    parent.add(grp);
  }

  // =========================================================================
  // 1. TREE TRUNK (tree_trunk) — Realistic organic bark trunk segment
  // =========================================================================
  const treeTrunk = new THREE.Group();
  treeTrunk.name = 'tree_trunk';
  {
    const cyl = new THREE.CylinderGeometry(0.141, 0.162, TRUNK_H, 72, 60, true);
    const pos = cyl.attributes.position;
    const uv = cyl.attributes.uv;

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const ang = Math.atan2(vx, vz);
      const { r: finalR, swayX } = sampleTrunkSurface(vy, ang);

      const nx = Math.sin(ang) * finalR + swayX;
      const nz = Math.cos(ang) * finalR;
      pos.setXYZ(i, nx, vy, nz);
      // Tile 1024px crisp bark 3x around circumference and 3x vertically
      uv.setXY(i, uv.getX(i) * 3.0, uv.getY(i) * 3.0);
    }
    cyl.computeVertexNormals();
    addMesh(treeTrunk, cyl, M.bark, [0, 0, TRUNK_Z], [0, 0, 0], 'tree_bark_shell');

    // Organic cut wood top & bottom end caps
    addMesh(
      treeTrunk,
      new THREE.CylinderGeometry(0.141, 0.141, 0.006, 48),
      M.woodRings,
      [Math.sin((TRUNK_H / 2) * 1.35) * 0.007, TRUNK_H / 2 - 0.002, TRUNK_Z],
      [0, 0, 0],
      'tree_cap_top'
    );
    addMesh(
      treeTrunk,
      new THREE.CylinderGeometry(0.168, 0.168, 0.006, 48),
      M.woodRings,
      [Math.sin((-TRUNK_H / 2) * 1.35) * 0.007, -TRUNK_H / 2 + 0.002, TRUNK_Z],
      [0, 0, 0],
      'tree_cap_bottom'
    );
  }
  scene.add(treeTrunk);

  // =========================================================================
  // 2. ENCLOSURE BODY (enclosure_body) — IP65 Olive PETG with Curved Saddle Back
  // =========================================================================
  const enclosureBody = new THREE.Group();
  enclosureBody.name = 'enclosure_body';
  {
    // (a) Curved Saddle Rear Block hugging the tree trunk (extruded along Y)
    // In 2D shape (sx = world X, sy = -world Z when rotated -PI/2 around X)
    // Wait: Let's verify rotateX(-PI/2): (x, y, z) -> (x, z, -y) so shapeY = -worldZ!
    // Even simpler: build shape in (x, z), extrude along +Z (depth H), then rotateX(+PI/2):
    // rotateX(+PI/2) maps (x, y, z) -> (x, -z, y), so shapeY = +worldZ, extrudeZ = -worldY!
    const saddleShape = new THREE.Shape();
    const halfW = 0.078;
    const innerBackZ = -0.036;
    const R_SADDLE = 0.1495;
    const saddleSteps = 32;
    saddleShape.moveTo(-halfW, innerBackZ);
    saddleShape.lineTo(halfW, innerBackZ);
    // Right wing curving down onto trunk arc
    const wingZ = TRUNK_Z + Math.sqrt(R_SADDLE * R_SADDLE - halfW * halfW); // ≈ -0.0674
    saddleShape.lineTo(halfW, wingZ);
    for (let i = 0; i <= saddleSteps; i++) {
      const t = i / saddleSteps;
      const sx = halfW - t * (halfW * 2);
      const sz = TRUNK_Z + Math.sqrt(Math.max(0.0001, R_SADDLE * R_SADDLE - sx * sx));
      saddleShape.lineTo(sx, sz);
    }
    saddleShape.closePath();

    const saddleGeom = new THREE.ExtrudeGeometry(saddleShape, {
      depth: 0.210,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.002,
      bevelSegments: 3,
      curveSegments: 24,
    });
    saddleGeom.translate(0, 0, -0.105);
    saddleGeom.rotateX(Math.PI / 2);
    projectHorizontalLayerUVs(saddleGeom, 12);
    addMesh(enclosureBody, saddleGeom, M.petgOlive, [0, 0, 0], [0, 0, 0], 'enclosure_saddle_back');

    // Two vertical EPDM anti-slip rubber pads on the concave saddle face
    for (const sx of [-0.052, 0.052]) {
      const sz = TRUNK_Z + Math.sqrt(R_SADDLE * R_SADDLE - sx * sx);
      const ang = Math.atan2(sx, sz - TRUNK_Z);
      addMesh(
        enclosureBody,
        new THREE.BoxGeometry(0.014, 0.184, 0.0035),
        M.rubberBlack,
        [sx, 0, sz - 0.001],
        [0, ang, 0]
      );
    }

    // (b) Hollowed Chamfered Perimeter Housing Frame (z = -0.036 to +0.032)
    const wallOuter = roundedRectShape(0.156, 0.216, 0.013);
    const cavityHole = roundedRectPath(0.136, 0.196, 0.008);
    wallOuter.holes.push(cavityHole);
    const wallGeom = new THREE.ExtrudeGeometry(wallOuter, {
      depth: 0.064,
      bevelEnabled: true,
      bevelThickness: 0.0025,
      bevelSize: 0.002,
      bevelSegments: 4,
      curveSegments: 16,
    });
    wallGeom.translate(0, 0, -0.034);
    projectHorizontalLayerUVs(wallGeom, 12);
    addMesh(enclosureBody, wallGeom, M.petgOlive, [0, 0, 0], [0, 0, 0], 'enclosure_walls');

    // (c) IP65 Black Silicone O-Ring Perimeter Gasket on front mating flange
    const gasketOuter = roundedRectShape(0.148, 0.208, 0.011);
    gasketOuter.holes.push(roundedRectPath(0.142, 0.202, 0.009));
    const gasketGeom = new THREE.ExtrudeGeometry(gasketOuter, {
      depth: 0.0025,
      bevelEnabled: true,
      bevelThickness: 0.0008,
      bevelSize: 0.0008,
      bevelSegments: 2,
    });
    addMesh(enclosureBody, gasketGeom, M.rubberBlack, [0, 0, 0.0315], [0, 0, 0], 'ip65_oring_gasket');

    // (d) 4 Internal Corner Screw Bosses + Brass M4 Heat-Set Inserts
    for (const [bx, by] of [
      [-0.062, 0.092],
      [0.062, 0.092],
      [-0.062, -0.092],
      [0.062, -0.092],
    ]) {
      addMesh(
        enclosureBody,
        new THREE.CylinderGeometry(0.0068, 0.0072, 0.064, 16),
        M.petgDarkOlive,
        [bx, by, -0.003],
        [Math.PI / 2, 0, 0]
      );
      addMesh(
        enclosureBody,
        new THREE.CylinderGeometry(0.0032, 0.0032, 0.008, 16),
        M.brassGold,
        [bx, by, 0.0275],
        [Math.PI / 2, 0, 0]
      );
      addMesh(
        enclosureBody,
        new THREE.CylinderGeometry(0.0019, 0.0019, 0.0086, 12),
        M.gunmetal,
        [bx, by, 0.0277],
        [Math.PI / 2, 0, 0]
      );
    }

    // (e) Side Industrial Structural Ribs + Molded Ratchet Strap Guide Loops
    for (const side of [-1, 1]) {
      // Decorative rugged grip ribs near bottom side walls
      for (let i = 0; i < 4; i++) {
        addMesh(
          enclosureBody,
          new THREE.BoxGeometry(0.0035, 0.006, 0.044),
          M.petgDarkOlive,
          [side * 0.079, -0.074 + i * 0.011, 0.002]
        );
      }
      // Molded strap pass-through loops at y = +0.058 and y = -0.058
      for (const sy of [0.058, -0.058]) {
        // Outer bridge loop standing off rear saddle wing
        addMesh(
          enclosureBody,
          new THREE.BoxGeometry(0.005, 0.034, 0.012),
          M.petgDarkOlive,
          [side * 0.082, sy, -0.048]
        );
        addMesh(
          enclosureBody,
          new THREE.BoxGeometry(0.010, 0.004, 0.012),
          M.petgDarkOlive,
          [side * 0.078, sy + 0.015, -0.048]
        );
        addMesh(
          enclosureBody,
          new THREE.BoxGeometry(0.010, 0.004, 0.012),
          M.petgDarkOlive,
          [side * 0.078, sy - 0.015, -0.048]
        );
      }
    }

    // (f) Right-Shoulder Molded Antenna Mounting Boss (supports antenna_lora SMA)
    const bossG = new THREE.BoxGeometry(0.022, 0.024, 0.026);
    addMesh(enclosureBody, bossG, M.petgOlive, [0.085, 0.082, 0.002], [0, 0, 0], 'antenna_mount_boss');
    // Gusset rib under boss
    addMesh(enclosureBody, new THREE.BoxGeometry(0.016, 0.018, 0.008), M.petgDarkOlive, [0.082, 0.068, 0.002], [0, 0, -0.45]);

    // (g) Top IP65 PG7 Waterproof Nylon Cable Gland (solar cable entry)
    addMesh(enclosureBody, new THREE.CylinderGeometry(0.0085, 0.009, 0.008, 6), M.absBlack, [-0.028, 0.111, -0.008]);
    addMesh(enclosureBody, new THREE.CylinderGeometry(0.0068, 0.0076, 0.012, 16), M.rubberBlack, [-0.028, 0.119, -0.008]);
    addMesh(enclosureBody, new THREE.CylinderGeometry(0.0052, 0.0064, 0.007, 12), M.absBlack, [-0.028, 0.127, -0.008]);

    // (h) Internal Dual-18650 Black ABS Battery Holder Sled (inside lower-right cavity)
    const sledX = 0.031, sledY = -0.056, sledZ = -0.016;
    // Rear sled backplate
    addMesh(enclosureBody, new THREE.BoxGeometry(0.048, 0.074, 0.004), M.absBlack, [sledX, sledY, sledZ - 0.012]);
    // Outer left, center divider, and right cradle walls
    for (const wx of [-0.023, 0.0, 0.023]) {
      addMesh(enclosureBody, new THREE.BoxGeometry(0.003, 0.072, 0.018), M.absBlack, [sledX + wx, sledY, sledZ - 0.003]);
    }
    // Top & bottom battery end stops
    addMesh(enclosureBody, new THREE.BoxGeometry(0.048, 0.0045, 0.022), M.absBlack, [sledX, sledY + 0.0355, sledZ - 0.001]);
    addMesh(enclosureBody, new THREE.BoxGeometry(0.048, 0.0045, 0.022), M.absBlack, [sledX, sledY - 0.0355, sledZ - 0.001]);
    // Nickel battery terminal contacts & springs inside top/bottom stops
    for (const bx of [0.019, 0.043]) {
      addMesh(enclosureBody, new THREE.BoxGeometry(0.009, 0.0018, 0.009), M.stainlessSteel, [bx, sledY + 0.0328, -0.006]);
      addMesh(enclosureBody, new THREE.CylinderGeometry(0.004, 0.0055, 0.0045, 12), M.stainlessSteel, [bx, sledY - 0.0315, -0.006]);
    }

    // (i) Internal Brass Standoffs for ESP32-S3, LoRa, Charger & LDO (exact flush behind PCBs at z = -0.007)
    const standoffs = [
      [-0.056, 0.082], [-0.008, 0.082], [-0.056, 0.026], [-0.008, 0.026],     // ESP32-S3
      [0.027, 0.083], [0.049, 0.083], [0.027, 0.057], [0.049, 0.057],         // LoRa
      [-0.057, -0.022], [-0.031, -0.022], [-0.057, -0.042], [-0.031, -0.042], // Charger
      [-0.052, -0.055], [-0.036, -0.055], [-0.052, -0.069], [-0.036, -0.069], // LDO
    ];
    for (const [sx, sy] of standoffs) {
      addMesh(
        enclosureBody,
        new THREE.CylinderGeometry(0.0020, 0.0020, 0.027, 6),
        M.brassGold,
        [sx, sy, -0.0215],
        [Math.PI / 2, 0, 0]
      );
    }
  }
  scene.add(enclosureBody);

  // =========================================================================
  // 3. ENCLOSURE LID (enclosure_lid) — Sculpted IP65 Front Cover
  // =========================================================================
  const enclosureLid = new THREE.Group();
  enclosureLid.name = 'enclosure_lid';
  {
    // Main beveled front shell (z = +0.032 to +0.047)
    const lidShape = roundedRectShape(0.156, 0.216, 0.013);
    const lidGeom = new THREE.ExtrudeGeometry(lidShape, {
      depth: 0.011,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.0038,
      bevelSegments: 5,
      curveSegments: 16,
    });
    lidGeom.translate(0, 0, 0.035);
    projectHorizontalLayerUVs(lidGeom, 12);
    addMesh(enclosureLid, lidGeom, M.petgOlive, [0, 0, 0], [0, 0, 0], 'enclosure_lid_shell');

    // Inner sealing tongue lip mating into O-ring channel
    const lipOuter = roundedRectShape(0.135, 0.195, 0.008);
    lipOuter.holes.push(roundedRectPath(0.129, 0.189, 0.006));
    const lipGeom = new THREE.ExtrudeGeometry(lipOuter, { depth: 0.0045, bevelEnabled: false });
    addMesh(enclosureLid, lipGeom, M.petgDarkOlive, [0, 0, 0.029]);

    // Raised sculpted border bezel frame on front face
    const bezelOuter = roundedRectShape(0.132, 0.184, 0.009);
    bezelOuter.holes.push(roundedRectPath(0.122, 0.174, 0.007));
    const bezelGeom = new THREE.ExtrudeGeometry(bezelOuter, {
      depth: 0.0022,
      bevelEnabled: true,
      bevelThickness: 0.0009,
      bevelSize: 0.0009,
      bevelSegments: 2,
    });
    projectHorizontalLayerUVs(bezelGeom, 12);
    addMesh(enclosureLid, bezelGeom, M.petgDarkOlive, [0, 0, 0.049]);

    // Industrial tactile horizontal grip grooves top & bottom
    for (let i = 0; i < 4; i++) {
      addMesh(enclosureLid, new THREE.BoxGeometry(0.088, 0.0035, 0.0022), M.petgDarkOlive, [0, 0.068 - i * 0.0075, 0.0502]);
      addMesh(enclosureLid, new THREE.BoxGeometry(0.088, 0.0035, 0.0022), M.petgDarkOlive, [0, -0.052 - i * 0.0075, 0.0502]);
    }

    // Front Branding Plate ("ARBORA-GUARD")
    addMesh(enclosureLid, new THREE.BoxGeometry(0.106, 0.053, 0.0022), M.gunmetal, [0, 0.008, 0.0496]);
    addMesh(enclosureLid, new THREE.PlaneGeometry(0.102, 0.050), M.lidBadge, [0, 0.008, 0.0510], [0, 0, 0], 'lid_brand_badge');

    // Smoked LED Light-Pipe Window on upper-left of lid (aligned with ESP32 status LED)
    addMesh(
      enclosureLid,
      new THREE.CylinderGeometry(0.0052, 0.0058, 0.003, 20),
      M.gunmetal,
      [-0.046, 0.072, 0.0502],
      [Math.PI / 2, 0, 0]
    );
    addMesh(
      enclosureLid,
      new THREE.CylinderGeometry(0.0036, 0.0036, 0.0034, 18),
      M.smokedLens,
      [-0.046, 0.072, 0.0504],
      [Math.PI / 2, 0, 0],
      'lid_status_lens'
    );
    // Subtle inner light-pipe tip glow dot
    addMesh(
      enclosureLid,
      new THREE.SphereGeometry(0.0018, 12, 12),
      M.ledGreenGlow,
      [-0.046, 0.072, 0.0496],
      [0, 0, 0],
      'lid_led_pip'
    );

    // 4 Recessed Corner Stainless M4 Hex-Socket Cap Screws
    for (const [sx, sy] of [
      [-0.062, 0.092],
      [0.062, 0.092],
      [-0.062, -0.092],
      [0.062, -0.092],
    ]) {
      addSocketScrew(enclosureLid, sx, sy, 0.0502, 0.0046, 0.0034, 'z');
    }
  }
  scene.add(enclosureLid);

  // =========================================================================
  // 4. LOUVER VENT (louver_vent) — IP65 Rain-Shedding Side Ventilation Louvers
  // =========================================================================
  const louverVent = new THREE.Group();
  louverVent.name = 'louver_vent';
  {
    function buildLouverSide(sideX, centerY, height, depth, numSlats) {
      const side = Math.sign(sideX);
      const grp = new THREE.Group();
      grp.position.set(sideX, centerY, 0.002);

      // Outer beveled frame
      const frameOuter = roundedRectShape(depth, height, 0.004);
      frameOuter.holes.push(roundedRectPath(depth - 0.007, height - 0.007, 0.0025));
      const frameG = new THREE.ExtrudeGeometry(frameOuter, {
        depth: 0.0055,
        bevelEnabled: true,
        bevelThickness: 0.001,
        bevelSize: 0.001,
        bevelSegments: 2,
      });
      frameG.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
      addMesh(grp, frameG, M.petgDarkOlive, [side * -0.001, 0, 0]);

      // Dark breathable hydrophobic inner mesh backing
      addMesh(grp, new THREE.BoxGeometry(0.0015, height - 0.008, depth - 0.008), M.darkMesh, [side * 0.0005, 0, 0]);

      // Angled rain-shedding downward louver slats
      const span = height - 0.014;
      for (let i = 0; i < numSlats; i++) {
        const yOff = -span / 2 + (i / (numSlats - 1)) * span;
        addMesh(
          grp,
          new THREE.BoxGeometry(0.0085, 0.0022, depth - 0.007),
          M.petgOlive,
          [side * 0.0032, yOff, 0],
          [0, 0, side * -0.58] // pitched downward outward so rain sheds cleanly
        );
      }
      louverVent.add(grp);
    }

    // Primary right-side louver right next to BME280 & SGP40/MQ-7
    buildLouverSide(0.0785, 0.028, 0.068, 0.034, 8);
    // Secondary left-side cross-flow breather louver
    buildLouverSide(-0.0785, 0.036, 0.050, 0.028, 6);
  }
  scene.add(louverVent);

  // =========================================================================
  // 5. SOLAR PANEL (solar_panel) — 6V 3W Monocrystalline, 30° Tilt + Aluminum Frame
  // =========================================================================
  const solarPanel = new THREE.Group();
  solarPanel.name = 'solar_panel';
  {
    const panelPivot = new THREE.Group();
    panelPivot.position.set(0, 0.150, 0.016);
    panelPivot.rotation.x = Math.PI / 6; // +30 deg forward tilt

    const PW = 0.164, PL = 0.132, PT = 0.013, FBAR = 0.008;
    // Aluminum outer mitered frame (4 perimeter rails)
    addMesh(panelPivot, new THREE.BoxGeometry(PW, PT, FBAR), M.frameAlum, [0, 0, PL / 2 - FBAR / 2]);
    addMesh(panelPivot, new THREE.BoxGeometry(PW, PT, FBAR), M.frameAlum, [0, 0, -PL / 2 + FBAR / 2]);
    addMesh(panelPivot, new THREE.BoxGeometry(FBAR, PT, PL - FBAR * 2), M.frameAlum, [-PW / 2 + FBAR / 2, 0, 0]);
    addMesh(panelPivot, new THREE.BoxGeometry(FBAR, PT, PL - FBAR * 2), M.frameAlum, [PW / 2 - FBAR / 2, 0, 0]);
    // Corner reinforcement anodized brackets
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addMesh(
          panelPivot,
          new THREE.BoxGeometry(0.014, PT + 0.001, 0.014),
          M.gunmetal,
          [sx * (PW / 2 - 0.006), 0, sz * (PL / 2 - 0.006)]
        );
      }
    }

    // Dark rear backing substrate
    addMesh(panelPivot, new THREE.BoxGeometry(PW - 0.010, 0.004, PL - 0.010), M.absBlack, [0, -0.002, 0]);

    // Monocrystalline photovoltaic silicon cells surface (facing +Y)
    const cellPlane = new THREE.PlaneGeometry(PW - FBAR * 2 + 0.002, PL - FBAR * 2 + 0.002);
    cellPlane.rotateX(-Math.PI / 2);
    addMesh(panelPivot, cellPlane, M.solarCells, [0, 0.0032, 0], [0, 0, 0], 'solar_pv_array');

    // Tempered anti-reflective glass top cover
    const glassPlane = new THREE.PlaneGeometry(PW - FBAR * 2 + 0.002, PL - FBAR * 2 + 0.002);
    glassPlane.rotateX(-Math.PI / 2);
    addMesh(panelPivot, glassPlane, M.solarGlass, [0, 0.0052, 0], [0, 0, 0], 'solar_glass_layer');

    // Rear IP65 Solar Junction Box underneath panel
    addMesh(panelPivot, new THREE.BoxGeometry(0.042, 0.011, 0.026), M.absBlack, [-0.024, -0.009, -0.018]);
    solarPanel.add(panelPivot);

    // Twin Gusseted Anodized Aluminum Mounting Brackets connecting enclosure top (y = 0.108) to panel underside
    for (const bx of [-0.046, 0.046]) {
      // Base foot bolted onto top of enclosure_body
      addMesh(solarPanel, new THREE.BoxGeometry(0.018, 0.005, 0.054), M.gunmetal, [bx, 0.1105, -0.002]);
      addSocketScrew(solarPanel, bx, 0.1135, 0.016, 0.003, 0.002, 'y');
      addSocketScrew(solarPanel, bx, 0.1135, -0.020, 0.003, 0.002, 'y');
      // Rear tall strut + front short strut
      addMesh(solarPanel, new THREE.BoxGeometry(0.006, 0.056, 0.014), M.gunmetal, [bx, 0.138, -0.016], [-0.14, 0, 0]);
      addMesh(solarPanel, new THREE.BoxGeometry(0.006, 0.024, 0.014), M.gunmetal, [bx, 0.121, 0.018], [0.22, 0, 0]);
      // Cross-pivot stainless bolt on bracket
      addMesh(solarPanel, new THREE.CylinderGeometry(0.0035, 0.0035, 0.014, 12), M.stainlessSteel, [bx, 0.149, 0.002], [0, 0, Math.PI / 2]);
    }
    // Crossbar tying the two solar brackets together
    addMesh(solarPanel, new THREE.CylinderGeometry(0.004, 0.004, 0.098, 12), M.frameAlum, [0, 0.142, -0.010], [0, 0, Math.PI / 2]);

    // UV-resistant black solar cable curving from rear junction box into top PG7 cable gland
    const solarCableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.024, 0.150, -0.004),
      new THREE.Vector3(-0.032, 0.141, -0.016),
      new THREE.Vector3(-0.030, 0.133, -0.012),
      new THREE.Vector3(-0.028, 0.126, -0.008),
    ]);
    addMesh(solarPanel, new THREE.TubeGeometry(solarCableCurve, 20, 0.0025, 10, false), M.rubberBlack);
  }
  scene.add(solarPanel);

  // =========================================================================
  // 6. ANTENNA LORA (antenna_lora) — External 433 MHz Whip + Gold Brass SMA
  // =========================================================================
  const antennaLora = new THREE.Group();
  antennaLora.name = 'antenna_lora';
  {
    const ax = 0.088, ay = 0.094, az = 0.002;
    // Brass SMA Bulkhead Flange + Hex Nut + Washer seated on right shoulder boss
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0068, 0.0068, 0.003, 18), M.rubberBlack, [ax, ay + 0.001, az]);
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0064, 0.0064, 0.004, 6), M.brassGold, [ax, ay + 0.0045, az]);
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0045, 0.0045, 0.009, 18), M.brassGold, [ax, ay + 0.010, az]);
    // Knurled SMA Male Coupling Collar
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0058, 0.0058, 0.0095, 24), M.brassGold, [ax, ay + 0.018, az]);
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0060, 0.0060, 0.0018, 24), M.gunmetal, [ax, ay + 0.0235, az]);

    // Articulated 90-degree swivel knuckle joint
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0062, 0.0062, 0.016, 18), M.absBlack, [ax, ay + 0.032, az]);
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0044, 0.0044, 0.013, 14), M.gunmetal, [ax, ay + 0.036, az], [0, 0, Math.PI / 2]);

    // Ribbed rubber grip boot + lime tactical band
    for (let i = 0; i < 4; i++) {
      addMesh(antennaLora, new THREE.CylinderGeometry(0.0064, 0.0064, 0.0022, 18), M.rubberBlack, [ax, ay + 0.044 + i * 0.0042, az]);
    }
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0060, 0.0060, 0.0038, 20), M.antennaAccent, [ax, ay + 0.062, az]);

    // Tapered Matte Black 433 MHz Fiberglass Whip (reaching y ≈ +0.305)
    addMesh(antennaLora, new THREE.CylinderGeometry(0.0032, 0.0058, 0.145, 22), M.absBlack, [ax, ay + 0.137, az], [0, 0, 0], 'antenna_whip_rod');
    // Rounded tip dome
    addMesh(antennaLora, new THREE.SphereGeometry(0.0032, 16, 12), M.absBlack, [ax, ay + 0.2095, az]);
  }
  scene.add(antennaLora);

  // =========================================================================
  // 7. ACOUSTIC MEMBRANE (acoustic_membrane) — Waterproof ePTFE Port & Grill
  // =========================================================================
  const acousticMembrane = new THREE.Group();
  acousticMembrane.name = 'acoustic_membrane';
  {
    const mx = -0.027, my = -0.1095, mz = 0.008;
    // Black anodized threaded acoustic housing bezel (hex outer collar)
    addMesh(acousticMembrane, new THREE.CylinderGeometry(0.0136, 0.0142, 0.0055, 6), M.gunmetal, [mx, my + 0.001, mz]);
    addMesh(acousticMembrane, new THREE.CylinderGeometry(0.0114, 0.0114, 0.0062, 24), M.absBlack, [mx, my - 0.0005, mz]);

    // Bright White Porous Hydrophobic ePTFE Membrane seated right behind the micro-grill so it is unmistakably visible!
    addMesh(
      acousticMembrane,
      new THREE.CylinderGeometry(0.0094, 0.0094, 0.0020, 28),
      M.eptfe,
      [mx, my - 0.0036, mz],
      [0, 0, 0],
      'eptfe_white_membrane'
    );

    // Protective slim dark-metallic micro-grill ring + crossbars right over white ePTFE disc
    for (const r of [0.0095, 0.0054]) {
      const ring = new THREE.TorusGeometry(r, 0.00052, 8, 28);
      ring.rotateX(Math.PI / 2);
      addMesh(acousticMembrane, ring, M.gunmetal, [mx, my - 0.0049, mz]);
    }
    for (let a = 0; a < 3; a++) {
      addMesh(
        acousticMembrane,
        new THREE.BoxGeometry(0.0186, 0.00075, 0.00075),
        M.gunmetal,
        [mx, my - 0.0049, mz],
        [0, (a * Math.PI) / 3, 0]
      );
    }
  }
  scene.add(acousticMembrane);

  // =========================================================================
  // 8 & 9. RATCHET STRAPS (ratchet_strap_top & ratchet_strap_bottom)
  // =========================================================================
  function buildRatchetStrap(name, yPos) {
    const grp = new THREE.Group();
    grp.name = name;

    // Sample the EXACT trunk surface + 5.5 mm clearance around all 360° (ZERO bark clipping!)
    const beltPts = [];
    const beltNormals = [];
    const startAngle = Math.atan2(-0.081, -0.048 - TRUNK_Z);
    const endAngle = Math.atan2(0.081, -0.048 - TRUNK_Z);
    const totalArc = -(Math.PI * 2 - (endAngle - startAngle));
    const segs = 72;

    // Smooth entry point inside left enclosure strap guide loop
    beltPts.push(new THREE.Vector3(-0.079, yPos, -0.044));
    beltNormals.push(new THREE.Vector3(-0.92, 0, 0.39).normalize());

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const ang = startAngle + t * totalArc;
      // Take max trunk radius across strap vertical width (yPos ± 14mm) so top/bottom edges of webbing NEVER clip bark!
      const sMid = sampleTrunkSurface(yPos, ang);
      const sTop = sampleTrunkSurface(yPos + 0.014, ang);
      const sBot = sampleTrunkSurface(yPos - 0.014, ang);
      const maxR = Math.max(sMid.r, sTop.r, sBot.r) + 0.0055;
      const swayX = sMid.swayX;

      // Smoothly blend start/end angles into the enclosure side guide loops at x = ±0.081, z = -0.048
      let px = Math.sin(ang) * maxR + swayX;
      let pz = TRUNK_Z + Math.cos(ang) * maxR;
      const edgeBlend = Math.min(t * 9, (1 - t) * 9, 1.0);
      if (t < 0.12) {
        const b = smoothstepLocal(t / 0.12);
        px = -0.081 * (1 - b) + px * b;
        pz = -0.048 * (1 - b) + pz * b;
      } else if (t > 0.88) {
        const b = smoothstepLocal((1 - t) / 0.12);
        px = 0.081 * (1 - b) + px * b;
        pz = -0.048 * (1 - b) + pz * b;
      }
      void edgeBlend;

      beltPts.push(new THREE.Vector3(px, yPos, pz));
      beltNormals.push(new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang)).normalize());
    }

    // Smooth exit point inside right enclosure strap guide loop
    beltPts.push(new THREE.Vector3(0.079, yPos, -0.044));
    beltNormals.push(new THREE.Vector3(0.92, 0, 0.39).normalize());

    function smoothstepLocal(x) {
      const c = Math.max(0, Math.min(1, x));
      return c * c * (3 - 2 * c);
    }

    // Build custom extruded flat webbing ribbon geometry (width 26 mm, thickness 3.2 mm)
    const halfBandH = 0.013;
    const thick = 0.0032;
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];

    const nPts = beltPts.length;
    let accLen = 0;
    for (let i = 0; i < nPts; i++) {
      if (i > 0) accLen += beltPts[i].distanceTo(beltPts[i - 1]);
      const p = beltPts[i];
      const n = beltNormals[i];
      const u = accLen * 12;
      const outP = p.clone().addScaledVector(n, thick * 0.75);
      const inP = p.clone().addScaledVector(n, -thick * 0.25);

      const ring = [
        [outP.x, outP.y + halfBandH, outP.z, n.x, n.y, n.z, 0, u],
        [outP.x, outP.y - halfBandH, outP.z, n.x, n.y, n.z, 1, u],
        [inP.x, inP.y - halfBandH, inP.z, -n.x, -n.y, -n.z, 1, u],
        [inP.x, inP.y + halfBandH, inP.z, -n.x, -n.y, -n.z, 0, u],
      ];
      for (const v of ring) {
        positions.push(v[0], v[1], v[2]);
        normals.push(v[3], v[4], v[5]);
        uvs.push(v[6], v[7]);
      }
      if (i < nPts - 1) {
        const b = i * 4;
        const nb = (i + 1) * 4;
        for (let k = 0; k < 4; k++) {
          const k2 = (k + 1) % 4;
          indices.push(b + k, b + k2, nb + k);
          indices.push(b + k2, nb + k2, nb + k);
        }
      }
    }
    const strapGeom = new THREE.BufferGeometry();
    strapGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    strapGeom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    strapGeom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    strapGeom.setIndex(indices);
    strapGeom.computeVertexNormals();
    addMesh(grp, strapGeom, M.strapNylon, [0, 0, 0], [0, 0, 0], `${name}_webbing`);

    // Detailed Mechanical Ratchet Buckle seated flush on the exact local trunk+strap radius
    const buckleAng = -Math.PI * 0.52;
    const bSurf = sampleTrunkSurface(yPos, buckleAng);
    const bSurfBot = sampleTrunkSurface(yPos - 0.014, buckleAng);
    const bRad = Math.max(bSurf.r, bSurfBot.r) + 0.011;
    const buckle = new THREE.Group();
    buckle.position.set(
      Math.sin(buckleAng) * bRad + bSurf.swayX,
      yPos,
      TRUNK_Z + Math.cos(buckleAng) * bRad
    );
    buckle.rotation.y = buckleAng;

    // Stamped gunmetal steel U-frame chassis
    addMesh(buckle, new THREE.BoxGeometry(0.056, 0.034, 0.004), M.gunmetal, [0, 0, -0.003]);
    addMesh(buckle, new THREE.BoxGeometry(0.056, 0.0035, 0.020), M.gunmetal, [0, 0.0165, 0.005]);
    addMesh(buckle, new THREE.BoxGeometry(0.056, 0.0035, 0.020), M.gunmetal, [0, -0.0165, 0.005]);

    // Slotted central steel drum spindle + rolled webbing layer
    addMesh(buckle, new THREE.CylinderGeometry(0.0068, 0.0068, 0.032, 16), M.stainlessSteel, [0.002, 0, 0.007]);
    addMesh(buckle, new THREE.CylinderGeometry(0.0088, 0.0088, 0.025, 16), M.strapNylon, [0.002, 0, 0.007]);

    // Dual serrated ratchet gear wheels
    for (const gy of [-0.0135, 0.0135]) {
      addMesh(buckle, new THREE.CylinderGeometry(0.0115, 0.0115, 0.0028, 12), M.stainlessSteel, [0.002, gy, 0.007]);
    }

    // Spring-loaded locking pawl bar + release slider
    addMesh(buckle, new THREE.BoxGeometry(0.008, 0.030, 0.005), M.stainlessSteel, [-0.014, 0, 0.009]);
    addMesh(buckle, new THREE.CylinderGeometry(0.0025, 0.0025, 0.038, 10), M.stainlessSteel, [-0.022, 0, 0.006]);

    // Articulated ratchet crank handle with rubberized olive-charcoal tactical grip
    const handle = new THREE.Group();
    handle.position.set(0.002, 0, 0.007);
    handle.rotation.y = 0.22;
    addMesh(handle, new THREE.BoxGeometry(0.044, 0.0032, 0.012), M.gunmetal, [0.018, 0.0185, 0.005]);
    addMesh(handle, new THREE.BoxGeometry(0.044, 0.0032, 0.012), M.gunmetal, [0.018, -0.0185, 0.005]);
    addMesh(handle, new THREE.CylinderGeometry(0.0056, 0.0056, 0.041, 14), M.rubberBlack, [0.038, 0, 0.008]);
    addMesh(handle, new THREE.BoxGeometry(0.014, 0.024, 0.005), M.petgDarkOlive, [0.022, 0, 0.008]);
    buckle.add(handle);

    grp.add(buckle);
    return grp;
  }
  scene.add(buildRatchetStrap('ratchet_strap_top', 0.058));
  scene.add(buildRatchetStrap('ratchet_strap_bottom', -0.058));

  // =========================================================================
  // 10. ALUMINUM VIBRATION COUPLING PLATE (aluminum_plate)
  // =========================================================================
  const aluminumPlate = new THREE.Group();
  aluminumPlate.name = 'aluminum_plate';
  {
    const px = -0.006, py = -0.002, pz = -0.0338;
    const plateShape = roundedRectShape(0.042, 0.042, 0.0035);
    const plateGeom = new THREE.ExtrudeGeometry(plateShape, {
      depth: 0.0036,
      bevelEnabled: true,
      bevelThickness: 0.0005,
      bevelSize: 0.0005,
      bevelSegments: 2,
    });
    projectHorizontalLayerUVs(plateGeom, 24);
    addMesh(aluminumPlate, plateGeom, M.brushedAlum, [px, py, pz - 0.0018], [0, 0, 0], 'aluminum_plate_body');
    // 4 M3 stainless steel countersunk mounting bolts anchoring plate into rear saddle wall
    for (const [dx, dy] of [
      [-0.016, 0.016],
      [0.016, 0.016],
      [-0.016, -0.016],
      [0.016, -0.016],
    ]) {
      addSocketScrew(aluminumPlate, px + dx, py + dy, pz + 0.0024, 0.0024, 0.0015, 'z');
    }
  }
  scene.add(aluminumPlate);

  // =========================================================================
  // 11. IMU MPU6050 (imu_mpu6050) — Mounted Directly on Aluminum Plate
  // =========================================================================
  const imuMpu6050 = new THREE.Group();
  imuMpu6050.name = 'imu_mpu6050';
  {
    const ix = -0.006, iy = -0.002, iz = -0.0302;
    // Royal-blue GY-521 PCB (21 x 16 x 1.6 mm)
    addMesh(imuMpu6050, new THREE.BoxGeometry(0.021, 0.016, 0.0016), M.mpuPcb, [ix, iy, iz]);
    addMesh(imuMpu6050, new THREE.PlaneGeometry(0.0205, 0.0155), M.mpuPcb, [ix, iy, iz + 0.00085]);
    // Central QFN-24 MPU-6050 MEMS Chip
    addMesh(imuMpu6050, new THREE.BoxGeometry(0.0044, 0.0044, 0.0012), M.icBlack, [ix, iy + 0.0005, iz + 0.0014]);
    // Pin-1 white marker dot
    addMesh(imuMpu6050, new THREE.CylinderGeometry(0.00045, 0.00045, 0.0003, 8), M.whiteInsulator, [ix - 0.0014, iy + 0.0018, iz + 0.0020], [Math.PI / 2, 0, 0]);
    // Tiny voltage regulator + SMD caps
    addMesh(imuMpu6050, new THREE.BoxGeometry(0.0028, 0.0018, 0.0010), M.icBlack, [ix + 0.0055, iy + 0.003, iz + 0.0012]);
    addMesh(imuMpu6050, new THREE.BoxGeometry(0.0018, 0.0010, 0.0008), M.capacitorAmber, [ix - 0.0055, iy + 0.003, iz + 0.0011]);
    // 8-pin gold header along bottom edge
    addPinHeader(imuMpu6050, 8, 0.0022, [ix, iy - 0.0062, iz + 0.0018], 'x', 0.0052, 'z');
    // 2 Brass M2.5 mounting screws rigidly locking PCB to aluminum plate
    addSocketScrew(imuMpu6050, ix - 0.008, iy + 0.0055, iz + 0.0014, 0.0016, 0.0012, 'z');
    addSocketScrew(imuMpu6050, ix + 0.008, iy + 0.0055, iz + 0.0014, 0.0016, 0.0012, 'z');
  }
  scene.add(imuMpu6050);

  // =========================================================================
  // 12. ESP32-S3-WROOM-1 MAIN PCB (pcb_esp32s3)
  // =========================================================================
  const pcbEsp32 = new THREE.Group();
  pcbEsp32.name = 'pcb_esp32s3';
  {
    const ex = -0.032, ey = 0.054, ez = -0.006;
    // Main forest-green FR4 PCB (56 x 64 x 1.8 mm)
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.056, 0.064, 0.0018), M.esp32PcbEdge, [ex, ey, ez]);
    addMesh(pcbEsp32, new THREE.PlaneGeometry(0.0556, 0.0636), M.esp32Pcb, [ex, ey, ez + 0.00095], [0, 0, 0], 'esp32_pcb_front');

    // ESP32-S3-WROOM-1 (N16R8) Module mounted on upper center
    // Black carrier substrate
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.0185, 0.0258, 0.0010), M.icBlack, [ex, ey + 0.012, ez + 0.0014]);
    // Brushed Nickel-Silver RF Metal Shield Can with laser-etched label
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.018, 0.018, 0.0032), M.stainlessSteel, [ex, ey + 0.0085, ez + 0.0032]);
    addMesh(pcbEsp32, new THREE.PlaneGeometry(0.0176, 0.0176), M.esp32Shield, [ex, ey + 0.0085, ez + 0.0049], [0, 0, 0], 'esp32_rf_shield');
    // Gold PCB meander Wi-Fi/BLE antenna section at top of WROOM module
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.014, 0.0012, 0.0005), M.brassGold, [ex, ey + 0.0235, ez + 0.0020]);
    for (let k = -2; k <= 2; k++) {
      addMesh(pcbEsp32, new THREE.BoxGeometry(0.0011, 0.0052, 0.0005), M.brassGold, [ex + k * 0.0028, ey + 0.021, ez + 0.0020]);
    }

    // Dual 16-pin black/gold header strips left & right
    addPinHeader(pcbEsp32, 16, 0.00254, [ex - 0.023, ey, ez + 0.002], 'y', 0.0065, 'z');
    addPinHeader(pcbEsp32, 16, 0.00254, [ex + 0.023, ey, ez + 0.002], 'y', 0.0065, 'z');

    // Silver USB-C Debug/Programming Port at bottom edge
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.0092, 0.0074, 0.0034), M.stainlessSteel, [ex, ey - 0.029, ez + 0.0025]);
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.0068, 0.0022, 0.0016), M.icBlack, [ex, ey - 0.0322, ez + 0.0025]);

    // BOOT & RST Tactile Micro-Buttons positioned cleanly below silkscreen text, flanking USB-C port
    for (const bx of [ex - 0.012, ex + 0.012]) {
      addMesh(pcbEsp32, new THREE.BoxGeometry(0.0040, 0.0032, 0.0018), M.stainlessSteel, [bx, ey - 0.022, ez + 0.0018]);
      addMesh(pcbEsp32, new THREE.CylinderGeometry(0.0011, 0.0011, 0.0014, 10), M.absBlack, [bx, ey - 0.022, ez + 0.0031], [Math.PI / 2, 0, 0]);
    }

    // Secondary ICs cleanly placed below text band & flanking USB-UART region (zero overlap on silkscreen!)
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.0046, 0.0046, 0.0014), M.icBlack, [ex, ey - 0.019, ez + 0.0016]);
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.0038, 0.0024, 0.0012), M.stainlessSteel, [ex + 0.014, ey + 0.005, ez + 0.0015]);
    addMesh(pcbEsp32, new THREE.BoxGeometry(0.0032, 0.0020, 0.0014), M.capacitorAmber, [ex - 0.014, ey + 0.005, ez + 0.0016]);

    // Active Glowing Edge-AI Status LED (aligned with front lid light-pipe!)
    addMesh(
      pcbEsp32,
      new THREE.BoxGeometry(0.0028, 0.0020, 0.0016),
      M.ledGreenGlow,
      [-0.046, 0.072, ez + 0.0018],
      [0, 0, 0],
      'status_led_pcb'
    );

    // 4 Corner PCB mounting screws into brass standoffs
    for (const [sx, sy] of [
      [-0.056, 0.082],
      [-0.008, 0.082],
      [-0.056, 0.026],
      [-0.008, 0.026],
    ]) {
      addSocketScrew(pcbEsp32, sx, sy, ez + 0.0016, 0.0018, 0.0012, 'z');
    }
  }
  scene.add(pcbEsp32);

  // =========================================================================
  // 13. LORA SX1278 433 MHz MODULE (module_lora_sx1278)
  // =========================================================================
  const moduleLora = new THREE.Group();
  moduleLora.name = 'module_lora_sx1278';
  {
    const lx = 0.038, ly = 0.070, lz = -0.006;
    // Teal Ra-02 carrier PCB (26 x 32 x 1.6 mm)
    addMesh(moduleLora, new THREE.BoxGeometry(0.026, 0.032, 0.0016), M.loraPcb, [lx, ly, lz]);
    // Stamped silver SX1278 RF Shield Can
    addMesh(moduleLora, new THREE.BoxGeometry(0.017, 0.017, 0.0034), M.stainlessSteel, [lx, ly + 0.002, lz + 0.0024]);
    addMesh(moduleLora, new THREE.PlaneGeometry(0.0166, 0.0166), M.loraShield, [lx, ly + 0.002, lz + 0.0042], [0, 0, 0], 'lora_rf_shield');
    // Brass IPEX / U.FL micro-coaxial connector on top-right
    addMesh(moduleLora, new THREE.CylinderGeometry(0.0022, 0.0022, 0.0022, 12), M.brassGold, [lx + 0.0085, ly + 0.012, lz + 0.0018], [Math.PI / 2, 0, 0]);
    // 8 gold SPI header pins on left edge
    addPinHeader(moduleLora, 8, 0.00254, [lx - 0.0105, ly, lz + 0.0018], 'y', 0.0055, 'z');
    // Tiny orange TX indicator LED
    addMesh(moduleLora, new THREE.BoxGeometry(0.0022, 0.0014, 0.0012), M.ledAmberGlow, [lx + 0.007, ly - 0.011, lz + 0.0015], [0, 0, 0], 'lora_tx_led');
    // Corner screws
    for (const [sx, sy] of [[0.027, 0.083], [0.049, 0.083], [0.027, 0.057], [0.049, 0.057]]) {
      addSocketScrew(moduleLora, sx, sy, lz + 0.0014, 0.0014, 0.001, 'z');
    }
  }
  scene.add(moduleLora);

  // =========================================================================
  // 14. BME280 MICROCLIMATE SENSOR (sensor_bme280) — Near Right Louver Vent
  // =========================================================================
  const sensorBme280 = new THREE.Group();
  sensorBme280.name = 'sensor_bme280';
  {
    const bx = 0.046, by = 0.038, bz = 0.004;
    // Purple GY-BME280 Breakout PCB (15 x 13 x 1.6 mm)
    addMesh(sensorBme280, new THREE.BoxGeometry(0.015, 0.013, 0.0016), M.bmePcb, [bx, by, bz]);
    addMesh(sensorBme280, new THREE.PlaneGeometry(0.0146, 0.0126), M.bmePcb, [bx, by, bz + 0.00085]);
    // Iconic silver metal-lid Bosch BME280 sensor package + pinpoint vent aperture
    addMesh(sensorBme280, new THREE.BoxGeometry(0.0034, 0.0034, 0.0014), M.stainlessSteel, [bx + 0.0015, by + 0.0005, bz + 0.0014]);
    addMesh(sensorBme280, new THREE.CylinderGeometry(0.00045, 0.00045, 0.0003, 10), M.icBlack, [bx + 0.0022, by + 0.0011, bz + 0.00215], [Math.PI / 2, 0, 0]);
    // 4-pin I2C gold header
    addPinHeader(sensorBme280, 4, 0.00254, [bx - 0.0052, by, bz + 0.0016], 'y', 0.005, 'z');
    // Standoff bracket anchoring near louver airflow
    addMesh(sensorBme280, new THREE.CylinderGeometry(0.0018, 0.0018, 0.038, 8), M.brassGold, [bx + 0.0048, by - 0.004, bz - 0.019], [Math.PI / 2, 0, 0]);
  }
  scene.add(sensorBme280);

  // =========================================================================
  // 15. GAS / SMOLDERING SMOKE SENSOR (sensor_gas) — SGP40 / MQ-7 near Louver
  // =========================================================================
  const sensorGas = new THREE.Group();
  sensorGas.name = 'sensor_gas';
  {
    const gx = 0.045, gy = 0.009, gz = -0.006;
    // Crimson/Dark Red Gas Sensor Carrier PCB (22 x 26 x 1.6 mm)
    addMesh(sensorGas, new THREE.BoxGeometry(0.022, 0.026, 0.0016), M.gasPcb, [gx, gy, gz]);
    // Cylindrical Stainless-Steel Fine Mesh MQ-7 Gas Sensing Cap
    addMesh(sensorGas, new THREE.CylinderGeometry(0.0086, 0.0090, 0.0036, 24), M.absBlack, [gx, gy + 0.003, gz + 0.0026], [Math.PI / 2, 0, 0]);
    addMesh(sensorGas, new THREE.CylinderGeometry(0.0074, 0.0078, 0.0115, 24), M.gasMesh, [gx, gy + 0.003, gz + 0.0095], [Math.PI / 2, 0, 0], 'gas_sensor_mesh_cap');
    // Rim bezel ring on top of mesh cap
    const rim = new THREE.TorusGeometry(0.0073, 0.0008, 8, 24);
    addMesh(sensorGas, rim, M.stainlessSteel, [gx, gy + 0.003, gz + 0.0152]);
    // Secondary miniature SGP40 VOC/smoke SMD MEMS chip right below mesh cap
    addMesh(sensorGas, new THREE.BoxGeometry(0.0042, 0.0042, 0.0014), M.whiteInsulator, [gx - 0.005, gy - 0.0085, gz + 0.0015]);
    addMesh(sensorGas, new THREE.BoxGeometry(0.0026, 0.0026, 0.0004), M.stainlessSteel, [gx - 0.005, gy - 0.0085, gz + 0.0023]);
    // Blue multi-turn calibration trimpot + brass screw
    addMesh(sensorGas, new THREE.BoxGeometry(0.0056, 0.0056, 0.0042), M.trimpotBlue, [gx + 0.0052, gy - 0.0082, gz + 0.0029]);
    addMesh(sensorGas, new THREE.CylinderGeometry(0.0012, 0.0012, 0.0012, 12), M.brassGold, [gx + 0.0052, gy - 0.0082, gz + 0.0052], [Math.PI / 2, 0, 0]);
    // 4-pin header
    addPinHeader(sensorGas, 4, 0.00254, [gx - 0.0085, gy - 0.002, gz + 0.0018], 'y', 0.005, 'z');
    // Twin rear standoffs
    for (const sy of [-0.010, 0.010]) {
      addMesh(sensorGas, new THREE.CylinderGeometry(0.0018, 0.0018, 0.028, 6), M.brassGold, [gx + 0.008, gy + sy, gz - 0.015], [Math.PI / 2, 0, 0]);
    }
  }
  scene.add(sensorGas);

  // =========================================================================
  // 16. MOSFET POWER GATE (mosfet_irlz44n) — Authentic TO-220 Package
  // =========================================================================
  const mosfetIrlz = new THREE.Group();
  mosfetIrlz.name = 'mosfet_irlz44n';
  {
    const fx = 0.022, fy = 0.011, fz = -0.008;
    // Compact dark-green breakout carrier pad
    addMesh(mosfetIrlz, new THREE.BoxGeometry(0.013, 0.022, 0.0016), M.ldoPcb, [fx, fy, fz - 0.002]);
    // Brushed metallic TO-220 heatsink tab with circular mounting hole
    const tabShape = roundedRectShape(0.0102, 0.0072, 0.0008);
    const tabHole = new THREE.Path();
    tabHole.absarc(0, 0.0004, 0.0019, 0, Math.PI * 2, true);
    tabShape.holes.push(tabHole);
    const tabGeom = new THREE.ExtrudeGeometry(tabShape, { depth: 0.0014, bevelEnabled: false });
    addMesh(mosfetIrlz, tabGeom, M.stainlessSteel, [fx, fy + 0.0078, fz + 0.0002]);

    // Molded Black Epoxy TO-220 Body with laser-etched "IRLZ44N" face
    addMesh(mosfetIrlz, new THREE.BoxGeometry(0.0102, 0.0094, 0.0046), M.icBlack, [fx, fy + 0.0002, fz + 0.0022]);
    addMesh(mosfetIrlz, new THREE.PlaneGeometry(0.0098, 0.0090), M.mosfetBody, [fx, fy + 0.0002, fz + 0.0046], [0, 0, 0], 'mosfet_label_face');

    // 3 Tinned-Copper Legs (Gate, Drain, Source) bending cleanly into PCB pads
    for (const lx of [-0.0026, 0, 0.0026]) {
      addMesh(mosfetIrlz, new THREE.BoxGeometry(0.0011, 0.0068, 0.0007), M.stainlessSteel, [fx + lx, fy - 0.0072, fz + 0.0022]);
      addMesh(mosfetIrlz, new THREE.BoxGeometry(0.0011, 0.0008, 0.0038), M.stainlessSteel, [fx + lx, fy - 0.0102, fz + 0.0004]);
      addMesh(mosfetIrlz, new THREE.CylinderGeometry(0.0012, 0.0012, 0.0008, 10), M.brassGold, [fx + lx, fy - 0.0102, fz - 0.0012], [Math.PI / 2, 0, 0]);
    }
    // Rear standoff
    addMesh(mosfetIrlz, new THREE.CylinderGeometry(0.0018, 0.0018, 0.025, 6), M.brassGold, [fx, fy + 0.007, fz - 0.015], [Math.PI / 2, 0, 0]);
  }
  scene.add(mosfetIrlz);

  // =========================================================================
  // 17. INMP441 DIGITAL I2S MEMS MICROPHONE (mic_inmp441)
  // =========================================================================
  const micInmp = new THREE.Group();
  micInmp.name = 'mic_inmp441';
  {
    const mx = -0.027, my = -0.094, mz = 0.008;
    // Soft grey/dark acoustic sealing grommet ring coupling mic to bottom acoustic_membrane
    addMesh(micInmp, new THREE.CylinderGeometry(0.0092, 0.0096, 0.009, 24), M.rubberBlack, [mx, my - 0.0065, mz]);
    // Circular Matte-Black INMP441 Breakout PCB (Ø 16.4 mm, horizontal facing downward acoustic port!)
    addMesh(micInmp, new THREE.CylinderGeometry(0.0084, 0.0084, 0.0018, 28), M.micPcb, [mx, my, mz]);
    // Gold perimeter silkscreen & acoustic port shield on top
    addMesh(micInmp, new THREE.BoxGeometry(0.0054, 0.0016, 0.0044), M.brassGold, [mx, my + 0.0016, mz]);
    addMesh(micInmp, new THREE.CylinderGeometry(0.0009, 0.0009, 0.0022, 12), M.icBlack, [mx, my - 0.0008, mz]);
    // 6 Vertical Gold I2S Header Pins rising from edge of circular PCB
    for (let i = 0; i < 6; i++) {
      const ang = -0.9 + (i / 5) * 1.8;
      const px = mx + Math.sin(ang) * 0.0066;
      const pz = mz - Math.cos(ang) * 0.0066;
      addMesh(micInmp, new THREE.BoxGeometry(0.0008, 0.0072, 0.0008), M.brassGold, [px, my + 0.0042, pz]);
      addMesh(micInmp, new THREE.CylinderGeometry(0.0011, 0.0011, 0.0006, 10), M.brassGold, [px, my + 0.0011, pz]);
    }
  }
  scene.add(micInmp);

  // =========================================================================
  // 18. MPPT SOLAR CHARGER (charger_cn3791)
  // =========================================================================
  const chargerCn = new THREE.Group();
  chargerCn.name = 'charger_cn3791';
  {
    const cx = -0.044, cy = -0.032, cz = -0.006;
    // Deep-blue MPPT Charger PCB (32 x 24 x 1.6 mm)
    addMesh(chargerCn, new THREE.BoxGeometry(0.032, 0.024, 0.0016), M.chargerPcb, [cx, cy, cz]);
    // Bright Green 2-Pin Solar Screw Terminal Block on upper-left
    addMesh(chargerCn, new THREE.BoxGeometry(0.011, 0.0085, 0.0085), M.terminalGreen, [cx - 0.009, cy + 0.006, cz + 0.005]);
    for (const tx of [-0.0115, -0.0065]) {
      addMesh(chargerCn, new THREE.CylinderGeometry(0.0018, 0.0018, 0.002, 12), M.stainlessSteel, [cx + tx, cy + 0.006, cz + 0.0095], [Math.PI / 2, 0, 0]);
    }
    // Chunky Black Shielded SMD Power Inductor (4R7 / 10uH)
    addMesh(chargerCn, new THREE.BoxGeometry(0.0082, 0.0082, 0.0054), M.icBlack, [cx + 0.0065, cy + 0.004, cz + 0.0035]);
    addMesh(chargerCn, new THREE.CylinderGeometry(0.0032, 0.0032, 0.0056, 16), M.gunmetal, [cx + 0.0065, cy + 0.004, cz + 0.0035], [Math.PI / 2, 0, 0]);
    // SSOP-10 CN3791 MPPT Controller IC
    addMesh(chargerCn, new THREE.BoxGeometry(0.0054, 0.0042, 0.0016), M.icBlack, [cx - 0.001, cy - 0.005, cz + 0.0016]);
    // Electrolytic filter capacitor (silver top + black sleeve)
    addMesh(chargerCn, new THREE.CylinderGeometry(0.0034, 0.0034, 0.0068, 16), M.absBlack, [cx + 0.0095, cy - 0.0062, cz + 0.0042], [Math.PI / 2, 0, 0]);
    addMesh(chargerCn, new THREE.CylinderGeometry(0.0032, 0.0032, 0.0006, 16), M.stainlessSteel, [cx + 0.0095, cy - 0.0062, cz + 0.0076], [Math.PI / 2, 0, 0]);
    // Amber & Green charging LEDs
    addMesh(chargerCn, new THREE.BoxGeometry(0.002, 0.0014, 0.0012), M.ledAmberGlow, [cx - 0.011, cy - 0.0075, cz + 0.0014]);
    addMesh(chargerCn, new THREE.BoxGeometry(0.002, 0.0014, 0.0012), M.ledGreenGlow, [cx - 0.007, cy - 0.0075, cz + 0.0014]);
    // Corner screws
    for (const [sx, sy] of [[-0.057, -0.022], [-0.031, -0.022], [-0.057, -0.042], [-0.031, -0.042]]) {
      addSocketScrew(chargerCn, sx, sy, cz + 0.0014, 0.0013, 0.001, 'z');
    }
  }
  scene.add(chargerCn);

  // =========================================================================
  // 19. LDO 3.3V REGULATOR (ldo_ht7333)
  // =========================================================================
  const ldoHt7333 = new THREE.Group();
  ldoHt7333.name = 'ldo_ht7333';
  {
    const rx = -0.044, ry = -0.062, rz = -0.006;
    // Emerald Green Mini Regulator PCB (22 x 18 x 1.6 mm)
    addMesh(ldoHt7333, new THREE.BoxGeometry(0.022, 0.018, 0.0016), M.ldoPcb, [rx, ry, rz]);
    // Authentic SOT-89 HT7333-A Ultra-Low-Iq LDO Chip + Copper Heatsink Tab
    addMesh(ldoHt7333, new THREE.BoxGeometry(0.0052, 0.0036, 0.0018), M.icBlack, [rx, ry + 0.001, rz + 0.0018]);
    addMesh(ldoHt7333, new THREE.BoxGeometry(0.0022, 0.0022, 0.0008), M.stainlessSteel, [rx, ry + 0.0032, rz + 0.0014]);
    for (const lx of [-0.0018, 0, 0.0018]) {
      addMesh(ldoHt7333, new THREE.BoxGeometry(0.0008, 0.0020, 0.0006), M.stainlessSteel, [rx + lx, ry - 0.0016, rz + 0.0012]);
    }
    // Input & Output 10uF Electrolytic Decoupling Capacitors
    for (const dx of [-0.0068, 0.0068]) {
      addMesh(ldoHt7333, new THREE.CylinderGeometry(0.0026, 0.0026, 0.0056, 14), M.absBlack, [rx + dx, ry + 0.001, rz + 0.0036], [Math.PI / 2, 0, 0]);
      addMesh(ldoHt7333, new THREE.CylinderGeometry(0.0024, 0.0024, 0.0005, 14), M.stainlessSteel, [rx + dx, ry + 0.001, rz + 0.0064], [Math.PI / 2, 0, 0]);
    }
    // Yellow tantalum filter cap + 3-pin power header + corner M2 screws
    addMesh(ldoHt7333, new THREE.BoxGeometry(0.0034, 0.0020, 0.0014), M.capacitorAmber, [rx, ry - 0.0044, rz + 0.0015]);
    addPinHeader(ldoHt7333, 3, 0.00254, [rx, ry - 0.0068, rz + 0.0018], 'x', 0.005, 'z');
    for (const [sx, sy] of [[-0.052, -0.055], [-0.036, -0.055], [-0.052, -0.069], [-0.036, -0.069]]) {
      addSocketScrew(ldoHt7333, sx, sy, rz + 0.0013, 0.0012, 0.0009, 'z');
    }
  }
  scene.add(ldoHt7333);

  // =========================================================================
  // 20 & 21. TWO 18650 LI-ION BATTERIES (battery_18650_a & battery_18650_b)
  // =========================================================================
  function buildBattery18650(name, bx, by, bz) {
    const grp = new THREE.Group();
    grp.name = name;

    // Main cylindrical PVC blue cell body (Ø 18.4 mm x 64.2 mm) — rotated PI so u=0.5 label faces +Z!
    const body = new THREE.CylinderGeometry(0.0092, 0.0092, 0.0628, 32, 1, false);
    body.rotateY(Math.PI);
    addMesh(grp, body, M.batteryBlue, [bx, by, bz], [0, 0, 0], `${name}_cell`);

    // Subtle top crimp groove & rolled blue PVC top shoulder
    addMesh(grp, new THREE.TorusGeometry(0.0087, 0.0006, 8, 28), M.batteryBlue, [bx, by + 0.0298, bz], [Math.PI / 2, 0, 0]);
    // White PVC insulating top ring
    addMesh(grp, new THREE.CylinderGeometry(0.0082, 0.0086, 0.0012, 24), M.whiteInsulator, [bx, by + 0.0315, bz]);
    // Nickel-plated Positive (+) button terminal
    addMesh(grp, new THREE.CylinderGeometry(0.0042, 0.0046, 0.0024, 20), M.stainlessSteel, [bx, by + 0.0326, bz]);
    // Nickel-plated Negative (-) flat terminal base
    addMesh(grp, new THREE.CylinderGeometry(0.0080, 0.0080, 0.0012, 24), M.stainlessSteel, [bx, by - 0.0316, bz]);

    return grp;
  }
  scene.add(buildBattery18650('battery_18650_a', 0.019, -0.056, -0.006));
  scene.add(buildBattery18650('battery_18650_b', 0.043, -0.056, -0.006));

  // =========================================================================
  // INTERNAL COLOR-CODED WIRING HARNESS (wiring_harness — clean routing!)
  // =========================================================================
  const wiringHarness = new THREE.Group();
  wiringHarness.name = 'wiring_harness';
  {
    function routeWire(points, radius, mat) {
      const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
      addMesh(wiringHarness, new THREE.TubeGeometry(curve, 24, radius, 8, false), mat);
    }

    // 1. Solar Power In (Red & Black routed cleanly INSIDE top-left corner boss to CN3791 screw terminal)
    routeWire(
      [[-0.028, 0.104, -0.008], [-0.044, 0.094, -0.015], [-0.064, 0.072, -0.015], [-0.065, 0.015, -0.014], [-0.063, -0.020, -0.008], [-0.055, -0.025, 0.001]],
      0.0012,
      M.wireRed
    );
    routeWire(
      [[-0.028, 0.104, -0.011], [-0.042, 0.092, -0.018], [-0.062, 0.070, -0.018], [-0.063, 0.014, -0.018], [-0.059, -0.022, -0.011], [-0.051, -0.025, 0.001]],
      0.0012,
      M.wireBlack
    );

    // 2. Battery Power Bus (Charger -> Dual 18650 Sled -> LDO HT7333)
    routeWire(
      [[-0.030, -0.026, -0.003], [-0.010, -0.026, -0.012], [0.006, -0.024, -0.010], [0.019, -0.023, -0.008]],
      0.00125,
      M.wireRed
    );
    routeWire(
      [[-0.030, -0.038, -0.003], [-0.014, -0.055, -0.016], [0.002, -0.088, -0.014], [0.019, -0.089, -0.008]],
      0.00125,
      M.wireBlack
    );
    routeWire(
      [[-0.044, -0.042, -0.004], [-0.048, -0.050, -0.006], [-0.047, -0.055, -0.004]],
      0.0011,
      M.wireRed
    );
    routeWire(
      [[-0.040, -0.042, -0.004], [-0.042, -0.050, -0.008], [-0.042, -0.055, -0.004]],
      0.0011,
      M.wireBlack
    );

    // 3. 3.3V Regulated Bus (LDO -> ESP32-S3, tucked along inner left channel)
    routeWire(
      [[-0.036, -0.068, -0.003], [-0.062, -0.056, -0.010], [-0.063, 0.005, -0.009], [-0.055, 0.032, -0.002]],
      0.00105,
      M.wireRed
    );

    // 4. I2S Digital Audio Bus (ESP32-S3 -> INMP441 Mic: Yellow, Green, White routed cleanly INSIDE bottom-left boss!)
    routeWire(
      [[-0.054, 0.036, -0.001], [-0.060, -0.005, 0.004], [-0.056, -0.076, 0.005], [-0.046, -0.085, 0.006], [-0.033, -0.090, 0.004]],
      0.00085,
      M.wireYellow
    );
    routeWire(
      [[-0.054, 0.041, -0.001], [-0.058, -0.005, 0.006], [-0.053, -0.078, 0.007], [-0.044, -0.087, 0.008], [-0.029, -0.090, 0.002]],
      0.00085,
      M.wireGreen
    );
    routeWire(
      [[-0.054, 0.046, -0.001], [-0.056, -0.006, 0.008], [-0.050, -0.080, 0.009], [-0.042, -0.089, 0.009], [-0.025, -0.090, 0.002]],
      0.00085,
      M.wireWhite
    );

    // 5. I2C Bus (ESP32-S3 -> MPU6050 -> BME280 -> Gas Sensor: Blue & Yellow)
    routeWire(
      [[-0.010, 0.035, -0.001], [-0.008, 0.012, -0.016], [-0.008, -0.008, -0.026]],
      0.00085,
      M.wireBlue
    );
    routeWire(
      [[-0.010, 0.039, -0.001], [-0.004, 0.014, -0.016], [-0.004, -0.008, -0.026]],
      0.00085,
      M.wireYellow
    );
    routeWire(
      [[-0.010, 0.044, -0.001], [0.014, 0.040, -0.002], [0.040, 0.038, 0.006]],
      0.00085,
      M.wireBlue
    );
    routeWire(
      [[-0.010, 0.048, -0.001], [0.014, 0.043, 0.000], [0.040, 0.041, 0.006]],
      0.00085,
      M.wireYellow
    );

    // 6. MOSFET Power-Gating Lines (ESP32 GPIO -> IRLZ44N Gate leg -> Gas Sensor Power)
    routeWire(
      [[-0.010, 0.029, -0.001], [0.008, 0.016, -0.005], [0.0194, 0.001, -0.007]],
      0.00085,
      M.wirePurple
    );
    routeWire(
      [[0.0246, 0.001, -0.007], [0.031, 0.004, -0.005], [0.037, 0.007, -0.003]],
      0.0010,
      M.wireRed
    );

    // 7. SPI Bus (ESP32-S3 -> LoRa SX1278: Orange, White, Purple, Green)
    routeWire(
      [[-0.010, 0.072, -0.001], [0.010, 0.075, -0.002], [0.027, 0.075, -0.003]],
      0.00085,
      M.wireOrange
    );
    routeWire(
      [[-0.010, 0.068, -0.001], [0.010, 0.071, -0.001], [0.027, 0.071, -0.003]],
      0.00085,
      M.wireWhite
    );
    routeWire(
      [[-0.010, 0.064, -0.001], [0.010, 0.067, -0.002], [0.027, 0.067, -0.003]],
      0.00085,
      M.wirePurple
    );
    routeWire(
      [[-0.010, 0.060, -0.001], [0.010, 0.063, -0.003], [0.027, 0.063, -0.003]],
      0.00085,
      M.wireGreen
    );

    // 8. Black RG178 Coaxial RF Pigtail Cable (LoRa SX1278 U.FL -> Right Antenna SMA Bulkhead)
    routeWire(
      [[0.0465, 0.082, -0.003], [0.058, 0.088, 0.002], [0.072, 0.086, 0.002], [0.084, 0.084, 0.002]],
      0.00135,
      M.wireBlack
    );
  }
  scene.add(wiringHarness);

  scene.updateMatrixWorld(true);
  return scene;
}

// Direct Three.js Scene -> glTF-Transform Document converter (preserves exact names, hierarchy, PBR textures)
function threeSceneToGltfDocument(threeScene, rawTextures) {
  const doc = new Document();
  const buffer = doc.createBuffer('arbora_buffer');
  const gltfScene = doc.createScene(threeScene.name || 'Scene');

  const textureCache = new Map();
  function getGltfTexture(key) {
    if (!key) return null;
    if (textureCache.has(key)) return textureCache.get(key);
    const pngBytes = rawTextures[key];
    if (!pngBytes) throw new Error(`Missing procedural texture: ${key}`);
    const tex = doc.createTexture(key).setImage(new Uint8Array(pngBytes)).setMimeType('image/png');
    textureCache.set(key, tex);
    return tex;
  }

  const materialCache = new Map();
  function convertMaterial(mat) {
    if (materialCache.has(mat)) return materialCache.get(mat);
    const gMat = doc.createMaterial(mat.name || 'Mat');
    const c = mat.color;
    gMat.setBaseColorFactor([c.r, c.g, c.b, mat.opacity ?? 1.0]);
    gMat.setRoughnessFactor(mat.roughness ?? 0.5);
    gMat.setMetallicFactor(mat.metalness ?? 0.0);
    if (mat.emissive && (mat.emissive.r > 0 || mat.emissive.g > 0 || mat.emissive.b > 0)) {
      const ei = mat.emissiveIntensity ?? 1.0;
      // glTF core emissiveFactor is [0..1]; store scaled up to 1.0 (viewer boosts emissiveIntensity on LEDs)
      gMat.setEmissiveFactor([
        Math.min(1, mat.emissive.r * Math.min(1, ei)),
        Math.min(1, mat.emissive.g * Math.min(1, ei)),
        Math.min(1, mat.emissive.b * Math.min(1, ei)),
      ]);
    }
    if (mat.transparent) {
      gMat.setAlphaMode('BLEND');
    }
    if (mat.side === THREE.DoubleSide) {
      gMat.setDoubleSided(true);
    }

    const tInfo = mat.userData?.gltfTextures || {};
    if (tInfo.albedo) gMat.setBaseColorTexture(getGltfTexture(tInfo.albedo));
    if (tInfo.normal) {
      gMat.setNormalTexture(getGltfTexture(tInfo.normal));
      gMat.setNormalScale(tInfo.normalScale ?? 1.0);
    }
    if (tInfo.mr) gMat.setMetallicRoughnessTexture(getGltfTexture(tInfo.mr));

    materialCache.set(mat, gMat);
    return gMat;
  }

  function convertGeometry(geom, mat) {
    const prim = doc.createPrimitive();
    const posAttr = geom.attributes.position;
    if (!posAttr) return null;

    if (!geom.attributes.normal) geom.computeVertexNormals();
    const normAttr = geom.attributes.normal;
    const uvAttr = geom.attributes.uv;

    const posArr = new Float32Array(posAttr.count * 3);
    for (let i = 0; i < posAttr.count; i++) {
      posArr[i * 3] = posAttr.getX(i);
      posArr[i * 3 + 1] = posAttr.getY(i);
      posArr[i * 3 + 2] = posAttr.getZ(i);
    }
    prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(posArr).setBuffer(buffer));

    if (normAttr) {
      const normArr = new Float32Array(normAttr.count * 3);
      for (let i = 0; i < normAttr.count; i++) {
        normArr[i * 3] = normAttr.getX(i);
        normArr[i * 3 + 1] = normAttr.getY(i);
        normArr[i * 3 + 2] = normAttr.getZ(i);
      }
      prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normArr).setBuffer(buffer));
    }

    if (uvAttr) {
      const uvArr = new Float32Array(uvAttr.count * 2);
      for (let i = 0; i < uvAttr.count; i++) {
        uvArr[i * 2] = uvAttr.getX(i);
        // Flip V so Three.js (v=1 top) aligns with glTF 2.0 PNG (v=0 top-left)
        uvArr[i * 2 + 1] = 1.0 - uvAttr.getY(i);
      }
      prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uvArr).setBuffer(buffer));
    }

    if (geom.index) {
      const idx = geom.index.array;
      const idxArr = posAttr.count > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
      prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(idxArr).setBuffer(buffer));
    }

    prim.setMaterial(convertMaterial(mat));
    return prim;
  }

  function walk(obj, parentGltfNode) {
    const gNode = doc.createNode(obj.name || '');
    gNode.setTranslation([obj.position.x, obj.position.y, obj.position.z]);
    gNode.setRotation([obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w]);
    gNode.setScale([obj.scale.x, obj.scale.y, obj.scale.z]);

    if (obj.isMesh) {
      const mesh = doc.createMesh(obj.name || '');
      const prim = convertGeometry(obj.geometry, obj.material);
      if (prim) {
        mesh.addPrimitive(prim);
        gNode.setMesh(mesh);
      }
    }

    if (parentGltfNode) {
      parentGltfNode.addChild(gNode);
    } else {
      gltfScene.addChild(gNode);
    }

    for (const child of obj.children) {
      walk(child, gNode);
    }
  }

  for (const child of threeScene.children) {
    walk(child, null);
  }
  doc.getRoot().setDefaultScene(gltfScene);
  return doc;
}

async function main() {
  console.log('[ARBORA-GUARD] Generating procedural PBR textures...');
  const rawTextures = generateAllTextures();
  console.log(`  -> Generated ${Object.keys(rawTextures).length} embedded PNG textures`);

  console.log('[ARBORA-GUARD] Building detailed 3D procedural assembly...');
  const scene = buildArboraGuardScene();
  const doc = threeSceneToGltfDocument(scene, rawTextures);

  console.log('[ARBORA-GUARD] Optimizing & applying Draco mesh compression...');
  await doc.transform(
    dedup(),
    prune(),
    draco({
      method: 'edgebreaker',
      encodeSpeed: 5,
      decodeSpeed: 5,
      quantizePosition: 14,
      quantizeNormal: 10,
      quantizeTexcoord: 12,
    })
  );

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'draco3d.encoder': await draco3d.createEncoderModule(),
      'draco3d.decoder': await draco3d.createDecoderModule(),
    });

  const outPath = path.resolve('public/models/arbora-guard.glb');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await io.write(outPath, doc);

  const stat = fs.statSync(outPath);
  const sizeMB = stat.size / (1024 * 1024);

  // Round-trip verification: reload GLB and check ALL 21 mandatory object names
  const verifyDoc = await io.read(outPath);
  const nodeNames = new Set(verifyDoc.getRoot().listNodes().map((n) => n.getName()));
  const missing = REQUIRED_NAMES.filter((name) => !nodeNames.has(name));
  const hasDraco = verifyDoc
    .getRoot()
    .listExtensionsUsed()
    .some((ext) => ext.extensionName === KHRDracoMeshCompression.EXTENSION_NAME);

  let totalVerts = 0;
  let totalTris = 0;
  for (const mesh of verifyDoc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      const idx = prim.getIndices();
      if (pos) totalVerts += pos.getCount();
      if (idx) totalTris += idx.getCount() / 3;
      else if (pos) totalTris += pos.getCount() / 3;
    }
  }

  console.log('======================================================');
  console.log(`Exported GLB : ${outPath}`);
  console.log(`File size    : ${(stat.size / 1024).toFixed(1)} KB (${sizeMB.toFixed(2)} MB) [Limit: < 15 MB]`);
  console.log(`Draco active : ${hasDraco}`);
  console.log(`Meshes       : ${verifyDoc.getRoot().listMeshes().length}`);
  console.log(`Textures     : ${verifyDoc.getRoot().listTextures().length}`);
  console.log(`Vertices     : ${totalVerts.toLocaleString()}`);
  console.log(`Triangles    : ${Math.round(totalTris).toLocaleString()}`);
  console.log(`Required 21  : ${REQUIRED_NAMES.length - missing.length}/${REQUIRED_NAMES.length} verified`);
  if (missing.length > 0) {
    console.error('MISSING REQUIRED OBJECTS:', missing);
    process.exit(1);
  }
  if (sizeMB >= 15) {
    console.error('ERROR: GLB exceeds 15 MB limit!');
    process.exit(1);
  }
  console.log('======================================================');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
