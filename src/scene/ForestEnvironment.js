import * as THREE from 'three';

function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function noise2(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2(x, y) {
  return (
    noise2(x, y) * 0.5 +
    noise2(x * 2.03 + 11.3, y * 2.03 + 7.1) * 0.28 +
    noise2(x * 4.11 - 5.2, y * 4.11 + 19.7) * 0.14 +
    noise2(x * 8.2 + 3.4, y * 8.2 - 9.1) * 0.08
  );
}

function createForestFloorTextures() {
  const size = 512;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d');
  const colImg = cCtx.createImageData(size, size);

  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nCtx = normCanvas.getContext('2d');
  const normImg = nCtx.createImageData(size, size);

  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * 8;
      const v = (y / size) * 8;
      const n1 = fbm2(u, v);
      const n2 = fbm2(u * 3.2 + 19, v * 3.2 - 7);
      const litter = hash2(x * 0.7, y * 0.7) > 0.90 ? 1.0 : 0.0;
      const h = n1 * 0.65 + n2 * 0.25 + litter * 0.12;
      height[y * size + x] = h;

      let r = 30 + n1 * 26 + (n2 - 0.5) * 14;
      let g = 26 + n1 * 22 + (n2 - 0.5) * 12;
      let b = 20 + n1 * 15 + (n2 - 0.5) * 8;
      if (litter > 0.5) {
        r += 24;
        g += 15;
        b += 5;
      }
      const idx = (y * size + x) * 4;
      colImg.data[idx] = Math.min(255, Math.max(0, Math.round(r)));
      colImg.data[idx + 1] = Math.min(255, Math.max(0, Math.round(g)));
      colImg.data[idx + 2] = Math.min(255, Math.max(0, Math.round(b)));
      colImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(colImg, 0, 0);

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (height[y * size + xp] - height[y * size + xm]) * 2.2;
      const dy = (height[yp * size + x] - height[ym * size + x]) * 2.2;
      let nx = -dx, ny = dy, nz = 1.0;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv; ny *= inv; nz *= inv;
      const idx = (y * size + x) * 4;
      normImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normImg.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(normImg, 0, 0);

  const map = new THREE.CanvasTexture(colCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(6, 6);
  map.colorSpace = THREE.SRGBColorSpace;

  const normalMap = new THREE.CanvasTexture(normCanvas);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(6, 6);

  return { map, normalMap };
}

// Crisp natural layered forest tree silhouette billboard (no blurry round smoke blobs!)
function createTreeBillboardTexture() {
  const w = 160, h = 320;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // Tapered main trunk
  ctx.fillStyle = '#0a1210';
  ctx.beginPath();
  ctx.moveTo(w * 0.45, h);
  ctx.lineTo(w * 0.485, h * 0.08);
  ctx.lineTo(w * 0.515, h * 0.08);
  ctx.lineTo(w * 0.55, h);
  ctx.closePath();
  ctx.fill();

  // Organic layered conifer/tropical tiered boughs
  const tiers = 11;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const yTop = h * (0.05 + t * 0.54);
    const tierH = h * (0.075 + t * 0.03);
    const halfW = w * (0.11 + t * 0.34) * (0.86 + hash2(i, 9) * 0.28);

    ctx.beginPath();
    ctx.moveTo(w * 0.5, yTop);
    ctx.lineTo(w * 0.5 + halfW, yTop + tierH);
    ctx.lineTo(w * 0.5 + halfW * 0.55, yTop + tierH * 0.86);
    ctx.lineTo(w * 0.5 + halfW * 0.72, yTop + tierH * 1.15);
    ctx.lineTo(w * 0.5, yTop + tierH * 0.94);
    ctx.lineTo(w * 0.5 - halfW * 0.72, yTop + tierH * 1.15);
    ctx.lineTo(w * 0.5 - halfW * 0.55, yTop + tierH * 0.86);
    ctx.lineTo(w * 0.5 - halfW, yTop + tierH);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class ForestEnvironment {
  constructor(scene, isMobile = false) {
    this.scene = scene;
    this.isMobile = isMobile;
    this.enabled = false;
    this.groundY = -1.28;
    this.trunkZ = -0.195;

    this.plainGroup = new THREE.Group();
    this.plainGroup.name = 'env_plain';
    this.panoramaGroup = new THREE.Group();
    this.panoramaGroup.name = 'env_panorama';
    this.panoramaGroup.visible = false;

    this.grassUniforms = { uTime: { value: 0 } };
    this.trunkRootMeshes = [];
    this.leafInstanced = null;
    this.leafData = [];
    this.tmpMatrix = new THREE.Matrix4();
    this.tmpPos = new THREE.Vector3();
    this.tmpQuat = new THREE.Quaternion();
    this.tmpEuler = new THREE.Euler();
    this.tmpScale = new THREE.Vector3();

    this._buildPlainBackdrop();
    this._buildSkyDome();
    this._buildGroundAndRoots();
    this._buildRocksAndFerns();
    this._buildGrassInstances();
    this._buildDistantTreesAndShafts();
    this._buildFallingLeaves();

    this.scene.add(this.plainGroup);
    this.scene.add(this.panoramaGroup);
  }

  // Share the exact GLB 1024px bark material on lower trunk & buttress roots so there is ZERO seam!
  applyBarkMaterial(barkMat) {
    if (!barkMat) return;
    const shared = barkMat.clone();
    if (shared.map) {
      shared.map = shared.map.clone();
      shared.map.wrapS = shared.map.wrapT = THREE.RepeatWrapping;
      shared.map.repeat.set(2.5, 1.5);
      shared.map.needsUpdate = true;
    }
    if (shared.normalMap) {
      shared.normalMap = shared.normalMap.clone();
      shared.normalMap.wrapS = shared.normalMap.wrapT = THREE.RepeatWrapping;
      shared.normalMap.repeat.set(2.5, 1.5);
      shared.normalMap.needsUpdate = true;
    }
    for (const m of this.trunkRootMeshes) {
      m.material = shared;
    }
  }

  _buildPlainBackdrop() {
    const skyGeo = new THREE.SphereGeometry(14, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color('#131e18') },
        uMid: { value: new THREE.Color('#0c110e') },
        uBot: { value: new THREE.Color('#080c0a') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uBot;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col = h > 0.0
            ? mix(uMid, uTop, smoothstep(0.0, 0.65, h))
            : mix(uMid, uBot, smoothstep(0.0, -0.55, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.plainGroup.add(new THREE.Mesh(skyGeo, skyMat));
  }

  _buildSkyDome() {
    // Rich moody twilight/dawn forest sky (deep slate-blue zenith -> dark pine-mist horizon)
    const skyGeo = new THREE.SphereGeometry(18, 28, 18);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE.Color('#0b151e') },
        uMid: { value: new THREE.Color('#142224') },
        uHorizon: { value: new THREE.Color('#1d2721') },
        uGround: { value: new THREE.Color('#101713') },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uGround;
        varying vec3 vDir;
        void main() {
          float y = vDir.y;
          vec3 col;
          if (y >= 0.0) {
            vec3 lower = mix(uHorizon, uMid, smoothstep(0.0, 0.25, y));
            col = mix(lower, uZenith, smoothstep(0.18, 0.68, y));
          } else {
            col = mix(uHorizon, uGround, smoothstep(0.0, -0.22, y));
          }
          // Soft subtle dawn horizon glow behind upper-left treeline
          float sunAlign = max(0.0, dot(vDir, normalize(vec3(-0.42, 0.20, -0.88))));
          col += vec3(0.13, 0.11, 0.07) * pow(sunAlign, 4.5);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.panoramaGroup.add(new THREE.Mesh(skyGeo, skyMat));
  }

  _buildGroundAndRoots() {
    const { map, normalMap } = createForestFloorTextures();

    const radius = 8.5;
    const rings = 30;
    const segs = 64;
    const positions = [0, 0.12, 0];
    const uvs = [0.5, 0.5];
    const colors = [0.36, 0.30, 0.25];
    const indices = [];

    for (let rIdx = 1; rIdx <= rings; rIdx++) {
      const t = rIdx / rings;
      const rad = Math.pow(t, 1.15) * radius;
      for (let s = 0; s < segs; s++) {
        const ang = (s / segs) * Math.PI * 2;
        const x = Math.cos(ang) * rad;
        const z = Math.sin(ang) * rad;
        const mound = Math.exp(-rad * rad * 1.8) * 0.12;
        const undul = (fbm2(x * 0.45 + 3.1, z * 0.45 - 2.4) - 0.5) * 0.14 * Math.min(1, rad * 0.7);
        const y = mound + undul;
        positions.push(x, y, z);
        uvs.push(x / 3.0 + 0.5, z / 3.0 + 0.5);

        const mossNoise = fbm2(x * 0.85 + 7.2, z * 0.85 + 1.4);
        const distFactor = THREE.MathUtils.smoothstep(rad, 0.4, 2.0);
        const mossAmt = distFactor * THREE.MathUtils.smoothstep(mossNoise, 0.32, 0.66);
        const leafAmt = THREE.MathUtils.smoothstep(fbm2(x * 1.4 - 4.1, z * 1.4 + 9.2), 0.54, 0.76);
        const edgeFade = 1.0 - THREE.MathUtils.smoothstep(rad, 4.2, 8.3) * 0.65;

        const cr = (0.40 * (1 - mossAmt) + 0.30 * mossAmt + leafAmt * 0.14) * edgeFade;
        const cg = (0.35 * (1 - mossAmt) + 0.46 * mossAmt + leafAmt * 0.08) * edgeFade;
        const cb = (0.29 * (1 - mossAmt) + 0.28 * mossAmt + leafAmt * 0.02) * edgeFade;
        const rootAo = 0.60 + 0.40 * THREE.MathUtils.smoothstep(rad, 0.16, 0.75);
        colors.push(cr * rootAo, cg * rootAo, cb * rootAo);
      }
    }

    for (let s = 0; s < segs; s++) {
      const next = (s + 1) % segs;
      indices.push(0, 1 + next, 1 + s);
    }
    for (let rIdx = 1; rIdx < rings; rIdx++) {
      const rowA = 1 + (rIdx - 1) * segs;
      const rowB = 1 + rIdx * segs;
      for (let s = 0; s < segs; s++) {
        const next = (s + 1) % segs;
        indices.push(rowA + s, rowA + next, rowB + s);
        indices.push(rowA + next, rowB + next, rowB + s);
      }
    }

    const groundGeo = new THREE.BufferGeometry();
    groundGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    groundGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    groundGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    groundGeo.setIndex(indices);
    groundGeo.computeVertexNormals();

    const groundMat = new THREE.MeshStandardMaterial({
      map,
      normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
    });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.position.set(0, this.groundY, this.trunkZ);
    groundMesh.receiveShadow = true;
    this.panoramaGroup.add(groundMesh);

    // Lower tree trunk extension penetrating smoothly into ground (uses shared GLB bark material!)
    const fallbackBarkMat = new THREE.MeshStandardMaterial({
      color: 0x3b2f24,
      normalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughness: 0.95,
      metalness: 0.0,
    });
    const extHeight = 0.72;
    const extGeo = new THREE.CylinderGeometry(0.160, 0.215, extHeight, 40, 14, true);
    const ePos = extGeo.attributes.position;
    for (let i = 0; i < ePos.count; i++) {
      const vx = ePos.getX(i);
      const vy = ePos.getY(i);
      const vz = ePos.getZ(i);
      const ang = Math.atan2(vx, vz);
      const tBot = (extHeight / 2 - vy) / extHeight;
      const flute = Math.sin(ang * 5 + 0.35) * 0.032 * tBot * tBot;
      const ridge = Math.sin(ang * 18) * 0.003;
      const r = Math.sqrt(vx * vx + vz * vz) + flute + ridge;
      ePos.setXYZ(i, Math.sin(ang) * r, vy, Math.cos(ang) * r);
    }
    extGeo.computeVertexNormals();
    const extMesh = new THREE.Mesh(extGeo, fallbackBarkMat);
    extMesh.position.set(0, -0.68 - extHeight / 2 + 0.04, this.trunkZ);
    extMesh.castShadow = true;
    extMesh.receiveShadow = true;
    this.trunkRootMeshes.push(extMesh);
    this.panoramaGroup.add(extMesh);

    // 5 prominent curved tubular buttress roots spreading outward into damp soil
    const rootAngles = [0.45, 1.65, 2.85, 4.15, 5.45];
    for (let i = 0; i < rootAngles.length; i++) {
      const ang = rootAngles[i];
      const len = 0.65 + (i % 2) * 0.24;
      const dirX = Math.sin(ang);
      const dirZ = Math.cos(ang);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(dirX * 0.13, this.groundY + 0.44, this.trunkZ + dirZ * 0.13),
        new THREE.Vector3(dirX * 0.28, this.groundY + 0.20, this.trunkZ + dirZ * 0.28),
        new THREE.Vector3(dirX * (len * 0.72), this.groundY + 0.06, this.trunkZ + dirZ * (len * 0.72)),
        new THREE.Vector3(dirX * len, this.groundY - 0.05, this.trunkZ + dirZ * len),
      ]);
      const tubeGeo = new THREE.TubeGeometry(curve, 16, 0.062, 10, false);
      const tp = tubeGeo.attributes.position;
      for (let v = 0; v < tp.count; v++) {
        const ringIdx = Math.floor(v / 11);
        const frac = ringIdx / 16;
        const center = curve.getPointAt(Math.min(1, frac));
        const scale = 1.18 - frac * 0.74;
        tp.setXYZ(
          v,
          center.x + (tp.getX(v) - center.x) * scale,
          center.y + (tp.getY(v) - center.y) * scale,
          center.z + (tp.getZ(v) - center.z) * scale
        );
      }
      tubeGeo.computeVertexNormals();
      const rootMesh = new THREE.Mesh(tubeGeo, fallbackBarkMat);
      rootMesh.castShadow = true;
      rootMesh.receiveShadow = true;
      this.trunkRootMeshes.push(rootMesh);
      this.panoramaGroup.add(rootMesh);
    }
  }

  _buildRocksAndFerns() {
    const rockGeo = new THREE.DodecahedronGeometry(0.085, 1);
    const rp = rockGeo.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const vx = rp.getX(i), vy = rp.getY(i), vz = rp.getZ(i);
      const s = 0.8 + noise2(vx * 9 + 1, vz * 9 - 2) * 0.35;
      rp.setXYZ(i, vx * s * 1.2, vy * s * 0.68, vz * s);
    }
    rockGeo.computeVertexNormals();
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0x3b403c,
      roughness: 0.9,
      metalness: 0.04,
    });

    const rockCount = 14;
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
    rocks.receiveShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < rockCount; i++) {
      const ang = i * 2.39996 + 0.5;
      const dist = 0.56 + hash2(i, 13) * 2.2;
      const sc = 0.65 + hash2(i, 29) * 1.3;
      dummy.position.set(Math.cos(ang) * dist, this.groundY + 0.025 * sc, this.trunkZ + Math.sin(ang) * dist);
      dummy.rotation.set(hash2(i, 3) * 0.5, hash2(i, 7) * Math.PI * 2, hash2(i, 9) * 0.4);
      dummy.scale.set(sc, sc * 0.85, sc * 1.1);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
    }
    rocks.instanceMatrix.needsUpdate = true;
    this.panoramaGroup.add(rocks);

    // 3 Forest Ferns (Pakis) clearly visible near the base flanks
    const frondGeo = new THREE.PlaneGeometry(0.12, 0.48, 2, 7);
    frondGeo.translate(0, 0.24, 0);
    const fp = frondGeo.attributes.position;
    for (let i = 0; i < fp.count; i++) {
      const x = fp.getX(i);
      const y = fp.getY(i);
      const t = y / 0.48;
      const widthScale = Math.sin(t * Math.PI) * (1 - t * 0.22);
      const archZ = t * t * 0.18;
      const liftY = Math.sin(t * Math.PI * 0.68) * 0.36;
      fp.setXYZ(i, x * widthScale, liftY, archZ);
    }
    frondGeo.computeVertexNormals();
    const fernMat = new THREE.MeshStandardMaterial({
      color: 0x2d482a,
      roughness: 0.78,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });

    const fernSpots = [
      [-0.64, this.groundY + 0.04, this.trunkZ + 0.46, 1.05],
      [0.68, this.groundY + 0.04, this.trunkZ + 0.38, 0.95],
      [-0.45, this.groundY + 0.03, this.trunkZ - 0.68, 1.1],
    ];
    for (const [fx, fy, fz, fScale] of fernSpots) {
      const fern = new THREE.Group();
      fern.position.set(fx, fy, fz);
      fern.scale.setScalar(fScale);
      const frondCount = 10;
      for (let k = 0; k < frondCount; k++) {
        const frond = new THREE.Mesh(frondGeo, fernMat);
        frond.rotation.y = (k / frondCount) * Math.PI * 2 + hash2(fx, k) * 0.35;
        frond.rotation.x = 0.28 + (k % 3) * 0.15;
        frond.scale.setScalar(0.75 + (k % 3) * 0.15);
        fern.add(frond);
      }
      this.panoramaGroup.add(fern);
    }
  }

  _buildGrassInstances() {
    const maxCount = this.isMobile ? 2000 : 6000;

    const bladeGeo = new THREE.BufferGeometry();
    const verts = new Float32Array([
      -0.011, 0.00, 0.000,
       0.011, 0.00, 0.000,
      -0.008, 0.07, 0.006,
       0.008, 0.07, 0.006,
       0.000, 0.16, 0.024,
    ]);
    const normals = new Float32Array([
      0, 0.3, 0.95,
      0, 0.3, 0.95,
      0, 0.4, 0.91,
      0, 0.4, 0.91,
      0, 0.6, 0.80,
    ]);
    bladeGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    bladeGeo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    bladeGeo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);

    const grassMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.86,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    grassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.grassUniforms.uTime;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        '#include <common>\nuniform float uTime;'
      );
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vec4 instOrigin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
         float bend = clamp(position.y / 0.16, 0.0, 1.0);
         float sway = sin(uTime * 1.15 + instOrigin.x * 1.9 + instOrigin.z * 1.4) * 0.016 * bend * bend;
         transformed.x += sway;
         transformed.z += sway * 0.55;`
      );
    };

    const inst = new THREE.InstancedMesh(bladeGeo, grassMat, maxCount);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const palette = [0x263923, 0x2f442a, 0x38492c, 0x2a3722, 0x3b4528];

    let placed = 0;
    let attempt = 0;
    while (placed < maxCount && attempt < maxCount * 5) {
      attempt++;
      const u1 = hash2(attempt, 1.7);
      const u2 = hash2(attempt, 5.3);
      const rad = 0.52 + Math.sqrt(u1) * 5.6;
      const ang = u2 * Math.PI * 2;
      const gx = Math.cos(ang) * rad;
      const gz = Math.sin(ang) * rad;

      const clump = fbm2(gx * 0.9 + 4.2, gz * 0.9 - 3.7);
      const ringProb = THREE.MathUtils.smoothstep(rad, 0.52, 1.55);
      if (hash2(attempt, 9.1) > clump * ringProb * 1.25) continue;

      const mound = Math.exp(-rad * rad * 1.8) * 0.12;
      const undul = (fbm2(gx * 0.45 + 3.1, gz * 0.45 - 2.4) - 0.5) * 0.14 * Math.min(1, rad * 0.7);

      dummy.position.set(gx, this.groundY + mound + undul - 0.01, this.trunkZ + gz);
      dummy.rotation.set(
        (hash2(attempt, 11) - 0.5) * 0.28,
        hash2(attempt, 13) * Math.PI * 2,
        (hash2(attempt, 17) - 0.5) * 0.25
      );
      const hScale = 0.6 + hash2(attempt, 19) * 1.0;
      dummy.scale.set(0.85 + hash2(attempt, 23) * 0.5, hScale, 1.0);
      dummy.updateMatrix();
      inst.setMatrixAt(placed, dummy.matrix);

      color.setHex(palette[placed % palette.length]);
      color.multiplyScalar(0.85 + hash2(attempt, 31) * 0.3);
      inst.setColorAt(placed, color);
      placed++;
    }
    inst.count = placed;
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    this.panoramaGroup.add(inst);
  }

  _buildDistantTreesAndShafts() {
    const treeTex = createTreeBillboardTexture();
    const treeMat = new THREE.MeshBasicMaterial({
      map: treeTex,
      transparent: true,
      alphaTest: 0.25,
      depthWrite: false,
      side: THREE.DoubleSide,
      opacity: 0.72,
    });

    const ringCount = 26;
    for (let i = 0; i < ringCount; i++) {
      const ang = (i / ringCount) * Math.PI * 2 + hash2(i, 41) * 0.18;
      const dist = 5.2 + hash2(i, 47) * 4.0;
      const h = 4.6 + hash2(i, 53) * 3.0;
      const w = h * 0.48;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), treeMat);
      m.position.set(Math.cos(ang) * dist, this.groundY + h * 0.46, this.trunkZ + Math.sin(ang) * dist);
      m.lookAt(0, this.groundY + h * 0.46, this.trunkZ);
      this.panoramaGroup.add(m);
    }

    // Subtle dawn light shafts
    const shaftMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color('#c6cbba') },
        uOpacity: { value: 0.028 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor; uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float horiz = smoothstep(0.0, 0.5, vUv.x) * smoothstep(1.0, 0.5, vUv.x);
          float vert = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.15, vUv.y);
          gl_FragColor = vec4(uColor, pow(horiz, 2.0) * vert * uOpacity);
        }
      `,
    });
    const shafts = [
      { pos: [-1.4, 0.4, -2.8], rot: [0, 0.22, -0.34], size: [1.1, 4.2] },
      { pos: [0.9, 0.6, -3.4], rot: [0, -0.15, -0.30], size: [1.2, 4.6] },
      { pos: [-0.3, 0.5, -4.1], rot: [0, 0.08, -0.28], size: [0.95, 4.4] },
    ];
    for (const s of shafts) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s.size[0], s.size[1]), shaftMat);
      m.position.set(...s.pos);
      m.rotation.set(...s.rot);
      this.panoramaGroup.add(m);
    }
  }

  _buildFallingLeaves() {
    const count = 30;
    const leafGeo = new THREE.CircleGeometry(0.017, 5);
    leafGeo.scale(1.55, 0.65, 1);
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0x6b5c3e,
      roughness: 0.85,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    this.leafInstanced = new THREE.InstancedMesh(leafGeo, leafMat, count);
    this.leafData = [];

    for (let i = 0; i < count; i++) {
      const ang = hash2(i, 61) * Math.PI * 2;
      const rad = 0.85 + hash2(i, 67) * 2.5;
      this.leafData.push({
        baseX: Math.cos(ang) * rad,
        baseZ: this.trunkZ + Math.sin(ang) * rad,
        y: this.groundY + hash2(i, 71) * 2.5,
        speed: 0.055 + hash2(i, 73) * 0.055,
        phase: hash2(i, 79) * Math.PI * 2,
        rotSpeed: 0.5 + hash2(i, 83) * 0.9,
        scale: 0.75 + hash2(i, 89) * 0.6,
      });
    }
    this.panoramaGroup.add(this.leafInstanced);
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this.panoramaGroup.visible = this.enabled;
    this.plainGroup.visible = !this.enabled;
    // Mutate scene background & fog in-place (ZERO shader recompile -> instantaneous toggle!)
    if (this.enabled) {
      this.scene.background.set('#14201c');
      this.scene.fog.color.set('#14201c');
      this.scene.fog.density = 0.165;
    } else {
      this.scene.background.set('#0C110E');
      this.scene.fog.color.set('#0C110E');
      this.scene.fog.density = 0.44;
    }
  }

  update(dt, elapsed, reducedMotion) {
    if (!this.enabled || reducedMotion) return;
    this.grassUniforms.uTime.value = elapsed;

    if (this.leafInstanced) {
      const topY = this.groundY + 2.6;
      for (let i = 0; i < this.leafData.length; i++) {
        const d = this.leafData[i];
        d.y -= d.speed * dt;
        if (d.y < this.groundY + 0.05) d.y = topY;
        const swayX = Math.sin(elapsed * 0.7 + d.phase) * 0.14;
        const swayZ = Math.cos(elapsed * 0.55 + d.phase) * 0.12;
        this.tmpPos.set(d.baseX + swayX, d.y, d.baseZ + swayZ);
        this.tmpEuler.set(
          elapsed * d.rotSpeed + d.phase,
          elapsed * d.rotSpeed * 0.7,
          Math.sin(elapsed + d.phase) * 0.8
        );
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpScale.setScalar(d.scale);
        this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.leafInstanced.setMatrixAt(i, this.tmpMatrix);
      }
      this.leafInstanced.instanceMatrix.needsUpdate = true;
    }
  }
}
