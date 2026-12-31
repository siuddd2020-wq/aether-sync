/**
 * Main controller for Aether Sync (裂界共鳴) Mobile WebAR Companion App.
 * Works identically on http://127.0.0.1:8000/web/ and Cloudflare Pages HTTPS.
 */
import { AetherARScene } from './ar-scene.js';
import { createRoomSyncClient } from './firebase-config.js';
import {
  ELEMENT_META,
  evaluateFrontRowSynergy,
  resolveCombatMatchup,
  sanitizePublicBoardState
} from './rules.js';

const DETECT_MAX_DIM = 960; // Keep crisp cell edges on matte printed A4 cards (no squashing!)

let cardsData = null;
const cardsByTagId = new Map();
let unitCards = [];
let fieldCards = [];
let arScene = null;

let mode = 'simulator'; // 'simulator' | 'camera'
let debugMode = false;
let videoStream = null;
let worker = null;
let detectCanvas = null;
let detectCtx = null;
let debugCanvas = null;
let debugCtx = null;
let workerLoopTimer = null;

let syncClient = null;
let roomCode = '1234';
let playerSide = 'A';
let privatePeeks = {}; // slotKey -> tagId

// Local authoritative board state
const boardState = {
  syncPoints: 0,
  shields: 5,
  overdriveActive: false,
  fieldTagId: null,
  front: [null, null, null], // { card, faceDown, rested, energy, damage }
  back: [null, null]         // { card, faceDown }
};

function setChip(id, text, cls = '') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.className = 'status-chip' + (cls ? ' ' + cls : '');
}

async function init() {
  const res = await fetch('../data/cards.json');
  if (!res.ok) throw new Error(`Failed to load cards.json (${res.status})`);
  cardsData = await res.json();

  for (const c of cardsData.cards) {
    cardsByTagId.set(c.tag_id, c);
  }
  unitCards = cardsData.cards.filter((c) => c.type === 'unit');
  fieldCards = cardsData.cards.filter((c) => c.type === 'field');

  // Populate demo starting board showing Wu Xing synergy (木→火→土) right away!
  boardState.front[0] = { card: cardsByTagId.get(101), faceDown: false, rested: false, energy: 1, damage: 0 }; // Wood
  boardState.front[1] = { card: cardsByTagId.get(110), faceDown: false, rested: false, energy: 2, damage: 0 }; // Fire Dragon
  boardState.front[2] = { card: cardsByTagId.get(104), faceDown: false, rested: false, energy: 0, damage: 0 }; // Earth
  boardState.back[0] = { card: cardsByTagId.get(115), faceDown: true };
  boardState.fieldTagId = 117;

  // Populate Field select & Private Peek card select
  const fieldSel = document.getElementById('field-select');
  fieldCards.forEach((f) => {
    const opt = document.createElement('option');
    opt.value = f.tag_id;
    opt.textContent = `${f.name_zh} (${f.id})`;
    fieldSel.appendChild(opt);
  });
  fieldSel.value = String(boardState.fieldTagId || '');

  const peekCardSel = document.getElementById('peek-card-select');
  cardsData.cards.forEach((c) => {
    const opt = document.createElement('option');
    opt.value = c.tag_id;
    opt.textContent = `#${c.tag_id} ${c.name_zh} (${c.type})`;
    peekCardSel.appendChild(opt);
  });

  // Init Three.js AR Scene & Debug Canvas
  arScene = new AetherARScene(document.getElementById('ar-canvas'), cardsByTagId);
  arScene.setMode('simulator');
  debugCanvas = document.getElementById('debug-canvas');
  debugCtx = debugCanvas.getContext('2d');
  resizeDebugCanvas();
  window.addEventListener('resize', () => {
    arScene.resize();
    resizeDebugCanvas();
  });

  // Init AprilTag Web Worker
  initAprilTagWorker();

  // Connect default local-demo room
  await connectRoom(roomCode, playerSide);

  renderControls();
  pushStateAndRender();
}

function resizeDebugCanvas() {
  if (!debugCanvas) return;
  const parent = debugCanvas.parentElement;
  debugCanvas.width = parent ? parent.clientWidth : window.innerWidth;
  debugCanvas.height = parent ? parent.clientHeight : window.innerHeight;
}

function clearDebugCanvas() {
  if (debugCtx && debugCanvas) {
    debugCtx.clearRect(0, 0, debugCanvas.width, debugCanvas.height);
  }
}

