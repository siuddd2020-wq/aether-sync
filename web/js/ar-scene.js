/**
 * Three.js WebGL AR Overlay Scene for Aether Sync (裂界共鳴)
 *
 * Features:
 * - Responsive auto-fit camera (adapts to narrow desktop & portrait mobile aspect ratios)
 * - Interactive orbit / pan / zoom in Simulator Mode + Reset View
 * - Exponential pose smoothing (LERP position/scale + SLERP quaternion) & 300ms persistence buffer
 * - Bottom-center anchored upright 2.5D transparent AR sprites (../assets/ar_sprites/sprite_{tag_id}.png)
 * - Floor-plane 5-element Wu Xing Qi-Flow synergy beams (y ≈ 0.04) connecting adjacent lane rings
 * - Swirling dark Ambush mist & "?" tactical cube for face-down slots
 * - Live AR header-tag offset: anchors sprite down toward card center from top-right 12.2mm header tag
 */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';
import { computeUnitStats, ELEMENT_META, evaluateFrontRowSynergy } from './rules.js';

const PERSISTENCE_MS = 1200;
const POS_LERP = 0.28;
const ROT_SLERP = 0.25;

// Wider lane spacing so wide sprites (#101, #104, #110) and HUDs never crowd
const LANE_X = [-2.55, 0, 2.55];
const FRONT_Z = 0.05;
const BACK_Z = 1.75;

