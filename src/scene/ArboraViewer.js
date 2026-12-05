import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutlinePass } from 'three/examples/jsm/postprocessing/OutlinePass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { COMPONENT_DATA, COMPONENT_IDS, FSM_MODES } from '../data/components.js';
import { ForestEnvironment } from './ForestEnvironment.js';

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class ArboraViewer {
  constructor(canvas, container, callbacks = {}) {
    this.canvas = canvas;
    this.container = container;
    this.callbacks = callbacks;
    this.disposed = false;
    this.prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.isMobile = window.innerWidth <= 900;

    // Scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0C110E');
    this.scene.fog = new THREE.FogExp2('#0C110E', 0.44);

    // Measure dedicated grid container rect (strictly between header and toolbar!)
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || window.innerWidth));
    const h = Math.max(1, Math.round(rect.height || window.innerHeight));

    this.camera = new THREE.PerspectiveCamera(w / h < 0.9 ? 40 : 34, w / h, 0.015, 28);
    this.camera.position.set(0.30, 0.16, 0.76);

    // Renderer: AgX tone mapping, sRGB, pixelRatio <= 2, MSAA
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setSize(w, h, false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // PMREM Environment
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.62;
    pmrem.dispose();

    // Post-processing: Render -> GTAO -> OutlinePass (#74B892) -> Tiny LED-only Bloom -> Output
    const rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: this.renderer.capabilities.isWebGL2 ? 4 : 0,
    });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.gtaoPass = new GTAOPass(this.scene, this.camera, w, h);
    this.gtaoPass.output = GTAOPass.OUTPUT.Default;
    this.gtaoPass.blendIntensity = 0.56;
    this.gtaoPass.updateGtaoMaterial({
      radius: 0.055,
      distanceExponent: 1.6,
      thickness: 0.24,
      scale: 1.0,
      samples: 8,
      distanceFallOff: 1.0,
    });
    this.gtaoPass.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 3,
      radius: 4,
      radiusExponent: 2,
      rings: 2,
      samples: 8,
    });
    this.composer.addPass(this.gtaoPass);

    this.outlinePass = new OutlinePass(new THREE.Vector2(w, h), this.scene, this.camera);
    this.outlinePass.edgeStrength = 2.6;
    this.outlinePass.edgeGlow = 0.0;
    this.outlinePass.edgeThickness = 1.25;
    this.outlinePass.pulsePeriod = 0;
    this.outlinePass.visibleEdgeColor.set('#74B892');
    this.outlinePass.hiddenEdgeColor.set('#22302A');
    this.composer.addPass(this.outlinePass);

    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.16, 0.24, 2.35);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    // Controls
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.enablePan = false;
    this.controls.enableZoom = true;
    this.controls.minDistance = 0.22;
    this.controls.maxDistance = 3.6;
    this.controls.minPolarAngle = 0.20;
    this.controls.maxPolarAngle = Math.PI * 0.54;
    this.controls.target.set(0.0, 0.08, -0.02);
    this.controls.update();

    // Forest Environment (Panorama toggle ON/OFF)
    this.forestEnv = new ForestEnvironment(this.scene, this.isMobile);

    // State
    this.modelRoot = null;
    this.componentGroups = new Map();
    this.componentBaseTransforms = new Map();
    this.componentMaterials = new Map();
    this.componentCenters = new Map();
    this.componentSizes = new Map();
    this.pickableMeshes = [];
    this.wiringHarness = null;
    this.wiringMaterials = [];
    this.ledMeshes = [];

    this.hoveredId = null;
    this.selectedId = null;
    this.activeSubsystem = 'all';
    this.isExploded = false;
    this.explodeTarget = 0;
    this.explodeCurrent = 0;
    this.loraSignalVisible = false;
    this.fsmMode = FSM_MODES.eco;

    // Auto-rotate & intro establishing dolly state
    this.autoRotateAllowed = !this.prefersReducedMotion;
    this.autoRotateUserPaused = false;
    this.autoRotateBlend = 0;
    this.isPointerDragging = false;
    this.lastInteractionMs = -99999;
    this.idleResumeDelayMs = 4000;
    this.idleTime = 0;
    this.introDollyActive = false;

    this.cameraTween = null;
    this.overviewCam = {
      pos: new THREE.Vector3(0.30, 0.16, 0.76),
      target: new THREE.Vector3(0.0, 0.08, -0.02),
    };

    // Raycaster
    this.raycaster = new THREE.Raycaster();
    this.pointerNDC = new THREE.Vector2(-99, -99);
    this.pointerDownPos = { x: 0, y: 0 };
    this.pointerInside = false;
    this.hoverDirty = false;
    this.lastClientPos = { x: 0, y: 0 };

    this.leaderLines = null;
    this.leaderLinePositions = null;
    this.leaderLineList = [];
    this.loraRings = [];

    this._setupLighting();
    this._setupSubtleLoraSignal();
    this._bindEvents();

    this.clock = new THREE.Clock();
    this._animate = this._animate.bind(this);
    this._rafId = requestAnimationFrame(this._animate);
  }

  _setupLighting() {
    const hemi = new THREE.HemisphereLight(0xcbd7cf, 0x151d18, 0.60);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff4e2, 2.35);
    key.position.set(0.95, 1.45, 1.05);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 5.5;
    const d = 0.95;
    key.shadow.camera.left = -d;
    key.shadow.camera.right = d;
    key.shadow.camera.top = d;
    key.shadow.camera.bottom = -d;
    key.shadow.bias = -0.00045;
    key.shadow.normalBias = 0.008;
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0xa4bfd1, 0.68);
    fill.position.set(-1.25, 0.35, 0.7);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xc2d6ca, 0.85);
    rim.position.set(0.4, 0.72, -1.25);
    this.scene.add(rim);

    this.interiorFill = new THREE.DirectionalLight(0xeef4f0, 0.0);
    this.interiorFill.position.set(-0.2, 0.12, 1.5);
    this.scene.add(this.interiorFill);
  }

  _setupSubtleLoraSignal() {
    this.loraWaveGroup = new THREE.Group();
    this.loraWaveGroup.position.set(0.088, 0.285, 0.002);
    for (let i = 0; i < 2; i++) {
      const geo = new THREE.RingGeometry(0.018, 0.0195, 48);
      geo.rotateX(Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x74b892,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.phaseOffset = i * 0.5;
      this.loraWaveGroup.add(mesh);
      this.loraRings.push(mesh);
    }
    this.scene.add(this.loraWaveGroup);
  }

  loadModel(url = '/models/arbora-guard.glb') {
    const draco = new DRACOLoader();
    draco.setDecoderPath('/draco/');
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    const maxAniso = Math.min(16, this.renderer.capabilities.getMaxAnisotropy());

    return new Promise((resolve, reject) => {
      loader.load(
        url,
        (gltf) => {
          this.modelRoot = gltf.scene;
          this.scene.add(this.modelRoot);
          this.modelRoot.updateMatrixWorld(true);

          const box = new THREE.Box3();
          const tmpCenter = new THREE.Vector3();
          const tmpSize = new THREE.Vector3();

          for (const id of COMPONENT_IDS) {
            const group = this.modelRoot.getObjectByName(id);
            if (!group) continue;
            this.componentGroups.set(id, group);
            this.componentBaseTransforms.set(id, {
              pos: group.position.clone(),
              rot: group.rotation.clone(),
            });

            box.setFromObject(group);
            box.getCenter(tmpCenter);
            box.getSize(tmpSize);
            this.componentCenters.set(id, tmpCenter.clone());
            this.componentSizes.set(id, tmpSize.clone());

            const matEntries = [];
            const clonedMap = new Map();
            group.traverse((child) => {
              if (!child.isMesh) return;
              child.castShadow = true;
              child.receiveShadow = true;
              child.userData.componentId = id;
              this.pickableMeshes.push(child);

              if (child.name === 'status_led_pcb' || child.name === 'lid_led_pip') {
                this.ledMeshes.push(child);
              }

              if (child.name === 'solar_glass_layer') {
                const glassMat = new THREE.MeshPhysicalMaterial({
                  color: 0xe6f2f6,
                  roughness: 0.05,
                  metalness: 0.04,
                  clearcoat: 1.0,
                  clearcoatRoughness: 0.06,
                  ior: 1.52,
                  reflectivity: 0.85,
                  transparent: true,
                  opacity: 0.22,
                });
                child.material = glassMat;
                matEntries.push({
                  mat: glassMat,
                  origColor: glassMat.color.clone(),
                  origEmissive: new THREE.Color(0, 0, 0),
                  origEmissiveIntensity: 0,
                  origOpacity: glassMat.opacity,
                  origTransparent: true,
                  isLed: false,
                });
                return;
              }

              const origMat = child.material;
              if (origMat) {
                let cloned = clonedMap.get(origMat);
                if (!cloned) {
                  cloned = origMat.clone();
                  for (const texKey of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
                    if (cloned[texKey]) cloned[texKey].anisotropy = maxAniso;
                  }
                  clonedMap.set(origMat, cloned);
                  matEntries.push({
                    mat: cloned,
                    origColor: cloned.color ? cloned.color.clone() : new THREE.Color(1, 1, 1),
                    origEmissive: cloned.emissive ? cloned.emissive.clone() : new THREE.Color(0, 0, 0),
                    origEmissiveIntensity: cloned.emissiveIntensity ?? 1.0,
                    origOpacity: cloned.opacity ?? 1.0,
                    origTransparent: cloned.transparent ?? false,
                    isLed: child.name === 'status_led_pcb' || child.name === 'lid_led_pip' || child.name === 'lora_tx_led',
                  });
                }
                child.material = cloned;
              }
            });
            this.componentMaterials.set(id, matEntries);
          }

          this.wiringHarness = this.modelRoot.getObjectByName('wiring_harness');
          if (this.wiringHarness) {
            const seen = new Set();
            this.wiringHarness.traverse((child) => {
              if (!child.isMesh) return;
              child.castShadow = true;
              child.receiveShadow = true;
              const m = child.material.clone();
              m.transparent = true;
              child.material = m;
              if (!seen.has(m)) {
                seen.add(m);
                this.wiringMaterials.push(m);
              }
            });
          }

          this._buildLeaderLines();
          this._applyFsmVisuals();
          // Share the GLB's 1024px bark PBR material onto lower trunk extension & buttress roots (ZERO seam!)
          const barkMesh = this.modelRoot.getObjectByName('tree_bark_shell');
          if (barkMesh?.material) {
            this.forestEnv.applyBarkMaterial(barkMesh.material);
          }
          draco.dispose();

          if (this.callbacks.onProgress) this.callbacks.onProgress(100);
          if (this.callbacks.onLoaded) this.callbacks.onLoaded({ count: this.componentGroups.size });
          resolve(this.componentGroups.size);
        },
        (evt) => {
          if (evt.total && this.callbacks.onProgress) {
            this.callbacks.onProgress(Math.min(96, Math.round((evt.loaded / evt.total) * 95)));
          }
        },
        (err) => {
          draco.dispose();
          reject(err);
        }
      );
    });
  }

  _buildLeaderLines() {
    this.leaderLineList = [];
    for (const id of COMPONENT_IDS) {
      const def = COMPONENT_DATA[id];
      const off = def.explodeOffset;
      if (!off || (off[0] === 0 && off[1] === 0 && off[2] === 0)) continue;
      if (id === 'enclosure_lid') continue;
      const anchor = this.componentCenters.get(id);
      if (!anchor) continue;
      this.leaderLineList.push({
        id,
        anchor: anchor.clone(),
        offset: new THREE.Vector3(off[0], off[1], off[2]),
      });
    }

    const posArr = new Float32Array(this.leaderLineList.length * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x5ba37a,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    this.leaderLines = new THREE.LineSegments(geo, mat);
    this.leaderLines.frustumCulled = false;
    this.leaderLinePositions = posArr;
    this.scene.add(this.leaderLines);
  }

  resizeToContainer() {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.9 ? 40 : 34;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.gtaoPass.setSize(w, h);
    this.outlinePass.setSize(w, h);
  }

  _bindEvents() {
    this._resizeObserver = new ResizeObserver(() => this.resizeToContainer());
    this._resizeObserver.observe(this.container);

    this.controls.addEventListener('start', () => {
      this.isPointerDragging = true;
      this.cancelIntroDolly();
      this.cameraTween = null;
      this._markUserInteraction();
    });
    this.controls.addEventListener('end', () => {
      this.isPointerDragging = false;
      this._markUserInteraction();
    });

    this._onPointerMove = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.lastClientPos.x = e.clientX;
      this.lastClientPos.y = e.clientY;
      this.pointerInside = true;
      this.hoverDirty = true;
    };

    this._onPointerLeave = () => {
      this.pointerInside = false;
      this._setHovered(null);
    };

    this._onPointerDown = (e) => {
      this.pointerDownPos.x = e.clientX;
      this.pointerDownPos.y = e.clientY;
      this.cancelIntroDolly();
      this._markUserInteraction();
    };

    this._onPointerUp = (e) => {
      const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (dist > 7) return;
      const rect = this.canvas.getBoundingClientRect();
      this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      const hitId = this._raycastComponent();
      if (hitId) {
        this.focusComponent(hitId, true);
      }
    };

    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerleave', this._onPointerLeave);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
  }

  _markUserInteraction() {
    this.lastInteractionMs = performance.now();
    this.autoRotateBlend = 0;
  }

  _raycastComponent() {
    if (!this.pickableMeshes.length) return null;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickableMeshes, false);
    for (const h of hits) {
      const id = h.object.userData?.componentId;
      if (!id) continue;
      const grp = this.componentGroups.get(id);
      if (grp && grp.visible) return id;
    }
    return null;
  }

  _setHovered(id) {
    if (this.hoveredId === id) {
      if (id && this.callbacks.onHoverMove) {
        this.callbacks.onHoverMove(id, this.lastClientPos.x, this.lastClientPos.y);
      }
      return;
    }
    this.hoveredId = id;
    this.canvas.style.cursor = id ? 'pointer' : 'grab';
    this._refreshHighlightVisuals();
    if (this.callbacks.onHover) {
      this.callbacks.onHover(id, this.lastClientPos.x, this.lastClientPos.y);
    }
  }

  _refreshHighlightVisuals() {
    const focusId = this.hoveredId || this.selectedId;
    const layer = this.activeSubsystem;

    const outlineTargets = [];
    if (this.hoveredId && this.componentGroups.has(this.hoveredId)) {
      outlineTargets.push(this.componentGroups.get(this.hoveredId));
    } else if (this.selectedId && this.componentGroups.has(this.selectedId)) {
      outlineTargets.push(this.componentGroups.get(this.selectedId));
    }
    this.outlinePass.selectedObjects = outlineTargets;

    for (const id of COMPONENT_IDS) {
      const entries = this.componentMaterials.get(id);
      if (!entries) continue;
      const def = COMPONENT_DATA[id];
      const matchesLayer = layer === 'all' || def.subsystem === layer;
      const isFocused = id === this.hoveredId || id === this.selectedId;
      const isDimmedByFocus = Boolean(focusId) && !isFocused;
      const isDimmedByLayer = layer !== 'all' && !matchesLayer;

      for (const e of entries) {
        if (e.isLed) continue;
        if (isFocused) {
          e.mat.color.copy(e.origColor);
          e.mat.emissive.copy(e.origEmissive);
          e.mat.emissiveIntensity = e.origEmissiveIntensity;
          e.mat.opacity = e.origOpacity;
          e.mat.transparent = e.origTransparent;
        } else if (isDimmedByLayer) {
          e.mat.color.copy(e.origColor).multiplyScalar(0.38);
          e.mat.emissive.copy(e.origEmissive);
          e.mat.emissiveIntensity = e.origEmissiveIntensity * 0.25;
          e.mat.transparent = true;
          e.mat.opacity = Math.min(e.origOpacity, id === 'tree_trunk' || id === 'enclosure_body' ? 0.34 : 0.45);
        } else if (isDimmedByFocus) {
          e.mat.color.copy(e.origColor).multiplyScalar(0.68);
          e.mat.emissive.copy(e.origEmissive);
          e.mat.emissiveIntensity = e.origEmissiveIntensity * 0.6;
          e.mat.opacity = e.origOpacity;
          e.mat.transparent = e.origTransparent;
        } else {
          e.mat.color.copy(e.origColor);
          e.mat.emissive.copy(e.origEmissive);
          e.mat.emissiveIntensity = e.origEmissiveIntensity;
          e.mat.opacity = e.origOpacity;
          e.mat.transparent = e.origTransparent;
        }
      }
    }
  }

  _applyFsmVisuals() {
    const col = new THREE.Color(this.fsmMode.ledColor);
    for (const mesh of this.ledMeshes) {
      if (!mesh.material) continue;
      mesh.material.color.copy(col);
      mesh.material.emissive.copy(col);
    }
  }

  // --- Public API ---

  setPanorama(enabled) {
    this.forestEnv.setEnabled(enabled);
    this.composer.render();
  }

  // Wide establishing shot (showing curved roots, ferns, grass, trunk & dawn sky) -> smooth 3.4s dolly-in
  playIntroDolly() {
    if (this.prefersReducedMotion || !this.forestEnv.enabled) return;
    this.introDollyActive = true;
    this.camera.position.set(1.05, -0.32, 2.05);
    this.controls.target.set(0.0, -0.45, -0.14);
    this.controls.update();

    const dest = this.computeFramedHeroPose(false);
    this.overviewCam.pos.copy(dest.pos);
    this.overviewCam.target.copy(dest.target);
    this.flyTo(dest.pos, dest.target, 3.4, () => {
      this.introDollyActive = false;
      this.autoRotateBlend = this.autoRotateAllowed && !this.autoRotateUserPaused ? 1 : 0;
    });
  }

  cancelIntroDolly() {
    if (!this.introDollyActive) return;
    this.introDollyActive = false;
    this.cameraTween = null;
  }

  // Auto-frame hardware bounding box cleanly so closed or exploded model (including lid & antenna) NEVER clips!
  computeFramedHeroPose(exploded = false) {
    const hwBox = new THREE.Box3();
    const tmpMin = new THREE.Vector3();
    const tmpMax = new THREE.Vector3();
    for (const id of COMPONENT_IDS) {
      if (id === 'tree_trunk') continue;
      const c = this.componentCenters.get(id);
      const s = this.componentSizes.get(id);
      if (!c || !s) continue;
      const off = exploded ? (COMPONENT_DATA[id].explodeOffset || [0, 0, 0]) : [0, 0, 0];
      const cx = c.x + off[0];
      const cy = c.y + off[1];
      const cz = c.z + off[2];
      tmpMin.set(cx - s.x * 0.52, cy - s.y * 0.52, cz - s.z * 0.52);
      tmpMax.set(cx + s.x * 0.52, cy + s.y * 0.52, cz + s.z * 0.52);
      hwBox.expandByPoint(tmpMin);
      hwBox.expandByPoint(tmpMax);
    }
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    hwBox.getCenter(center);
    hwBox.getSize(size);

    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.5, this.camera.aspect));
    const fitH = (size.y * 0.5) / Math.tan(vFov / 2);
    const fitW = (size.x * 0.54) / Math.tan(hFov / 2);
    const dist = Math.max(fitH, fitW) * (exploded ? 1.12 : 1.08) + size.z * 0.45;

    const dir = exploded
      ? new THREE.Vector3(0.32, 0.16, 0.93).normalize()
      : new THREE.Vector3(0.38, 0.14, 0.91).normalize();
    return {
      target: center,
      pos: center.clone().addScaledVector(dir, dist),
    };
  }

  autoFrameHardware(exploded = this.isExploded, duration = 0.78) {
    if (!this.componentCenters.size) return;
    const pose = this.computeFramedHeroPose(exploded);
    this.overviewCam.pos.copy(pose.pos);
    this.overviewCam.target.copy(pose.target);
    this.flyTo(pose.pos, pose.target, duration);
  }

  setExploded(open, shouldAutoFrame = false) {
    this.isExploded = Boolean(open);
    this.explodeTarget = this.isExploded ? 1 : 0;
    if (shouldAutoFrame && !this.selectedId) {
      this.cancelIntroDolly();
      this.autoFrameHardware(this.isExploded, 0.78);
    }
  }

  setSubsystemLayer(layerId) {
    this.activeSubsystem = layerId || 'all';
    if (layerId === 'processor' || layerId === 'power' || layerId === 'sensor' || layerId === 'comms') {
      this.setExploded(true, !this.selectedId);
    }
    this.setLoraSignalVisible(layerId === 'comms');
    this._refreshHighlightVisuals();
  }

  setLoraSignalVisible(visible) {
    this.loraSignalVisible = Boolean(visible) && !this.prefersReducedMotion;
    if (!this.loraSignalVisible) {
      for (const r of this.loraRings) r.material.opacity = 0;
    }
  }

  setFsmMode(modeId) {
    if (!FSM_MODES[modeId]) return;
    this.fsmMode = FSM_MODES[modeId];
    this._applyFsmVisuals();
  }

  setAutoRotatePaused(paused) {
    this.autoRotateUserPaused = Boolean(paused);
    if (paused) this.autoRotateBlend = 0;
  }

  setAutoRotateAllowed(allowed) {
    this.autoRotateAllowed = Boolean(allowed) && !this.prefersReducedMotion;
    if (!this.autoRotateAllowed) this.autoRotateBlend = 0;
  }

  flyTo(posArrOrVec, targetArrOrVec, duration = 0.78, onComplete = null) {
    const endPos = Array.isArray(posArrOrVec) ? new THREE.Vector3(...posArrOrVec) : posArrOrVec.clone();
    const endTarget = Array.isArray(targetArrOrVec) ? new THREE.Vector3(...targetArrOrVec) : targetArrOrVec.clone();
    this.cameraTween = {
      startPos: this.camera.position.clone(),
      endPos,
      startTarget: this.controls.target.clone(),
      endTarget,
      startTimeMs: performance.now(),
      duration: this.prefersReducedMotion ? 0.05 : duration,
      onComplete,
    };
  }

  applyChapterKeyframe(kf) {
    if (!kf) return;
    this.cancelIntroDolly();
    this.overviewCam.pos.set(...kf.cameraPos);
    this.overviewCam.target.set(...kf.cameraTarget);
    if (!this.selectedId) {
      this.flyTo(kf.cameraPos, kf.cameraTarget, 0.85);
      this.setExploded(kf.openMode, false);
      this.activeSubsystem = kf.subsystem || 'all';
      this.setLoraSignalVisible(Boolean(kf.showLoraSignal));
      this._refreshHighlightVisuals();
      this.setAutoRotateAllowed(Boolean(kf.autoRotate));
    }
  }

  focusComponent(id, notifyCallback = true) {
    const def = COMPONENT_DATA[id];
    const grp = this.componentGroups.get(id);
    if (!def || !grp) return;

    this.cancelIntroDolly();
    this.selectedId = id;
    this._markUserInteraction();

    if (def.requiresOpen && !this.isExploded) {
      this.setExploded(true, false);
    }

    const baseCenter = this.componentCenters.get(id).clone();
    const off = def.explodeOffset || [0, 0, 0];
    const te = this.explodeTarget;
    const worldCenter = baseCenter.add(new THREE.Vector3(off[0] * te, off[1] * te, off[2] * te));
    const camOff = new THREE.Vector3(...(def.cameraOffset || [0.25, 0.08, 0.28]));
    const destPos = worldCenter.clone().add(camOff);

    this.setLoraSignalVisible(id === 'antenna_lora' || id === 'module_lora_sx1278');
    this.flyTo(destPos, worldCenter, 0.68);
    this._refreshHighlightVisuals();

    if (notifyCallback && this.callbacks.onSelect) {
      this.callbacks.onSelect(id);
    }
  }

  clearSelection(returnToOverview = true) {
    this.selectedId = null;
    this._refreshHighlightVisuals();
    if (returnToOverview) {
      this.flyTo(this.overviewCam.pos, this.overviewCam.target, 0.75);
    }
  }

  _animate() {
    if (this.disposed) return;
    this._rafId = requestAnimationFrame(this._animate);

    const dt = Math.min(this.clock.getDelta(), 0.05);
    const elapsed = this.clock.elapsedTime;
    const now = performance.now();

    // 1. Exploded View Interpolation + Leader Lines (snappy 0.7s open/close)
    const diff = this.explodeTarget - this.explodeCurrent;
    if (Math.abs(diff) > 0.0005) {
      const speed = this.prefersReducedMotion ? 16 : 8.0;
      this.explodeCurrent += diff * Math.min(1, dt * speed);
      const e = easeInOutCubic(THREE.MathUtils.clamp(this.explodeCurrent, 0, 1));

      for (const id of COMPONENT_IDS) {
        const grp = this.componentGroups.get(id);
        const base = this.componentBaseTransforms.get(id);
        const def = COMPONENT_DATA[id];
        if (!grp || !base || !def) continue;
        const off = def.explodeOffset || [0, 0, 0];
        grp.position.set(base.pos.x + off[0] * e, base.pos.y + off[1] * e, base.pos.z + off[2] * e);
        if (def.explodeRotation) {
          grp.rotation.set(
            base.rot.x + def.explodeRotation[0] * e,
            base.rot.y + def.explodeRotation[1] * e,
            base.rot.z + def.explodeRotation[2] * e
          );
        }
      }

      const wireAlpha = 1.0 - e * 0.78;
      for (const wm of this.wiringMaterials) wm.opacity = wireAlpha;
      this.interiorFill.intensity = e * 0.45;

      if (this.leaderLines && this.leaderLinePositions) {
        this.leaderLines.material.opacity = Math.max(0, (e - 0.18) * 0.56);
        for (let i = 0; i < this.leaderLineList.length; i++) {
          const item = this.leaderLineList[i];
          const b = i * 6;
          this.leaderLinePositions[b] = item.anchor.x;
          this.leaderLinePositions[b + 1] = item.anchor.y;
          this.leaderLinePositions[b + 2] = item.anchor.z;
          this.leaderLinePositions[b + 3] = item.anchor.x + item.offset.x * e;
          this.leaderLinePositions[b + 4] = item.anchor.y + item.offset.y * e;
          this.leaderLinePositions[b + 5] = item.anchor.z + item.offset.z * e;
        }
        this.leaderLines.geometry.attributes.position.needsUpdate = true;
      }

      this.loraWaveGroup.position.set(0.088 + 0.018 * e, 0.285 + 0.012 * e, 0.002);
    }

    // 2. Smooth Fly-To / Intro Dolly OR Idle Auto-Rotate (wall-clock timing for frame-rate independence)
    if (this.cameraTween) {
      const elapsedSec = Math.max(0, (now - this.cameraTween.startTimeMs) / 1000);
      const t = Math.min(1, elapsedSec / this.cameraTween.duration);
      const k = easeInOutCubic(t);
      this.camera.position.lerpVectors(this.cameraTween.startPos, this.cameraTween.endPos, k);
      this.controls.target.lerpVectors(this.cameraTween.startTarget, this.cameraTween.endTarget, k);
      if (t >= 1) {
        const done = this.cameraTween.onComplete;
        this.cameraTween = null;
        if (done) done();
      }
    } else {
      const canAutoRotate =
        this.autoRotateAllowed &&
        !this.autoRotateUserPaused &&
        !this.isPointerDragging &&
        !this.selectedId &&
        !this.introDollyActive &&
        now - this.lastInteractionMs >= this.idleResumeDelayMs;

      const targetBlend = canAutoRotate ? 1 : 0;
      this.autoRotateBlend += (targetBlend - this.autoRotateBlend) * Math.min(1, dt * 1.4);

      if (this.autoRotateBlend > 0.005) {
        this.idleTime += dt * this.autoRotateBlend;
        const offset = this.camera.position.clone().sub(this.controls.target);
        const spherical = new THREE.Spherical().setFromVector3(offset);
        spherical.theta += dt * 0.12 * this.autoRotateBlend;
        spherical.phi = THREE.MathUtils.clamp(
          spherical.phi + Math.cos(this.idleTime * 0.65) * dt * 0.016 * this.autoRotateBlend,
          0.45,
          Math.PI * 0.52
        );
        offset.setFromSpherical(spherical);
        this.camera.position.copy(this.controls.target).add(offset);
      }
    }

    this.controls.update();

    // 3. Hover Raycasting
    if (this.pointerInside && !this.isPointerDragging && this.hoverDirty) {
      this.hoverDirty = false;
      this._setHovered(this._raycastComponent());
    }

    // 4. Realistic PCB Status LED + Subtle LoRa Signal + Panorama Grass & Falling Leaves
    const ledWave = Math.sin(elapsed * Math.PI * 2 * this.fsmMode.blinkHz) * 0.5 + 0.5;
    const ledBoost = 0.6 + Math.pow(ledWave, 2.0) * 2.55;
    for (const mesh of this.ledMeshes) {
      if (mesh.material) mesh.material.emissiveIntensity = ledBoost;
    }

    if (this.loraSignalVisible) {
      for (const ring of this.loraRings) {
        const p = (elapsed * 0.38 + ring.userData.phaseOffset) % 1;
        const s = 0.6 + p * 3.6;
        ring.scale.set(s, s, s);
        ring.material.opacity = Math.sin(p * Math.PI) * 0.16;
      }
    }

    this.forestEnv.update(dt, elapsed, this.prefersReducedMotion);
    this.composer.render();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this._rafId);
    if (this._resizeObserver) this._resizeObserver.disconnect();
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.controls.dispose();
    this.composer.dispose();
    if (this.envRT) this.envRT.dispose();
    this.renderer.dispose();
  }
}