function drawDebugQuads(debugQuads, frameW, frameH) {
  if (!debugCtx || !debugCanvas) return;
  clearDebugCanvas();
  if (!debugMode || mode !== 'camera' || !debugQuads || !debugQuads.length) return;

  const cw = debugCanvas.width;
  const ch = debugCanvas.height;
  // Map camera frame coordinates using the same object-fit: cover math as #camera-video
  const scale = Math.max(cw / frameW, ch / frameH);
  const dispW = frameW * scale;
  const dispH = frameH * scale;
  const offX = (cw - dispW) * 0.5;
  const offY = (ch - dispH) * 0.5;

  debugCtx.lineWidth = 2.5;
  debugCtx.font = 'bold 12px ui-monospace, Consolas, monospace';

  for (const q of debugQuads) {
    const pts = q.cornersNorm.map(([nx, ny]) => [offX + nx * dispW, offY + ny * dispH]);
    debugCtx.strokeStyle = q.ok ? '#00FF66' : '#F2C94C';
    debugCtx.fillStyle = q.ok ? 'rgba(0, 255, 102, 0.14)' : 'rgba(242, 201, 76, 0.10)';

    debugCtx.beginPath();
    debugCtx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < 4; i++) debugCtx.lineTo(pts[i][0], pts[i][1]);
    debugCtx.closePath();
    debugCtx.fill();
    debugCtx.stroke();

    const lx = pts[0][0];
    const ly = Math.max(16, pts[0][1] - 6);
    const txt = q.label || '';
    const tw = debugCtx.measureText(txt).width + 8;
    debugCtx.fillStyle = 'rgba(8, 11, 18, 0.85)';
    debugCtx.fillRect(lx - 2, ly - 12, tw, 15);
    debugCtx.fillStyle = q.ok ? '#00FF66' : '#F2C94C';
    debugCtx.fillText(txt, lx + 2, ly);
  }
}

function initAprilTagWorker() {
  detectCanvas = document.createElement('canvas');
  detectCanvas.width = 640;
  detectCanvas.height = 480;
  detectCtx = detectCanvas.getContext('2d', { willReadFrequently: true });

  try {
    worker = new Worker('./js/apriltag-worker.js', { type: 'module' });
    worker.addEventListener('message', (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'ready') {
        console.log(`[AprilTag Worker] Ready with ${msg.tagCount} tag36h11 markers.`);
      } else if (msg.type === 'detections' && mode === 'camera') {
        handleWorkerDetections(msg.markers, msg.elapsedMs, msg.debugQuads, msg.frameW, msg.frameH);
      } else if (msg.type === 'error') {
        console.warn('[AprilTag Worker]', msg.message);
      }
    });
  } catch (err) {
    console.warn('Web Worker unavailable:', err);
  }
}

function handleWorkerDetections(markers, elapsedMs, debugQuads, frameW, frameH) {
  const matAnchors = markers.filter((m) => (m.id >= 10 && m.id <= 15) || (m.id >= 20 && m.id <= 25));
  const cardTags = markers.filter((m) => m.id >= 100);
  const lockStatus = matAnchors.length >= 2 ? 'LOCKED' : 'SEARCHING';
  const resTag = frameW && frameH ? `${frameW}×${frameH}` : '';
  setChip(
    'tracking-chip',
    `AR ${lockStatus} · Anchors: ${matAnchors.length}/6 · Cards: ${cardTags.length} · ${resTag} · ${elapsedMs}ms`,
    matAnchors.length >= 2 || cardTags.length > 0 ? 'tri' : ''
  );
  arScene.updateLiveDetections(markers, boardState);
  drawDebugQuads(debugQuads, frameW || detectCanvas.width, frameH || detectCanvas.height);
}

async function startCameraMode() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setChip('tracking-chip', 'Camera requires HTTPS (Cloudflare Pages) or localhost', '');
    return;
  }
  try {
    videoStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    const video = document.getElementById('camera-video');
    video.srcObject = videoStream;
    await video.play();
    video.classList.add('active');

    mode = 'camera';
    arScene.setMode('camera');
    document.getElementById('btn-mode-camera').classList.add('active');
    document.getElementById('btn-mode-sim').classList.remove('active');
    setDrawerOpen(false);
    setChip('tracking-chip', 'Live Camera Active · Point at Playmat / Cards');

    // Feed worker at ~16 Hz using native camera aspect ratio up to 960px wide (no squashing!)
    clearInterval(workerLoopTimer);
    workerLoopTimer = setInterval(() => {
      if (mode !== 'camera' || !worker || video.readyState < 2 || !video.videoWidth) return;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const scale = Math.min(1, DETECT_MAX_DIM / Math.max(vw, vh));
      const dw = Math.max(160, Math.round(vw * scale));
      const dh = Math.max(160, Math.round(vh * scale));
      if (detectCanvas.width !== dw || detectCanvas.height !== dh) {
        detectCanvas.width = dw;
        detectCanvas.height = dh;
      }
      detectCtx.drawImage(video, 0, 0, dw, dh);
      const imgData = detectCtx.getImageData(0, 0, dw, dh);
      worker.postMessage(
        { type: 'frame', buffer: imgData.data.buffer, width: dw, height: dh, debug: debugMode, ts: performance.now() },
        [imgData.data.buffer]
      );
    }, 60);
  } catch (err) {
    setChip('tracking-chip', `Camera Error: ${err.message} (staying in Simulator)`);
  }
}