function createHudTexture(stats, options = {}) {
  const { rested = false, isShadow = false, healGlow = false } = options;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 172;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const rr = (x, y, w, h, r) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  };

  rr(12, 12, 488, 148, 22);
  ctx.fillStyle = isShadow ? 'rgba(18, 12, 30, 0.90)' : 'rgba(11, 15, 24, 0.88)';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = isShadow ? '#9d6bff' : (healGlow ? '#2e9e5b' : stats.hex);
  ctx.stroke();

  // Element badge
  rr(28, 28, 56, 56, 14);
  ctx.fillStyle = isShadow ? '#6b3fa0' : stats.hex;
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 34px "PingFang TC", "Microsoft JhengHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(isShadow ? '影' : stats.elementZh, 56, 57);

  // Card name
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 33px "PingFang TC", "Microsoft JhengHei", sans-serif';
  ctx.fillText(stats.nameZh, 98, 52);

  // Status pills
  ctx.font = 'bold 20px ui-monospace, sans-serif';
  if (rested) {
    rr(380, 32, 102, 34, 10);
    ctx.fillStyle = 'rgba(242, 201, 76, 0.94)';
    ctx.fill();
    ctx.fillStyle = '#111111';
    ctx.textAlign = 'center';
    ctx.fillText('橫置 90°', 431, 50);
  } else if (healGlow) {
    rr(372, 32, 110, 34, 10);
    ctx.fillStyle = 'rgba(46, 158, 91, 0.94)';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.fillText('相生 +1HP', 427, 50);
  }

  // ATK & HP bars
  ctx.textAlign = 'center';
  rr(28, 96, 150, 48, 12);
  ctx.fillStyle = '#E0432D';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 28px ui-monospace, sans-serif';
  ctx.fillText(`⚔ ${stats.atk}`, 103, 121);

  rr(192, 96, 150, 48, 12);
  ctx.fillStyle = stats.hp <= 1 ? '#b91c1c' : '#1b998b';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(`♥ ${stats.hp}/${stats.maxHp}`, 267, 121);

  // Energy injection pips (max 3)
  ctx.textAlign = 'left';
  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 18px sans-serif';
  ctx.fillText('能量', 356, 118);
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(416 + i * 26, 119, 9, 0, Math.PI * 2);
    if (i < stats.energy) {
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createBackCubeTexture(label = '?') {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1d1330';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#b388ff';
  ctx.lineWidth = 14;
  ctx.strokeRect(12, 12, 232, 232);
  ctx.fillStyle = '#f2c94c';
  ctx.font = 'bold 120px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 134);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMistTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 120);
  grad.addColorStop(0, 'rgba(130, 72, 220, 0.85)');
  grad.addColorStop(0.5, 'rgba(40, 18, 68, 0.6)');
  grad.addColorStop(1, 'rgba(10, 6, 18, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class AetherARScene {
  constructor(canvasEl, cardsByTagId) {
    this.canvas = canvasEl;
    this.cardsByTagId = cardsByTagId;
    this.renderer = new THREE.WebGLRenderer({ canvas: canvasEl, alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.05, 100);

    // Interactive orbit/pan/zoom camera state (Simulator Mode)
    this.drawerOpen = true;
    this.orbit = {
      yaw: 0,
      pitch: 0.62, // ~35.5° elevation angle
      distance: 8.8,
      baseDistance: 8.8,
      target: new THREE.Vector3(0, 0.55, 0.65)
    };

    this.scene.add(new THREE.AmbientLight(0xffffff, 1.0));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(4, 8, 5);
    this.scene.add(keyLight);

    this.textureLoader = new THREE.TextureLoader();
    this.spriteTextureCache = new Map();
    this.mistTexture = createMistTexture();
    this.trapCubeTexture = createBackCubeTexture('?');

    this.boardGroup = new THREE.Group();
    this.scene.add(this.boardGroup);

    this.tablePlane = this._buildTabletopBase();
    this.boardGroup.add(this.tablePlane);

    this.fieldAura = this._buildFieldAura();
    this.boardGroup.add(this.fieldAura);

    this.frontGroups = [];
    this.backGroups = [];
    this.synergyGroup = new THREE.Group();
    this.boardGroup.add(this.synergyGroup);

    this.liveTagNodes = new Map();
    this.liveModeGroup = new THREE.Group();
    this.scene.add(this.liveModeGroup);

    this.mode = 'simulator';
    this.clock = new THREE.Clock();
    this.synergyBeams = [];

    this._initPointerControls();
    this.resize();
    this.resetCamera();
    this._raf = requestAnimationFrame(this._animate);
  }

  _initPointerControls() {
    let dragging = false;
    let panMode = false;
    let lastX = 0;
    let lastY = 0;

    this.canvas.addEventListener('contextmenu', (e) => {
      if (this.mode === 'simulator') e.preventDefault();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'simulator') return;
      dragging = true;
      panMode = e.button === 2 || e.shiftKey;
      lastX = e.clientX;
      lastY = e.clientY;
      this.canvas.setPointerCapture?.(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging || this.mode !== 'simulator') return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;

      if (panMode) {
        const panScale = this.orbit.distance * 0.0014;
        this.orbit.target.x = THREE.MathUtils.clamp(this.orbit.target.x - dx * panScale, -3.5, 3.5);
        this.orbit.target.z = THREE.MathUtils.clamp(this.orbit.target.z - dy * panScale, -2.0, 3.2);
      } else {
        this.orbit.yaw = THREE.MathUtils.clamp(this.orbit.yaw - dx * 0.006, -0.95, 0.95);
        this.orbit.pitch = THREE.MathUtils.clamp(this.orbit.pitch + dy * 0.005, 0.25, 1.32);
      }
      this._applyCameraTransform();
    });

    const endDrag = () => { dragging = false; };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);

    this.canvas.addEventListener('wheel', (e) => {
      if (this.mode !== 'simulator') return;
      e.preventDefault();
      this.orbit.distance = THREE.MathUtils.clamp(
        this.orbit.distance * (1 + Math.sign(e.deltaY) * 0.09),
        4.5,
        22.0
      );
      this._applyCameraTransform();
    }, { passive: false });
  }

  _computeAutoFitDistance() {
    const aspect = Math.max(0.42, this.camera.aspect || 1);
    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);

    // Total horizontal span needed: 3 lanes (-2.55..+2.55) + outer HUD/sprite half-widths (~1.1) + side padding
    const requiredWidth = 8.4;
    const requiredHeight = this.drawerOpen ? 6.2 : 5.0;

    const distH = (requiredWidth * 0.5) / Math.tan(hFovRad * 0.5);
    const distV = (requiredHeight * 0.5) / Math.tan(vFovRad * 0.5);
    return Math.max(7.6, distH, distV);
  }

  _applyCameraTransform() {
    const { yaw, pitch, distance, target } = this.orbit;
    const horiz = distance * Math.cos(pitch);
    const x = target.x + Math.sin(yaw) * horiz;
    const y = target.y + Math.sin(pitch) * distance;
    const z = target.z + Math.cos(yaw) * horiz;
    this.camera.position.set(x, y, z);
    this.camera.lookAt(target);
  }

  resetCamera() {
    this.orbit.baseDistance = this._computeAutoFitDistance();
    this.orbit.distance = this.orbit.baseDistance;
    this.orbit.yaw = 0;
    this.orbit.pitch = this.camera.aspect < 0.9 ? 0.68 : 0.60;
    // Shift look target slightly downward when drawer is open so Back Row stays clearly above the panel
    this.orbit.target.set(0, this.drawerOpen ? 0.20 : 0.62, this.drawerOpen ? 1.15 : 0.68);
    this._applyCameraTransform();
  }

  setDrawerOpen(isOpen) {
    this.drawerOpen = Boolean(isOpen);
    if (this.mode === 'simulator') {
      this.resetCamera();
    }
  }

  _buildTabletopBase() {
    const g = new THREE.Group();

    const baseGeo = new THREE.PlaneGeometry(7.8, 4.3);
    const baseMat = new THREE.MeshBasicMaterial({
      color: 0x0f1422,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide
    });
    const base = new THREE.Mesh(baseGeo, baseMat);
    base.rotation.x = -Math.PI / 2;
    base.position.set(0, -0.02, 0.70);
    g.add(base);

    // 3 front-row unit pads
    LANE_X.forEach((lx, idx) => {
      const ringGeo = new THREE.RingGeometry(0.56, 0.66, 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: idx === 1 ? 0xf2c94c : 0xe0432d,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(lx, 0.0, FRONT_Z);
      g.add(ring);
    });

    // 2 back-row trap pads + 1 field pad
    const backX = [-1.95, 0, 1.95];
    backX.forEach((bx, idx) => {
      const padGeo = new THREE.PlaneGeometry(1.18, 0.82);
      const padMat = new THREE.MeshBasicMaterial({
        color: idx === 2 ? 0xf2c94c : 0x6b3fa0,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide
      });
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(bx, 0.0, BACK_Z);
      g.add(pad);
    });

    return g;
  }

  _buildFieldAura() {
    const geo = new THREE.RingGeometry(3.55, 3.88, 64);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe0432d,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0, 0.005, 0.55);
    return mesh;
  }

  _getSpriteTexture(tagId) {
    if (this.spriteTextureCache.has(tagId)) {
      return this.spriteTextureCache.get(tagId);
    }
    const card = this.cardsByTagId.get(tagId);
    const path = card?.ar_sprite_path
      ? `../${card.ar_sprite_path}`
      : (card?.image_path ? `../${card.image_path}` : '');
    const tex = this.textureLoader.load(path, (loaded) => {
      loaded.colorSpace = THREE.SRGBColorSpace;
      loaded.needsUpdate = true;
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    this.spriteTextureCache.set(tagId, tex);
    return tex;
  }

  _buildUnitMeshGroup(slot, slotKey, overdriveBuff, healGlow) {
    const g = new THREE.Group();
    const stats = computeUnitStats(slot, overdriveBuff);
    const rested = Boolean(slot.rested);

    if (slot.faceDown) {
      // Swirling dark Ambush mist silhouette
      const coreGeo = new THREE.CylinderGeometry(0.16, 0.46, 1.3, 24, 1, true);
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0x3b1d6a,
        transparent: true,
        opacity: 0.68,
        side: THREE.DoubleSide
      });
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.y = 0.65;
      g.add(core);

      for (let i = 0; i < 3; i++) {
        const mistMat = new THREE.SpriteMaterial({
          map: this.mistTexture,
          transparent: true,
          opacity: 0.72 - i * 0.14,
          depthWrite: false
        });
        const mist = new THREE.Sprite(mistMat);
        mist.scale.set(1.38 + i * 0.22, 1.38 + i * 0.22, 1);
        mist.position.set(0, 0.58 + i * 0.2, i * 0.04);
        mist.userData.swirlSpeed = (i % 2 === 0 ? 1 : -1) * (1.2 + i * 0.4);
        g.add(mist);
      }

      const rGeo = new THREE.RingGeometry(0.50, 0.62, 32);
      const rMat = new THREE.MeshBasicMaterial({
        color: 0x9d6bff,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(rGeo, rMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.025;
      g.add(ring);
    } else {
      // Upright transparent 2.5D AR sprite anchored at bottom-center (scaled ~14% tighter to avoid overlap)
      const tex = this._getSpriteTexture(slot.card.tag_id);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.05,
        side: THREE.DoubleSide,
        depthWrite: true
      });
      const baseDim = 1.62;
      const geo = new THREE.PlaneGeometry(baseDim, baseDim);
      geo.translate(0, baseDim * 0.5, 0);
      const spriteMesh = new THREE.Mesh(geo, mat);
      spriteMesh.position.y = 0.02;
      spriteMesh.rotation.z = rested ? -0.26 : 0;
      spriteMesh.userData.isUnitSprite = true;
      g.add(spriteMesh);

      const applyAspect = () => {
        if (tex.image && tex.image.width && tex.image.height) {
          const aspect = tex.image.width / tex.image.height;
          let h = 1.56;
          let w = h * aspect;
          // Clamp max width so wide sprites (#101, #104, #110) never crowd adjacent lanes
          if (w > 1.98) {
            const shrink = 1.98 / w;
            w *= shrink;
            h *= shrink;
          }
          spriteMesh.scale.set(w / baseDim, h / baseDim, 1);
        }
      };
      if (tex.image?.width) applyAspect();
      else {
        const iv = setInterval(() => {
          if (tex.image?.width) { applyAspect(); clearInterval(iv); }
        }, 120);
        setTimeout(() => clearInterval(iv), 5000);
      }

      // Element aura ring beneath feet
      const ringGeo = new THREE.RingGeometry(0.50, 0.64, 36);
      const ringMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(stats.hex),
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.025;
      g.add(ring);

      // Energy crystals orbiting near base
      for (let e = 0; e < stats.energy; e++) {
        const orb = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.095, 0),
          new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
        );
        orb.userData.orbitIdx = e;
        orb.userData.orbitTotal = stats.energy;
        orb.position.set(Math.cos(e * 2.1) * 0.70, 0.24, Math.sin(e * 2.1) * 0.70);
        g.add(orb);
      }
    }

    // Crisp compact floating HUD above unit (never clips on narrow screens)
    const hudTex = createHudTexture(stats, { rested, isShadow: slot.faceDown, healGlow });
    const hudMat = new THREE.SpriteMaterial({ map: hudTex, transparent: true, depthTest: false });
    const hudSprite = new THREE.Sprite(hudMat);
    hudSprite.scale.set(1.62, 0.54, 1);
    hudSprite.position.set(0, 1.98, 0);
    hudSprite.renderOrder = 20;
    g.add(hudSprite);

    return g;
  }

  _buildBackSlotMesh(slot) {
    const g = new THREE.Group();
    if (slot.faceDown) {
      const cube = new THREE.Mesh(
        new THREE.BoxGeometry(0.54, 0.54, 0.54),
        new THREE.MeshBasicMaterial({ map: this.trapCubeTexture })
      );
      cube.position.y = 0.38;
      cube.userData.spin = true;
      g.add(cube);
    } else {
      const tex = this._getSpriteTexture(slot.card.tag_id);
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(0.92, 0.70),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide })
      );
      plane.position.y = 0.38;
      g.add(plane);
    }
    return g;
  }

  /**
   * Place 5-element Wu Xing Qi-Flow synergy beams flat on the playmat floor plane (y = 0.035)
   * connecting the base rings of adjacent generating lanes — never crossing character chests.
   */
  _rebuildSynergyBeams(links) {
    while (this.synergyGroup.children.length > 0) {
      this.synergyGroup.remove(this.synergyGroup.children[0]);
    }
    this.synergyBeams = [];

    links.forEach((link, idx) => {
      const x1 = LANE_X[link.from];
      const x2 = LANE_X[link.to];
      const dir = Math.sign(x2 - x1);
      // Start & end at the outer edge of each lane's base ring (radius 0.64)
      const startX = x1 + dir * 0.60;
      const endX = x2 - dir * 0.60;
      const midX = (startX + endX) * 0.5;
      // Gentle ground-plane curve along Z (never lifting into sprite chests!)
      const zArc = FRONT_Z + (idx % 2 === 0 ? 0.24 : -0.24);
      const floorY = 0.035;

      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(startX, floorY, FRONT_Z),
        new THREE.Vector3(midX, floorY, zArc),
        new THREE.Vector3(endX, floorY, FRONT_Z)
      );
      const tubeGeo = new THREE.TubeGeometry(curve, 24, 0.048, 8, false);
      const tubeMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(link.hex),
        transparent: true,
        opacity: 0.92
      });
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      this.synergyGroup.add(tube);

      // Glowing floor pulse node riding along the playmat floor beam
      const pulse = new THREE.Mesh(
        new THREE.SphereGeometry(0.095, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      pulse.userData = { curve, offset: idx * 0.37 };
      this.synergyGroup.add(pulse);
      this.synergyBeams.push(pulse);
    });
  }

  setMode(mode) {
    this.mode = mode;
    this.boardGroup.visible = (mode === 'simulator');
    this.liveModeGroup.visible = (mode === 'camera');
    this.canvas.classList.toggle('interactive', mode === 'simulator');
    if (mode === 'simulator') {
      this.resetCamera();
    } else {
      // Screen-aligned frontal camera for Live AR so straight-on & top-down tags
      // never clip the near plane or turn edge-on to the lens.
      this.camera.position.set(0, 0, 8.0);
      this.camera.lookAt(0, 0, 0);
      this.camera.updateMatrixWorld();
    }
  }

  syncBoardState(boardState) {
    this.frontGroups.forEach((g) => this.boardGroup.remove(g));
    this.backGroups.forEach((g) => this.boardGroup.remove(g));
    this.frontGroups = [];
    this.backGroups = [];

    const { links, healTargets } = evaluateFrontRowSynergy(boardState.front);

    boardState.front.forEach((slot, i) => {
      if (!slot) return;
      const g = this._buildUnitMeshGroup(slot, `f_${i}`, boardState.overdriveActive, healTargets.has(i));
      g.position.set(LANE_X[i], 0, FRONT_Z);
      this.boardGroup.add(g);
      this.frontGroups.push(g);
    });

    const backX = [-1.95, 0];
    boardState.back.forEach((slot, i) => {
      if (!slot) return;
      const g = this._buildBackSlotMesh(slot);
      g.position.set(backX[i], 0, BACK_Z);
      this.boardGroup.add(g);
      this.backGroups.push(g);
    });

    if (boardState.fieldTagId) {
      const fCard = this.cardsByTagId.get(boardState.fieldTagId);
      const hex = fCard ? (ELEMENT_META[fCard.element]?.hex || '#f2c94c') : '#f2c94c';
      this.fieldAura.material.color.set(hex);
      this.fieldAura.material.opacity = 0.42;
    } else {
      this.fieldAura.material.opacity = 0.0;
    }

    this._rebuildSynergyBeams(links);
  }

  /**
   * Update Live Camera detections with:
   * - Screen-plane unprojection onto z=0 (never clips near plane or turns edge-on straight-on)
   * - Aspect-aware card-center offset from top-right 12.2mm header tag, safely clamped inside viewport
   * - NaN / degenerate angle guard with smooth upright fallback
   * - Exponential smoothing (LERP/SLERP) & 300ms tracking persistence buffer
   */
  updateLiveDetections(markers, boardRef) {
    const now = performance.now();
    const camDist = 8.0;
    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const visH = 2 * Math.tan(vFovRad * 0.5) * camDist;
    const visW = visH * (this.camera.aspect || 1);

    for (const m of markers) {
      const id = m.id;
      if ((id >= 10 && id <= 15) || (id >= 20 && id <= 25)) continue;
      if (!Number.isFinite(m.cx) || !Number.isFinite(m.cy)) continue;

      const isBack = id === 500 || id === 501;
      const safeAngle = Number.isFinite(m.angleRad) ? m.angleRad : 0;
      const tagW = Number.isFinite(m.tagW) ? m.tagW : (m.sizeNorm || 0.12);
      const tagH = Number.isFinite(m.tagH) ? m.tagH : (m.sizeNorm || 0.12);

      // Shift gently from top-right header tag toward card artwork center (clamped so it stays in frame)
      let normX = m.cx;
      let normY = m.cy;
      if (!isBack) {
        const localDx = -1.15 * Math.min(tagW, 0.18);
        const localDy = 1.35 * Math.min(tagH, 0.18);
        const cosA = Math.cos(safeAngle);
        const sinA = Math.sin(safeAngle);
        const rx = localDx * cosA - localDy * sinA;
        const ry = localDx * sinA + localDy * cosA;
        if (Number.isFinite(rx) && Number.isFinite(ry)) {
          normX += rx;
          normY += ry;
        }
      }

      // Clamp anchor inside visible screen bounds so sprite + floating HUD never clip off edges
      const clampedX = THREE.MathUtils.clamp(normX, 0.15, 0.85);
      const clampedY = THREE.MathUtils.clamp(normY, 0.34, 0.88);

      // Unproject onto z=0 plane facing the camera squarely
      const worldX = (clampedX - 0.5) * visW;
      const worldY = (0.5 - clampedY) * visH;
      const minVis = Math.min(visW, visH);
      const scaleVal = THREE.MathUtils.clamp((minVis * 0.28) * Math.max(0.75, Math.min(1.45, (m.sizeNorm || 0.12) * 5.2)), 0.55, 1.35);

      const targetPos = new THREE.Vector3(worldX, worldY, 0);
      // Upright billboard orientation facing camera (gentle Z tilt only when rested 90°)
      const targetQuat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(0, 0, m.rested ? -0.26 : 0)
      );

      let node = this.liveTagNodes.get(id);
      if (!node) {
        const card = this.cardsByTagId.get(id);
        let group;
        if (isBack) {
          group = this._buildUnitMeshGroup({ faceDown: true, energy: 0, damage: 0, rested: m.rested }, `live_${id}`, false, false);
        } else if (card && card.type === 'unit') {
          group = this._buildUnitMeshGroup({ card, faceDown: false, energy: 0, damage: 0, rested: m.rested }, `live_${id}`, boardRef?.overdriveActive, false);
        } else if (card) {
          group = this._buildBackSlotMesh({ card, faceDown: false });
        } else {
          continue;
        }
        group.position.copy(targetPos);
        group.quaternion.copy(targetQuat);
        group.scale.setScalar(scaleVal);
        this.liveModeGroup.add(group);
        node = { group, lastSeen: now, targetPos, targetQuat, targetScale: scaleVal };
        this.liveTagNodes.set(id, node);
      } else {
        node.lastSeen = now;
        node.targetPos.copy(targetPos);
        node.targetQuat.copy(targetQuat);
        node.targetScale = scaleVal;
      }
    }

    for (const [id, node] of this.liveTagNodes.entries()) {
      if (now - node.lastSeen > PERSISTENCE_MS) {
        this.liveModeGroup.remove(node.group);
        this.liveTagNodes.delete(id);
      }
    }
  }

  resize() {
    const parent = this.canvas.parentElement;
    const w = parent ? parent.clientWidth : window.innerWidth;
    const h = parent ? parent.clientHeight : window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);

    if (this.mode === 'simulator') {
      const nextBase = this._computeAutoFitDistance();
      const zoomRatio = this.orbit.baseDistance > 0 ? this.orbit.distance / this.orbit.baseDistance : 1;
      this.orbit.baseDistance = nextBase;
      this.orbit.distance = THREE.MathUtils.clamp(nextBase * zoomRatio, 4.5, 22.0);
      this._applyCameraTransform();
    }
  }

  _animate = () => {
    this._raf = requestAnimationFrame(this._animate);
    const t = this.clock.getElapsedTime();

    // Animate floor-plane synergy beam pulses
    for (const pulse of this.synergyBeams) {
      const u = (t * 0.65 + pulse.userData.offset) % 1.0;
      const pt = pulse.userData.curve.getPointAt(u);
      pulse.position.set(pt.x, 0.055, pt.z);
    }

    const animateGroupList = (groups) => {
      for (const g of groups) {
        g.traverse((obj) => {
          if (obj.userData?.isUnitSprite) {
            obj.position.y = 0.02 + Math.sin(t * 2.2) * 0.028;
          } else if (obj.userData?.swirlSpeed) {
            obj.material.rotation += 0.008 * obj.userData.swirlSpeed;
          } else if (obj.userData?.orbitTotal) {
            const angle = t * 1.9 + (obj.userData.orbitIdx / obj.userData.orbitTotal) * Math.PI * 2;
            obj.position.x = Math.cos(angle) * 0.70;
            obj.position.z = Math.sin(angle) * 0.70;
            obj.rotation.y = t * 2.5;
          } else if (obj.userData?.spin) {
            obj.rotation.y = t * 1.1;
            obj.rotation.x = Math.sin(t * 1.3) * 0.2;
          }
        });
      }
    };

    animateGroupList(this.frontGroups);
    animateGroupList(this.backGroups);

    for (const node of this.liveTagNodes.values()) {
      node.group.position.lerp(node.targetPos, POS_LERP);
      node.group.quaternion.slerp(node.targetQuat, ROT_SLERP);
      const curScale = node.group.scale.x;
      const nextScale = curScale + (node.targetScale - curScale) * POS_LERP;
      node.group.scale.setScalar(nextScale);

      // Keep Live AR character sprite always facing the camera (billboard) + gentle float
      node.group.traverse((obj) => {
        if (obj.userData?.isUnitSprite) {
          obj.position.y = 0.02 + Math.sin(t * 2.2) * 0.025;
        } else if (obj.userData?.swirlSpeed) {
          obj.material.rotation += 0.008 * obj.userData.swirlSpeed;
        }
      });
    }

    this.renderer.render(this.scene, this.camera);
  };

  destroy() {
    cancelAnimationFrame(this._raf);
    this.renderer.dispose();
  }
}