function stopCameraMode() {
  clearInterval(workerLoopTimer);
  workerLoopTimer = null;
  if (videoStream) {
    videoStream.getTracks().forEach((t) => t.stop());
    videoStream = null;
  }
  const video = document.getElementById('camera-video');
  video.srcObject = null;
  video.classList.remove('active');

  mode = 'simulator';
  clearDebugCanvas();
  arScene.setMode('simulator');
  document.getElementById('btn-mode-camera').classList.remove('active');
  document.getElementById('btn-mode-sim').classList.add('active');
  setDrawerOpen(true);
  setChip('tracking-chip', 'Simulator Ready (No Camera Required)');
}

function setDrawerOpen(open) {
  const drawer = document.getElementById('sim-drawer');
  const lbl = document.getElementById('drawer-toggle-label');
  drawer.classList.toggle('open', open);
  if (lbl) {
    lbl.textContent = open
      ? '▾ Hide Panel — Simulator Controls (Front L/C/R · Back Row · Combat · Field)'
      : '▴ Show Panel — Simulator Controls (Front L/C/R · Back Row · Combat · Field)';
  }
  if (arScene) arScene.setDrawerOpen(open);
}

async function connectRoom(code, side) {
  if (syncClient) syncClient.destroy();
  roomCode = String(code || '1234').padStart(4, '0').slice(0, 4);
  playerSide = side;

  syncClient = await createRoomSyncClient(roomCode, playerSide, (remoteState, oppSide) => {
    const ambushCount = (remoteState.front || []).filter((s) => s?.state === 'ambush_shadow').length;
    const trapCount = (remoteState.back || []).filter((s) => s?.state === 'face_down_trap').length;
    setChip(
      'opponent-chip',
      `Opp (${oppSide}): Sync ${remoteState.syncPoints}/6 · Shields ${remoteState.shields} · Shadows ${ambushCount} · Traps ${trapCount}`
    );
  });

  privatePeeks = await syncClient.loadPrivatePeek();
  const dot = document.getElementById('sync-dot');
  dot.classList.toggle('offline', syncClient.mode !== 'firestore');
  document.getElementById('sync-label').textContent =
    `${syncClient.mode === 'firestore' ? 'Firestore' : 'Local Demo'} · #${roomCode} (${playerSide})`;

  await syncClient.publishPublic(sanitizePublicBoardState(boardState));
  renderPrivatePeekList();
}

function renderPrivatePeekList() {
  const el = document.getElementById('private-peek-list');
  const entries = Object.entries(privatePeeks);
  if (entries.length === 0) {
    el.textContent = 'No private records yet.';
    return;
  }
  el.innerHTML = entries
    .map(([slotKey, tagId]) => {
      const c = cardsByTagId.get(Number(tagId));
      return `<div><strong>${slotKey}</strong>: ${c ? `#${tagId} ${c.name_zh}` : `#${tagId}`} <em style="color:var(--gold)">(private)</em></div>`;
    })
    .join('');
}

function renderControls() {
  const grid = document.getElementById('slots-grid');
  grid.innerHTML = '';

  const labels = ['Front L (戰靈左)', 'Front C (戰靈中)', 'Front R (戰靈右)'];
  boardState.front.forEach((slot, idx) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'slot-card';
    const selOptions = ['<option value="">— Empty —</option>']
      .concat(
        unitCards.map((u) => {
          const elZh = ELEMENT_META[u.element]?.zh || '';
          const selected = slot && slot.card.tag_id === u.tag_id ? 'selected' : '';
          return `<option value="${u.tag_id}" ${selected}>#${u.tag_id} ${u.name_zh} [${elZh}] (${u.atk}/${u.hp})</option>`;
        })
      )
      .join('');

    cardEl.innerHTML = `
      <h4><span>${labels[idx]}</span><span>${slot ? (slot.faceDown ? '暗影' : '正面') : '空'}</span></h4>
      <select data-lane="${idx}">${selOptions}</select>
      <div class="slot-actions">
        <button class="btn" data-act="flip" data-lane="${idx}">${slot?.faceDown ? 'Reveal' : 'Ambush'}</button>
        <button class="btn" data-act="rest" data-lane="${idx}">${slot?.rested ? 'Upright' : 'Rest 90°'}</button>
        <button class="btn" data-act="en+" data-lane="${idx}">⚡+1 (${slot?.energy || 0}/3)</button>
        <button class="btn" data-act="dmg+" data-lane="${idx}">-1 HP</button>
      </div>
    `;
    grid.appendChild(cardEl);
  });

  // Back-row quick card
  const backCardEl = document.createElement('div');
  backCardEl.className = 'slot-card';
  backCardEl.innerHTML = `
    <h4><span>Back Row (戰術格 ×2)</span><span>Trap / Bluff</span></h4>
    <div class="slot-actions">
      <button class="btn" id="btn-back0-toggle">${boardState.back[0] ? (boardState.back[0].faceDown ? 'B1: ? (Reveal)' : 'B1: Clear') : 'B1: Set Trap'}</button>
      <button class="btn" id="btn-back1-toggle">${boardState.back[1] ? (boardState.back[1].faceDown ? 'B2: ? (Reveal)' : 'B2: Clear') : 'B2: Set Trap'}</button>
    </div>
    <p style="margin:2px 0 0;color:var(--muted);font-size:0.68rem">Face-down slots hide real ID from opponent sync.</p>
  `;
  grid.appendChild(backCardEl);

  grid.querySelectorAll('select[data-lane]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const idx = Number(sel.dataset.lane);
      const val = sel.value ? Number(sel.value) : null;
      boardState.front[idx] = val
        ? { card: cardsByTagId.get(val), faceDown: false, rested: false, energy: 0, damage: 0 }
        : null;
      pushStateAndRender();
      renderControls();
    });
  });

  grid.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.lane);
      const slot = boardState.front[idx];
      if (!slot) return;
      const act = btn.dataset.act;
      if (act === 'flip') slot.faceDown = !slot.faceDown;
      else if (act === 'rest') slot.rested = !slot.rested;
      else if (act === 'en+') slot.energy = ((slot.energy || 0) + 1) % 4;
      else if (act === 'dmg+') {
        const maxHp = slot.faceDown ? 2 : slot.card.hp;
        slot.damage = (slot.damage + 1) % (maxHp + 1);
      }
      pushStateAndRender();
      renderControls();
    });
  });

  const toggleBack = (i, defaultTagId) => {
    if (!boardState.back[i]) boardState.back[i] = { card: cardsByTagId.get(defaultTagId), faceDown: true };
    else if (boardState.back[i].faceDown) boardState.back[i].faceDown = false;
    else boardState.back[i] = null;
    pushStateAndRender();
    renderControls();
  };
  document.getElementById('btn-back0-toggle').addEventListener('click', () => toggleBack(0, 115));
  document.getElementById('btn-back1-toggle').addEventListener('click', () => toggleBack(1, 116));
}

function updateCombatPreview() {
  const laneIdx = Number(document.getElementById('calc-atk-lane').value);
  const defEl = document.getElementById('calc-def-el').value;
  const attacker = boardState.front[laneIdx];
  const out = document.getElementById('combat-result');
  if (!attacker) {
    out.textContent = 'Empty lane';
    return;
  }
  const fakeDef = { card: { element: defEl, hp: 4 }, faceDown: false, damage: 0 };
  const res = resolveCombatMatchup(attacker, fakeDef);
  out.textContent = `${res.label} → 傷害 ${res.effectiveAtk}`;
  out.style.color =
    res.type === 'yinyang' ? '#d8b4fe' :
    res.type === 'advantage' ? '#4ade80' :
    res.type === 'disadvantage' ? '#fb923c' : '#e2e8f0';
}

function pushStateAndRender() {
  document.getElementById('sync-val').textContent = boardState.syncPoints;
  document.getElementById('shield-val').textContent = boardState.shields;
  document.getElementById('btn-overdrive').classList.toggle('active', boardState.overdriveActive);

  const { links, isTriFormation } = evaluateFrontRowSynergy(boardState.front);
  setChip(
    'synergy-chip',
    isTriFormation
      ? '✨ 三才連生陣啟動！(首次行動 +1 共鳴)'
      : `氣脈相生: ${links.length} 條`,
    isTriFormation ? 'tri' : ''
  );

  arScene.syncBoardState(boardState);
  updateCombatPreview();

  if (syncClient) {
    syncClient.publishPublic(sanitizePublicBoardState(boardState));
  }
}

// Wire top/bottom controls
document.getElementById('btn-mode-camera').addEventListener('click', startCameraMode);
document.getElementById('btn-mode-sim').addEventListener('click', stopCameraMode);
document.getElementById('btn-debug').addEventListener('click', (e) => {
  debugMode = !debugMode;
  e.target.classList.toggle('active', debugMode);
  if (!debugMode) clearDebugCanvas();
});
document.getElementById('btn-reset-view').addEventListener('click', () => {
  if (arScene) arScene.resetCamera();
});
document.getElementById('btn-toggle-drawer').addEventListener('click', () => {
  const isOpen = document.getElementById('sim-drawer').classList.contains('open');
  setDrawerOpen(!isOpen);
});

document.getElementById('sync-minus').addEventListener('click', () => {
  boardState.syncPoints = Math.max(0, boardState.syncPoints - 1);
  pushStateAndRender();
});
document.getElementById('sync-plus').addEventListener('click', () => {
  boardState.syncPoints = Math.min(6, boardState.syncPoints + 1);
  pushStateAndRender();
});
document.getElementById('shield-minus').addEventListener('click', () => {
  boardState.shields = Math.max(0, boardState.shields - 1);
  pushStateAndRender();
});
document.getElementById('shield-plus').addEventListener('click', () => {
  boardState.shields = Math.min(5, boardState.shields + 1);
  pushStateAndRender();
});

document.getElementById('btn-overdrive').addEventListener('click', () => {
  if (!boardState.overdriveActive && boardState.syncPoints < 4) {
    setChip('tracking-chip', 'Need 4 Sync Points for 裂界超頻!');
    return;
  }
  if (!boardState.overdriveActive) boardState.syncPoints -= 4;
  boardState.overdriveActive = !boardState.overdriveActive;
  pushStateAndRender();
});

document.getElementById('btn-swap-lc').addEventListener('click', () => {
  [boardState.front[0], boardState.front[1]] = [boardState.front[1], boardState.front[0]];
  pushStateAndRender();
  renderControls();
});
document.getElementById('btn-swap-cr').addEventListener('click', () => {
  [boardState.front[1], boardState.front[2]] = [boardState.front[2], boardState.front[1]];
  pushStateAndRender();
  renderControls();
});
document.getElementById('btn-recharge').addEventListener('click', () => {
  const { healTargets } = evaluateFrontRowSynergy(boardState.front);
  boardState.front.forEach((slot, i) => {
    if (!slot) return;
    slot.rested = false;
    slot.energy = 0;
    if (healTargets.has(i) && slot.damage > 0) slot.damage -= 1;
  });
  boardState.overdriveActive = false;
  pushStateAndRender();
  renderControls();
});

document.getElementById('field-select').addEventListener('change', (e) => {
  boardState.fieldTagId = e.target.value ? Number(e.target.value) : null;
  pushStateAndRender();
});
document.getElementById('calc-atk-lane').addEventListener('change', updateCombatPreview);
document.getElementById('calc-def-el').addEventListener('change', updateCombatPreview);

// Room Modal
document.getElementById('btn-room').addEventListener('click', () => {
  document.getElementById('room-modal').classList.add('open');
});
document.getElementById('btn-room-cancel').addEventListener('click', () => {
  document.getElementById('room-modal').classList.remove('open');
});
document.getElementById('btn-room-join').addEventListener('click', async () => {
  const code = document.getElementById('input-room-code').value.trim();
  const side = document.getElementById('input-player-side').value;
  await connectRoom(code, side);
  document.getElementById('room-modal').classList.remove('open');
});

// 0.5s Private Peek Modal
document.getElementById('btn-peek').addEventListener('click', () => {
  renderPrivatePeekList();
  document.getElementById('peek-modal').classList.add('open');
});
document.getElementById('btn-peek-close').addEventListener('click', () => {
  document.getElementById('peek-modal').classList.remove('open');
});
document.getElementById('btn-peek-save').addEventListener('click', async () => {
  const slotKey = document.getElementById('peek-slot-select').value;
  const tagId = Number(document.getElementById('peek-card-select').value);
  privatePeeks[slotKey] = tagId;
  if (syncClient) await syncClient.savePrivatePeek(privatePeeks);
  renderPrivatePeekList();
});

init().catch((err) => {
  console.error(err);
  setChip('tracking-chip', `Init error: ${err.message}`);
});
