/**
 * UI & Match Controller for Aether Sync (裂界共鳴) v2.3b Battle Arena
 * Supports: Solo vs AI, Online 2-Player Room (Firestore / BroadcastChannel fallback), Local Hotseat
 */
import { ArenaEngine, ELEMENT_INFO, FORMATION_LABELS } from './arena-engine.js';
import { createRoomSyncClient, checkRoomDocOnce, isFirebaseConfigured } from './firebase-config.js';

const ACTIVE_ROOM_STORAGE_KEY = 'aether_sync_arena_active_room';

let engine = null;
let playMode = 'ai';       // 'ai' | 'online' | 'hotseat'
let localSeat = 0;         // 0 or 1 (in hotseat, tracks current active player)
let syncClient = null;
let stateVersion = 0;
let onlineMatchStarted = false;
let coinBannerTimer = null;
let savedReconnectInfo = null;
let voluntaryRoomExit = false;

// Interactive UI selection state
let selectedHandIdx = null;
let selectedAttackerLane = null;
let swapSelecting = false;
let swapFirstLane = null;
let ambushIntent = false;
let aiBusy = false;

function saveActiveOnlineRoom(roomCode, side) {
  try {
    localStorage.setItem(
      ACTIVE_ROOM_STORAGE_KEY,
      JSON.stringify({ roomCode, side: side === 1 ? 1 : 0, savedAt: Date.now() })
    );
  } catch { /* ignore */ }
}

function loadActiveOnlineRoom() {
  try {
    const raw = localStorage.getItem(ACTIVE_ROOM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !/^\d{4}$/.test(String(parsed.roomCode || ''))) return null;
    return { roomCode: String(parsed.roomCode), side: parsed.side === 1 ? 1 : 0 };
  } catch {
    return null;
  }
}

function clearActiveOnlineRoom() {
  savedReconnectInfo = null;
  try { localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY); } catch { /* ignore */ }
  const box = document.getElementById('reconnect-box');
  if (box) box.style.display = 'none';
}

function randomFourDigitCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function buildInviteLink(code) {
  const digits = String(code || '2308').replace(/\D/g, '').padStart(4, '0').slice(0, 4);
  return `${window.location.origin}${window.location.pathname}?room=${digits}`;
}

function updateEndRoomButton() {
  const btn = document.getElementById('btn-end-room');
  if (!btn) return;
  btn.style.display = (playMode === 'online' && syncClient && onlineMatchStarted) ? 'inline-block' : 'none';
}

function applyUrlRoomInvite() {
  const params = new URLSearchParams(window.location.search);
  const rawRoom = (params.get('room') || '').trim();
  if (!/^\d{4}$/.test(rawRoom)) return false;

  playMode = 'online';
  document.querySelectorAll('#lobby-modes .btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === 'online');
  });
  document.getElementById('sel-online-side').value = '1';
  document.getElementById('inp-room-code').value = rawRoom;
  updateLobbyUI();

  const fbNotice = document.getElementById('firebase-notice');
  fbNotice.textContent = `🔗 已透過邀請連結自動帶入房間 #${rawRoom}（Player B 訪客），選好你的牌組即可加入對戰！`;
  return true;
}

async function checkPendingReconnect() {
  const saved = loadActiveOnlineRoom();
  if (!saved) return;
  const docData = await checkRoomDocOnce(saved.roomCode);
  if (docData && (docData.status === 'playing' || docData.status === 'lobby')) {
    savedReconnectInfo = { ...saved, status: docData.status };
    const sideLabel = saved.side === 0 ? 'Player A' : 'Player B';
    const stateLabel = docData.status === 'playing' ? '對戰進行中' : '等待開局中';
    document.getElementById('reconnect-info').textContent =
      `偵測到未結束的聯機房間 #${saved.roomCode}（${sideLabel} · ${stateLabel}）`;
    document.getElementById('btn-reconnect-room').textContent =
      docData.status === 'playing'
        ? `🔄 恢復房間 #${saved.roomCode} 對戰`
        : `🔄 恢復房間 #${saved.roomCode} 等待大廳`;
    document.getElementById('reconnect-box').style.display = 'flex';
  } else {
    clearActiveOnlineRoom();
  }
}

async function init() {
  const res = await fetch('../data/cards.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const cardsData = await res.json();
  engine = new ArenaEngine(cardsData);

  const fbNotice = document.getElementById('firebase-notice');
  fbNotice.textContent = isFirebaseConfigured()
    ? '✅ Firebase Firestore 已連線（集合：arena_rooms/{4位房號} · 單文件即時同步），支援跨手機聯機！'
    : 'ℹ️ 尚未設定 web/js/firebase-config.js 的 Firebase 金鑰，自動啟用「本機雙分頁即時同步（Local Demo）」模式。';

  wireEvents();
  applyUrlRoomInvite();
  renderAll();
  await checkPendingReconnect();
}

function getPerspectiveSeat() {
  if (playMode === 'hotseat') return engine.activePlayer;
  return localSeat;
}

function isMyTurn() {
  return engine.winner === null && engine.activePlayer === getPerspectiveSeat();
}

function clearSelections() {
  selectedHandIdx = null;
  selectedAttackerLane = null;
  swapSelecting = false;
  swapFirstLane = null;
  ambushIntent = false;
}

async function publishOnlineState(extra = {}) {
  if (playMode === 'online' && syncClient) {
    stateVersion += 1;
    await syncClient.publishPublic({
      arenaState: engine.exportState(),
      senderSeat: localSeat,
      stateVersion,
      firstPlayer: engine.firstPlayerIdx === 1 ? 'B' : 'A',
      ...extra
    });
  }
}

function showCoinBanner(text) {
  const el = document.getElementById('coin-banner');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(coinBannerTimer);
  coinBannerTimer = setTimeout(() => el.classList.remove('show'), 4200);
}

function resolveFirstPlayer(turnOrderMode) {
  if (turnOrderMode === 'A') return { firstIdx: 0, wasRandom: false };
  if (turnOrderMode === 'B') return { firstIdx: 1, wasRandom: false };
  return { firstIdx: Math.random() < 0.5 ? 0 : 1, wasRandom: true };
}

function updateLobbyUI() {
  const isOnline = playMode === 'online';
  const side = Number(document.getElementById('sel-online-side').value);
  document.getElementById('local-deck-options').style.display = isOnline ? 'none' : 'flex';
  document.getElementById('online-options').style.display = isOnline ? 'flex' : 'none';
  // In Online mode, only Host (Player A) configures Turn Order
  document.getElementById('turn-order-wrap').style.display = (!isOnline || side === 0) ? 'flex' : 'none';
  const startBtn = document.getElementById('btn-start-match');
  if (!isOnline) {
    startBtn.textContent = '🚀 開始對戰';
  } else {
    startBtn.textContent = side === 0 ? '🏠 建立房間並鎖定牌組' : '✅ 準備就緒 / 加入對戰';
  }
}

function setHint(text) {
  document.getElementById('hint-label').textContent = text;
}

function renderAll() {
  if (!engine) return;
  const meIdx = getPerspectiveSeat();
  const oppIdx = 1 - meIdx;
  const me = engine.players[meIdx];
  const opp = engine.players[oppIdx];

  // Top & bottom bars
  document.getElementById('my-name').textContent = `${me.name} (Deck ${me.deckId})`;
  document.getElementById('my-shields').textContent = me.shields.length;
  document.getElementById('my-energy').textContent = `${me.energyReady}/${me.energyTotal}`;
  document.getElementById('my-sync').textContent = me.syncPoints;
  document.getElementById('my-deck-cnt').textContent = me.deck.length;
  document.getElementById('my-disc-cnt').textContent = me.discard.length;
  document.getElementById('my-bar').classList.toggle('active-turn', engine.activePlayer === meIdx);

  document.getElementById('opp-name').textContent = `${opp.name} (Deck ${opp.deckId})`;
  document.getElementById('opp-shields').textContent = opp.shields.length;
  document.getElementById('opp-energy').textContent = `${opp.energyReady}/${opp.energyTotal}`;
  document.getElementById('opp-sync').textContent = opp.syncPoints;
  document.getElementById('opp-hand-cnt').textContent = opp.hand.length;
  document.getElementById('opp-deck-cnt').textContent = opp.deck.length;
  document.getElementById('opp-bar').classList.toggle('active-turn', engine.activePlayer === oppIdx);

  // Formation badges
  const renderFormBadge = (elId, p) => {
    const f = engine.getFormations(p);
    const key = f.primaryTriad || (f.taijiDuality ? 'taiji_duality' : null);
    const el = document.getElementById(elId);
    if (key) {
      const info = FORMATION_LABELS[key];
      const paused = (key === 'neutral_triad' && engine.unitCurrentHp(p, 1) < 2) ? '（過熱暫停）' : '';
      el.textContent = `✨ ${info.zh}${paused}`;
      el.title = info.desc;
      el.style.display = 'inline-flex';
    } else {
      el.style.display = 'none';
    }
  };
  renderFormBadge('my-form', me);
  renderFormBadge('opp-form', opp);

  // Center turn / field / controls
  document.getElementById('turn-label').textContent = `第 ${engine.turn} 回合 · ${engine.players[engine.activePlayer].name}`;
  const fCard = engine.fieldCardId ? engine.card(engine.fieldCardId) : null;
  document.getElementById('field-chip').textContent = fCard ? `🌌 領域：${fCard.name_zh}` : '🌌 領域：無';

  const myTurn = isMyTurn() && !aiBusy && !engine.pendingCombat;
  document.getElementById('btn-end-turn').disabled = !myTurn;
  document.getElementById('btn-swap').disabled = !myTurn || engine.phase !== 'main' || (me.swapUsedTurn === engine.turn && !me.extraSwapAvailable);
  document.getElementById('btn-swap').classList.toggle('active', swapSelecting);
  document.getElementById('btn-overdrive').disabled = !myTurn || engine.phase !== 'main' || me.syncPoints < 4 || me.overdriveUsedTurn === engine.turn;
  document.getElementById('btn-cancel-select').style.display = (selectedHandIdx != null || selectedAttackerLane != null || swapSelecting) ? 'inline-block' : 'none';

  // Shield direct-attack button when attacker selected and opponent has no Guard unit
  const oppHasGuard = opp.front.some((u) => u && engine.unitHasKeyword(u, '守護'));
  document.getElementById('btn-attack-shield').style.display = (selectedAttackerLane != null && !oppHasGuard) ? 'inline-block' : 'none';

  // Render Traps (strict privacy for opponent)
  renderTrapSlots('opp-traps', opp, false);
  renderTrapSlots('my-traps', me, true);

  // Render Front Lanes
  renderLanes('opp-lanes', oppIdx, false);
  renderLanes('my-lanes', meIdx, true);

  // Render Hand
  renderHand(meIdx);

  // Battle Log
  const logEl = document.getElementById('log-list');
  logEl.innerHTML = engine.log.slice(-30).reverse().map((l) => `<div><strong>T${l.turn}</strong> ${l.msg}</div>`).join('');

  // Game Over modal
  const goOverlay = document.getElementById('gameover-overlay');
  if (engine.winner !== null) {
    document.getElementById('gameover-title').textContent =
      engine.winner === meIdx ? '🏆 你獲勝了！' : `💀 ${engine.players[engine.winner].name} 獲勝`;
    document.getElementById('gameover-desc').textContent = `${engine.endReason}（共 ${engine.turn} 回合）`;
    goOverlay.classList.add('open');
    if (playMode === 'online') clearActiveOnlineRoom();
  } else {
    goOverlay.classList.remove('open');
  }

  updateEndRoomButton();
}

function renderTrapSlots(elId, p, isMine) {
  const el = document.getElementById(elId);
  el.innerHTML = p.back.map((b, i) => {
    if (!b) return `<div class="trap-slot">後排 ${i + 1}</div>`;
    const label = isMine ? engine.card(b.cardId).name_zh : '？蓋卡';
    return `<div class="trap-slot filled" title="${isMine ? engine.card(b.cardId).effect_zh : '面朝下戰術卡'}">${label}</div>`;
  }).join('');
}

function renderLanes(elId, pIdx, isMine) {
  const container = document.getElementById(elId);
  const p = engine.players[pIdx];
  const f = engine.getFormations(p);
  const laneNames = ['左翼 L', '中軍 C', '右翼 R'];
  const ev = engine.lastEvent && (Date.now() - engine.lastEvent.ts < 600) ? engine.lastEvent : null;

  container.innerHTML = '';
  for (let lane = 0; lane < 3; lane++) {
    const u = p.front[lane];
    const div = document.createElement('div');
    div.className = 'unit-lane';
    if (f.inSyn.has(lane)) div.classList.add('synergy-linked');

    // Highlight selectable targets
    if (isMine && selectedHandIdx != null) {
      const hc = engine.card(p.hand[selectedHandIdx]);
      if (hc?.type === 'unit') {
        if (!u && !ambushIntent) div.classList.add('selectable');
        if (!u && ambushIntent && hc.level === 1) div.classList.add('selectable');
        if (u && !ambushIntent && engine.canEvolve(p, lane, hc.id).ok) div.classList.add('selectable');
      }
    }
    if (isMine && swapSelecting) div.classList.add('selectable');
    if (isMine && selectedAttackerLane === lane) div.classList.add('selectable');
    if (!isMine && selectedAttackerLane != null && u) {
      const canTarget = engine.unitHasKeyword(u, '守護') || u.rested;
      if (canTarget) div.classList.add('attack-target');
    }

    // Attack/Hit animation class
    if (ev?.type === 'attack' && ev.attackerIdx === pIdx && ev.lane === lane) div.classList.add('anim-attack');
    if (ev?.type === 'hit' && ev.targetIdx === pIdx && ev.lane === lane) div.classList.add('anim-hit');
    if (ev?.type === 'clash' && ((ev.attackerIdx === pIdx && ev.atkLane === lane) || (ev.attackerIdx !== pIdx && ev.targetLane === lane))) {
      div.classList.add('anim-hit');
    }

    if (!u) {
      div.innerHTML = `<span class="lane-tag">${laneNames[lane]}</span><span style="font-size:0.7rem;color:var(--muted);opacity:0.6">空戰靈格</span>`;
    } else {
      const elKey = engine.unitElement(u);
      const elMeta = ELEMENT_INFO[elKey] || ELEMENT_INFO.neutral;
      const atk = engine.effectiveAtk(p, lane);
      const hp = engine.unitCurrentHp(p, lane);
      const maxHp = engine.unitMaxHp(p, lane);
      const c = engine.card(u.cardId);

      // Strict privacy: opponent face-down shadow hides real card identity
      const showShadow = u.faceDown;
      const displayName = showShadow ? (isMine ? `影(${c.name_zh})` : '潛伏暗影') : c.name_zh;
      const kwBadges = (!showShadow && c.keywords?.length) ? c.keywords.map((k) => k[0]).join('') : '';

      const visualHtml = showShadow
        ? `<div class="shadow-mist">?</div>`
        : `<img class="unit-sprite ${u.rested ? 'rested' : ''}" src="../${c.ar_sprite_path || c.image_path}" alt="${c.name_en}" />`;

      let quickHtml = '';
      if (isMine && isMyTurn() && !aiBusy && !engine.pendingCombat) {
        const btns = [];
        if (u.faceDown && engine.phase === 'main' && u.summonedTurn < engine.turn) {
          btns.push(`<button class="mini-btn" data-q="flip" data-lane="${lane}">翻開 0費</button>`);
        }
        if (engine.phase === 'main' && p.energyReady > 0 && u.injectedEnergy < 3) {
          btns.push(`<button class="mini-btn" data-q="inject" data-lane="${lane}">+1攻</button>`);
        }
        if (engine.canUnitAttack(pIdx, lane)) {
          btns.push(`<button class="mini-btn" style="background:#c93420" data-q="atk" data-lane="${lane}">⚔攻</button>`);
        }
        if (btns.length) quickHtml = `<div class="unit-quick-bar">${btns.join('')}</div>`;
      }

      div.style.setProperty('--el-hex', showShadow ? '#9d6bff' : elMeta.hex);
      div.innerHTML = `
        <span class="lane-tag">${laneNames[lane]}${kwBadges ? ' · ' + kwBadges : ''}</span>
        ${quickHtml}
        <div class="element-ring"></div>
        ${visualHtml}
        <div class="unit-hud">
          <span class="unit-name">${displayName}</span>
          <span class="unit-nums">
            <span class="num-atk">⚔${atk}</span>
            <span class="num-hp">♥${hp}/${maxHp}</span>
            ${u.injectedEnergy ? `<span class="num-en">💎${u.injectedEnergy}</span>` : ''}
          </span>
        </div>
      `;
    }

    div.addEventListener('click', (e) => {
      const qBtn = e.target.closest('[data-q]');
      if (qBtn) {
        e.stopPropagation();
        handleQuickUnitAction(qBtn.dataset.q, Number(qBtn.dataset.lane));
        return;
      }
      handleLaneClick(pIdx, lane, isMine);
    });
    container.appendChild(div);
  }
}

function renderHand(meIdx) {
  const me = engine.players[meIdx];
  const tray = document.getElementById('my-hand');
  tray.innerHTML = '';

  me.hand.forEach((cid, idx) => {
    const c = engine.card(cid);
    const elMeta = ELEMENT_INFO[c.element] || ELEMENT_INFO.neutral;
    const cardEl = document.createElement('div');
    cardEl.className = 'hand-card' + (selectedHandIdx === idx ? ' selected' : '');
    cardEl.style.setProperty('--el-hex', elMeta.hex);
    const statLine = c.type === 'unit' ? `Lv.${c.level} ${c.atk}/${c.hp}` : c.type.toUpperCase();
    cardEl.innerHTML = `
      <img src="../${c.image_path}" alt="${c.name_en}" />
      <div class="hand-card-meta">
        <div class="hand-card-top"><span>${c.cost}費 ${elMeta.zh}</span><span>${statLine}</span></div>
        <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${c.name_zh}</div>
      </div>
    `;
    cardEl.addEventListener('click', () => {
      if (selectedHandIdx === idx) {
        openInspect(cid);
        return;
      }
      selectedHandIdx = idx;
      selectedAttackerLane = null;
      swapFirstLane = null;
      ambushIntent = false;
      updateHandActionBar();
      renderAll();
    });
    tray.appendChild(cardEl);
  });

  updateHandActionBar();
}

function updateHandActionBar() {
  const bar = document.getElementById('selected-hand-actions');
  const me = engine.players[getPerspectiveSeat()];
  if (selectedHandIdx == null || !me.hand[selectedHandIdx]) {
    bar.style.display = 'none';
    return;
  }
  const c = engine.card(me.hand[selectedHandIdx]);
  bar.style.display = 'flex';
  const canPlay = isMyTurn() && engine.phase === 'main' && !aiBusy;
  document.getElementById('btn-act-summon').disabled = !canPlay;
  document.getElementById('btn-act-summon').textContent =
    c.type === 'trap' ? '蓋覆後排 (0費)' :
    c.type === 'unit' ? `召喚 / 進化 (${c.cost}費)` : `發動 (${c.cost}費)`;

  const ambBtn = document.getElementById('btn-act-ambush');
  ambBtn.style.display = (c.type === 'unit' && c.level === 1 && canPlay) ? 'inline-block' : 'none';
  ambBtn.classList.toggle('active', ambushIntent);
}

function openInspect(cid) {
  const c = engine.card(cid);
  const elMeta = ELEMENT_INFO[c.element] || ELEMENT_INFO.neutral;
  document.getElementById('inspect-title').textContent = `${c.name_zh} (${c.id})`;
  document.getElementById('inspect-img').src = `../${c.image_path}`;
  document.getElementById('inspect-stats').textContent = c.type === 'unit'
    ? `屬性：${elMeta.zh}｜費用 ${c.cost}${c.evo_cost != null ? ` / 進化 ${c.evo_cost}` : ''}｜Lv.${c.level}｜ATK ${c.atk} / HP ${c.hp}｜急防 +${c.guard}`
    : `屬性：${elMeta.zh}｜類型：${c.type}｜費用 ${c.cost}｜急防 +${c.guard}`;
  document.getElementById('inspect-effect').textContent = c.effect_zh;
  const trig = document.getElementById('inspect-trigger');
  if (c.trigger_zh) {
    trig.textContent = `⚡ 逆轉：${c.trigger_zh}`;
    trig.style.display = 'block';
  } else {
    trig.style.display = 'none';
  }
  document.getElementById('inspect-overlay').classList.add('open');
}

function handleQuickUnitAction(action, lane) {
  const meIdx = getPerspectiveSeat();
  if (action === 'flip') {
    const r = engine.flipAmbushFree(meIdx, lane);
    if (!r.ok) setHint(r.msg);
    else { publishOnlineState(); renderAll(); }
  } else if (action === 'inject') {
    const r = engine.injectEnergy(meIdx, lane);
    if (!r.ok) setHint(r.msg);
    else { publishOnlineState(); renderAll(); }
  } else if (action === 'atk') {
    selectedAttackerLane = lane;
    selectedHandIdx = null;
    swapFirstLane = null;
    setHint('請點選對手「橫置/守護戰靈」或上方「⚔️ 直擊對手護盾」');
    renderAll();
  }
}

function handleLaneClick(pIdx, lane, isMine) {
  const meIdx = getPerspectiveSeat();
  const me = engine.players[meIdx];

  // 1. Tactical swap mode (2-click: choose any 2 front lanes L/C/R)
  if (isMine && swapSelecting) {
    if (swapFirstLane === null) {
      swapFirstLane = lane;
      setHint(`已選【${['左翼 L', '中軍 C', '右翼 R'][lane]}】，請點選要交換的第 2 格`);
      renderAll();
      return;
    }
    if (swapFirstLane === lane) {
      clearSelections();
      setHint('已取消換陣');
      renderAll();
      return;
    }
    const r = engine.swapLanes(meIdx, swapFirstLane, lane);
    clearSelections();
    setHint(r.ok ? '換陣完成！' : r.msg);
    publishOnlineState();
    renderAll();
    return;
  }

  // 2. Placing / evolving selected hand card onto own lane
  if (isMine && selectedHandIdx != null) {
    const r = engine.playCardFromHand(meIdx, selectedHandIdx, lane, ambushIntent);
    if (!r.ok) {
      setHint(r.msg);
      return;
    }
    clearSelections();
    setHint('出牌完成！');
    publishOnlineState();
    renderAll();
    return;
  }

  // 3. Attacking opponent lane
  if (!isMine && selectedAttackerLane != null) {
    const allowInteractive = (playMode === 'hotseat');
    const r = engine.declareAttack(meIdx, selectedAttackerLane, lane, allowInteractive);
    if (!r.ok) {
      setHint(r.msg);
      return;
    }
    clearSelections();
    publishOnlineState();
    renderAll();
    if (r.awaitingDefense) showDefenseModal();
    return;
  }

  // 4. Otherwise inspect face-up unit
  const u = engine.players[pIdx].front[lane];
  if (u && (!u.faceDown || isMine)) {
    openInspect(u.cardId);
  }
}

function showDefenseModal() {
  const pc = engine.pendingCombat;
  if (!pc) return;
  const def = engine.players[pc.defenderIdx];
  const atk = engine.players[pc.attackerIdx];
  const atkU = atk.front[pc.atkLane];
  const atkVal = engine.effectiveAtk(atk, pc.atkLane) + pc.formAtkBonus;

  document.getElementById('defense-desc').textContent =
    `${atk.name} 的【${engine.card(atkU.cardId).name_zh}】(ATK ${atkVal}) 正在攻擊你的` +
    (pc.targetLane == null ? '護盾！' : `前排戰靈【${def.front[pc.targetLane]?.faceDown ? '潛伏暗影' : engine.card(def.front[pc.targetLane].cardId).name_zh}】！`);

  const box = document.getElementById('defense-options');
  box.innerHTML = '';

  // Active intercept options if attacking shield
  if (pc.targetLane == null) {
    def.front.forEach((ou, i) => {
      if (ou && !ou.rested) {
        const b = document.createElement('button');
        b.className = 'btn gold';
        b.textContent = `🛡️ 主動攔截：${ou.faceDown ? '潛伏暗影' : engine.card(ou.cardId).name_zh} (HP ${engine.unitCurrentHp(def, i)})`;
        b.onclick = () => finishDefenseChoice({ interceptLane: i });
        box.appendChild(b);
      }
    });
  }

  // Guard from hand
  if (!pc.forbidGuard && pc.targetLane != null) {
    def.hand.forEach((cid, hi) => {
      const c = engine.card(cid);
      if ((c.guard || 0) > 0) {
        const b = document.createElement('button');
        b.className = 'btn primary';
        b.textContent = `🛡️ 急防棄牌【${c.name_zh}】（受傷 -${c.guard}）`;
        b.onclick = () => finishDefenseChoice({ guardHandIdx: hi });
        box.appendChild(b);
      }
    });
  }

  // Discard back-row bluff for -1 dmg
  if (pc.targetLane != null) {
    def.back.forEach((bs, bi) => {
      if (bs) {
        const b = document.createElement('button');
        b.className = 'btn yin';
        b.textContent = `🪤 棄後排蓋卡【${engine.card(bs.cardId).name_zh}】（受傷 -1）`;
        b.onclick = () => finishDefenseChoice({ discardBackIdx: bi });
        box.appendChild(b);
      }
    });
  }

  document.getElementById('defense-overlay').classList.add('open');
}

function finishDefenseChoice(choice) {
  document.getElementById('defense-overlay').classList.remove('open');
  engine.resolvePendingCombat(choice);
  publishOnlineState();
  renderAll();
  if (playMode === 'ai' && engine.activePlayer === 1 && engine.winner === null) {
    continueAiAttackLoop();
  }
}

async function runAiTurn() {
  if (playMode !== 'ai' || engine.winner !== null || engine.activePlayer !== 1) return;
  aiBusy = true;
  setHint('🤖 AI 思考與出牌中…');
  renderAll();

  await new Promise((r) => setTimeout(r, 450));
  engine.runAiMainPhase(1);
  renderAll();

  await continueAiAttackLoop();
}

async function continueAiAttackLoop() {
  while (engine.winner === null && engine.activePlayer === 1) {
    await new Promise((r) => setTimeout(r, 450));
    const nextAtk = engine.getNextAiAttack(1);
    if (!nextAtk) break;
    const res = engine.declareAttack(1, nextAtk.lane, nextAtk.targetLane, true);
    renderAll();
    if (res.awaitingDefense) {
      showDefenseModal();
      return; // Resumes in finishDefenseChoice
    }
  }
  if (engine.winner === null && engine.activePlayer === 1) {
    await new Promise((r) => setTimeout(r, 350));
    engine.endTurn();
  }
  aiBusy = false;
  setHint('輪到你的回合！點選手牌召喚或點擊戰靈攻擊');
  renderAll();
}

function wireEvents() {
  // Lobby mode selector
  document.querySelectorAll('#lobby-modes .btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#lobby-modes .btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      playMode = btn.dataset.mode;
      document.getElementById('lobby-wait-box').style.display = 'none';
      updateLobbyUI();
    });
  });

  document.getElementById('sel-online-side').addEventListener('change', updateLobbyUI);
  updateLobbyUI();

  document.getElementById('btn-rand-room').addEventListener('click', () => {
    document.getElementById('inp-room-code').value = randomFourDigitCode();
    document.getElementById('lobby-wait-box').style.display = 'none';
  });

  document.getElementById('btn-copy-room').addEventListener('click', async () => {
    const code = (document.getElementById('inp-room-code').value.trim().replace(/\D/g, '') || '2308').padStart(4, '0').slice(0, 4);
    const inviteUrl = buildInviteLink(code);
    try {
      await navigator.clipboard.writeText(inviteUrl);
      document.getElementById('lobby-wait-status').textContent =
        `📋 已複製邀請連結（?room=${code}），傳給朋友點開選牌即可開戰！`;
    } catch {
      document.getElementById('lobby-wait-status').textContent = `邀請連結：${inviteUrl}`;
    }
  });

  document.getElementById('btn-cancel-wait').addEventListener('click', async () => {
    voluntaryRoomExit = true;
    if (syncClient) {
      if (localSeat === 0 && !onlineMatchStarted && typeof syncClient.deleteRoom === 'function') {
        await syncClient.deleteRoom();
      }
      syncClient.destroy();
      syncClient = null;
    }
    onlineMatchStarted = false;
    clearActiveOnlineRoom();
    updateEndRoomButton();
    document.getElementById('lobby-wait-box').style.display = 'none';
    document.getElementById('btn-start-match').disabled = false;
    voluntaryRoomExit = false;
  });

  document.getElementById('btn-dismiss-reconnect').addEventListener('click', () => {
    clearActiveOnlineRoom();
  });

  document.getElementById('btn-reconnect-room').addEventListener('click', async () => {
    if (!savedReconnectInfo) return;
    const { roomCode, side } = savedReconnectInfo;
    playMode = 'online';
    document.querySelectorAll('#lobby-modes .btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === 'online');
    });
    document.getElementById('sel-online-side').value = String(side);
    document.getElementById('inp-room-code').value = roomCode;
    updateLobbyUI();
    await connectOnlineRoom(roomCode, side, { isReconnect: true });
  });

  document.getElementById('btn-end-room').addEventListener('click', () => {
    if (!syncClient) return;
    document.getElementById('surrender-desc').textContent =
      `確認要投降並結束房間 #${syncClient.roomCode} 嗎？此操作會刪除雲端房間文件、清除重連紀錄並結束目前聯機對局。`;
    document.getElementById('surrender-overlay').classList.add('open');
  });

  document.getElementById('btn-cancel-surrender').addEventListener('click', () => {
    document.getElementById('surrender-overlay').classList.remove('open');
  });

  document.getElementById('btn-confirm-surrender').addEventListener('click', async () => {
    document.getElementById('surrender-overlay').classList.remove('open');
    const closedCode = syncClient ? syncClient.roomCode : '';
    voluntaryRoomExit = true;
    if (syncClient) {
      if (typeof syncClient.deleteRoom === 'function') {
        await syncClient.deleteRoom();
      }
      syncClient.destroy();
      syncClient = null;
    }
    onlineMatchStarted = false;
    clearSelections();
    clearActiveOnlineRoom();
    updateEndRoomButton();
    document.getElementById('gameover-overlay').classList.remove('open');
    document.getElementById('lobby-wait-box').style.display = 'none';
    document.getElementById('btn-start-match').disabled = false;
    document.getElementById('lobby-overlay').classList.add('open');
    if (closedCode) showCoinBanner(`🏳️ 已投降並關閉房間 #${closedCode}`);
    voluntaryRoomExit = false;
  });

  document.getElementById('btn-open-lobby').addEventListener('click', () => {
    document.getElementById('lobby-wait-box').style.display = 'none';
    document.getElementById('btn-start-match').disabled = false;
    document.getElementById('lobby-overlay').classList.add('open');
  });

  async function connectOnlineRoom(code, side, opts = {}) {
    const isReconnect = Boolean(opts.isReconnect);
    const turnOrderMode = document.getElementById('sel-turn-order').value || 'random';
    const myDeck = document.getElementById('sel-my-deck').value;
    const waitBox = document.getElementById('lobby-wait-box');
    const waitStatus = document.getElementById('lobby-wait-status');
    const waitActions = document.getElementById('lobby-wait-actions');
    const startBtn = document.getElementById('btn-start-match');

    clearSelections();
    aiBusy = false;
    onlineMatchStarted = false;
    stateVersion = 0;
    localSeat = side;

    if (syncClient) {
      if (engine.winner !== null && typeof syncClient.deleteRoom === 'function') {
        await syncClient.deleteRoom();
      }
      syncClient.destroy();
      syncClient = null;
    }

    // Single-doc getDoc check BEFORE creating or joining
    const existingBefore = await checkRoomDocOnce(code);
    if (!isReconnect && side === 0) {
      // Room Code Collision Guard: do NOT overwrite an active lobby or playing room
      if (existingBefore && (existingBefore.status === 'lobby' || existingBefore.status === 'playing')) {
        const stateText = existingBefore.status === 'playing' ? '對戰進行中' : '等待開局中';
        waitBox.style.display = 'flex';
        waitActions.style.display = 'none';
        waitStatus.textContent = `⚠️ 房間 #${code} 已被佔用（${stateText}），請點「🎲 隨機」改用其他 4 位房號！`;
        startBtn.disabled = false;
        return;
      }
    } else if (!existingBefore) {
      if (isReconnect) {
        clearActiveOnlineRoom();
        waitBox.style.display = 'flex';
        waitActions.style.display = 'none';
        waitStatus.textContent = `⚠️ 房間 #${code} 已結束或被刪除，請建立新房間。`;
      } else {
        waitBox.style.display = 'flex';
        waitActions.style.display = 'none';
        waitStatus.textContent = `⚠️ 找不到房間 #${code}，請確認房主（Player A）已先建立房間。`;
      }
      startBtn.disabled = false;
      return;
    }
    waitActions.style.display = 'flex';

    let hostStartingLock = false;

    const handleOnlineRoomDoc = async (docData) => {
      if (!docData) return;

      // 1. Both players ready in lobby -> Host (Player A) resolves coin flip ONCE and starts match
      if (docData.status === 'lobby' && docData.lobby) {
        const lb = docData.lobby;
        if (localSeat === 0 && lb.hostReady && lb.guestReady && lb.deckB && !onlineMatchStarted && !hostStartingLock) {
          hostStartingLock = true;
          const modeSetting = lb.turnOrderMode || turnOrderMode || 'random';
          const { firstIdx, wasRandom } = resolveFirstPlayer(modeSetting);
          engine.reset(lb.deckA || myDeck, lb.deckB, ['玩家 A', '玩家 B'], firstIdx);
          onlineMatchStarted = true;
          saveActiveOnlineRoom(code, localSeat);
          waitBox.style.display = 'none';
          document.getElementById('reconnect-box').style.display = 'none';
          startBtn.disabled = false;
          document.getElementById('lobby-overlay').classList.remove('open');
          document.getElementById('mode-badge').textContent = `Online #${code} (A · ${syncClient.mode})`;
          await publishOnlineState({ turnOrderMode: modeSetting });
          renderAll();
          const firstName = firstIdx === 0 ? 'Player A' : 'Player B';
          showCoinBanner(`${wasRandom ? '🎲 擲幣結果' : '⚔️ 先後手'}：${firstName} 先攻！`);
          return;
        }
        if (localSeat === 0 && !lb.guestReady) {
          waitStatus.textContent = `⏳ 房間 #${code} 已建立（你的牌組已鎖定 🔒）— 等待 Player B 加入…`;
        } else if (localSeat === 1 && lb.guestReady) {
          waitStatus.textContent = `✅ 已鎖定你的牌組 🔒 — 等待房主（Player A）擲幣開局…`;
        }
        return;
      }

      // 2. Match started or ongoing state update
      if ((docData.status === 'playing' || docData.status === 'finished') && docData.arenaState) {
        const incomingVer = docData.stateVersion || 0;
        if (!onlineMatchStarted) {
          onlineMatchStarted = true;
          stateVersion = incomingVer;
          engine.importState(docData.arenaState);
          clearSelections();
          if (docData.status === 'playing') {
            saveActiveOnlineRoom(code, localSeat);
          } else {
            clearActiveOnlineRoom();
          }
          waitBox.style.display = 'none';
          document.getElementById('reconnect-box').style.display = 'none';
          startBtn.disabled = false;
          document.getElementById('lobby-overlay').classList.remove('open');
          document.getElementById('mode-badge').textContent = `Online #${code} (${localSeat === 0 ? 'A' : 'B'} · ${syncClient.mode})`;
          renderAll();
          if (isReconnect) {
            showCoinBanner(`🔄 已恢復房間 #${code} 對戰（${localSeat === 0 ? 'Player A' : 'Player B'}）`);
          } else {
            const firstName = (docData.firstPlayer === 'B' || engine.firstPlayerIdx === 1) ? 'Player B' : 'Player A';
            const wasRandom = (docData.turnOrderMode || docData.lobby?.turnOrderMode) === 'random';
            showCoinBanner(`${wasRandom ? '🎲 擲幣結果' : '⚔️ 先後手'}：${firstName} 先攻！`);
          }
          return;
        }
        if (docData.senderSeat !== localSeat && incomingVer >= stateVersion) {
          stateVersion = incomingVer;
          engine.importState(docData.arenaState);
          clearSelections();
          renderAll();
        }
      }
    };

    syncClient = await createRoomSyncClient(
      code,
      localSeat === 0 ? 'A' : 'B',
      handleOnlineRoomDoc,
      {
        isFinished: () => engine && engine.winner !== null,
        onRoomDeleted: () => {
          if (voluntaryRoomExit) return;
          if (syncClient) {
            syncClient.destroy();
            syncClient = null;
          }
          onlineMatchStarted = false;
          clearSelections();
          clearActiveOnlineRoom();
          updateEndRoomButton();
          waitBox.style.display = 'none';
          startBtn.disabled = false;
          document.getElementById('gameover-overlay').classList.remove('open');
          document.getElementById('lobby-overlay').classList.add('open');
          showCoinBanner(`🏳️ 房間 #${code} 已由對方結束並關閉`);
        }
      }
    );

    if (isReconnect) {
      if (existingBefore.status === 'playing' && existingBefore.arenaState) {
        await handleOnlineRoomDoc(existingBefore);
      } else if (existingBefore.status === 'lobby') {
        startBtn.disabled = true;
        waitBox.style.display = 'flex';
        waitStatus.textContent = localSeat === 0
          ? `🔄 已恢復等待大廳 #${code} — 等待 Player B 加入…`
          : `🔄 已恢復等待大廳 #${code} — 等待房主開局…`;
        await handleOnlineRoomDoc(existingBefore);
      }
      return;
    }

    if (localSeat === 0) {
      // Host creates lobby with own deckA (hidden from guest) + turnOrderMode
      startBtn.disabled = true;
      waitBox.style.display = 'flex';
      waitStatus.textContent = `⏳ 房間 #${code} 已建立（你的牌組已鎖定 🔒）— 等待 Player B 加入…`;
      saveActiveOnlineRoom(code, 0);
      await syncClient.createLobby(myDeck, turnOrderMode);
    } else {
      if (existingBefore.status === 'playing' && existingBefore.arenaState) {
        // Guest joining an already-playing room with this code -> reconnect directly
        await handleOnlineRoomDoc(existingBefore);
        return;
      }
      startBtn.disabled = true;
      waitBox.style.display = 'flex';
      waitStatus.textContent = `✅ 已加入房間 #${code} 並鎖定你的牌組 🔒 — 等待房主擲幣開局…`;
      saveActiveOnlineRoom(code, 1);
      await syncClient.joinLobbyAsGuest(myDeck);
    }
  }

  document.getElementById('btn-start-match').addEventListener('click', async () => {
    const turnOrderMode = document.getElementById('sel-turn-order').value || 'random';
    clearSelections();
    aiBusy = false;
    onlineMatchStarted = false;
    stateVersion = 0;

    if (syncClient) {
      if (engine.winner !== null && typeof syncClient.deleteRoom === 'function') {
        await syncClient.deleteRoom();
      }
      syncClient.destroy();
      syncClient = null;
    }
    updateEndRoomButton();

    if (playMode === 'ai') {
      const deckA = document.getElementById('sel-deck-a').value;
      const deckB = document.getElementById('sel-deck-b').value;
      const { firstIdx, wasRandom } = resolveFirstPlayer(turnOrderMode);
      localSeat = 0;
      engine.reset(deckA, deckB, ['你', '電腦 AI'], firstIdx);
      document.getElementById('mode-badge').textContent = `Solo vs AI (${deckA} vs ${deckB})`;
      document.getElementById('lobby-overlay').classList.remove('open');
      renderAll();
      showCoinBanner(
        `${wasRandom ? '🎲 擲幣結果' : '⚔️ 先後手'}：${firstIdx === 0 ? '你（Player A）先攻！' : '電腦 AI（Player B）先攻！'}`
      );
      if (firstIdx === 1) {
        await runAiTurn();
      }
      return;
    }

    if (playMode === 'hotseat') {
      const deckA = document.getElementById('sel-deck-a').value;
      const deckB = document.getElementById('sel-deck-b').value;
      const { firstIdx, wasRandom } = resolveFirstPlayer(turnOrderMode);
      localSeat = firstIdx;
      engine.reset(deckA, deckB, ['玩家 A', '玩家 B'], firstIdx);
      document.getElementById('mode-badge').textContent = `Hotseat (${deckA} vs ${deckB})`;
      document.getElementById('lobby-overlay').classList.remove('open');
      renderAll();
      const firstLabel = firstIdx === 0 ? '玩家 A' : '玩家 B';
      showCoinBanner(`${wasRandom ? '🎲 擲幣結果' : '⚔️ 先後手'}：${firstLabel} 先攻！`);
      document.getElementById('curtain-text').textContent =
        `${wasRandom ? '🎲 擲幣結果：' : ''}${firstLabel} 先攻！請交給【${firstLabel}】— 點擊顯示手牌`;
      document.getElementById('curtain-overlay').classList.add('open');
      return;
    }

    // Online Room Mode: independent deck selection + collision guard + host-resolved coin flip
    const code = (document.getElementById('inp-room-code').value.trim().replace(/\D/g, '') || '2308').padStart(4, '0').slice(0, 4);
    const side = Number(document.getElementById('sel-online-side').value);
    await connectOnlineRoom(code, side, { isReconnect: false });
  });

  // Hand action bar
  document.getElementById('btn-act-summon').addEventListener('click', () => {
    if (selectedHandIdx == null) return;
    const meIdx = getPerspectiveSeat();
    const c = engine.card(engine.players[meIdx].hand[selectedHandIdx]);
    ambushIntent = false;
    if (c.type !== 'unit') {
      const r = engine.playCardFromHand(meIdx, selectedHandIdx);
      setHint(r.ok ? `已發動 ${c.name_zh}` : r.msg);
      if (r.ok) { clearSelections(); publishOnlineState(); }
      renderAll();
    } else {
      setHint(`請點選高亮的己方戰靈格以召喚或進化【${c.name_zh}】`);
      renderAll();
    }
  });

  document.getElementById('btn-act-ambush').addEventListener('click', () => {
    ambushIntent = !ambushIntent;
    setHint(ambushIntent ? '請點選空的己方前排戰靈格以 1 費潛伏召喚' : '已取消潛伏召喚');
    renderAll();
  });

  document.getElementById('btn-act-inspect').addEventListener('click', () => {
    const me = engine.players[getPerspectiveSeat()];
    if (selectedHandIdx != null && me.hand[selectedHandIdx]) openInspect(me.hand[selectedHandIdx]);
  });

  document.getElementById('btn-cancel-select').addEventListener('click', () => {
    clearSelections();
    renderAll();
  });

  document.getElementById('btn-attack-shield').addEventListener('click', () => {
    if (selectedAttackerLane == null) return;
    const meIdx = getPerspectiveSeat();
    const r = engine.declareAttack(meIdx, selectedAttackerLane, null, playMode === 'hotseat');
    if (!r.ok) { setHint(r.msg); return; }
    clearSelections();
    publishOnlineState();
    renderAll();
    if (r.awaitingDefense) showDefenseModal();
  });

  document.getElementById('btn-swap').addEventListener('click', () => {
    if (swapSelecting) {
      clearSelections();
      setHint('已取消換陣');
    } else {
      clearSelections();
      swapSelecting = true;
      setHint('請先點選要交換的第 1 格己方前排戰靈（L / C / R）');
    }
    renderAll();
  });

  // Overdrive modal
  document.getElementById('btn-overdrive').addEventListener('click', () => {
    document.getElementById('overdrive-overlay').classList.add('open');
  });
  document.getElementById('btn-close-od').addEventListener('click', () => {
    document.getElementById('overdrive-overlay').classList.remove('open');
  });
  document.querySelectorAll('[data-od]').forEach((b) => {
    b.addEventListener('click', () => {
      const r = engine.activateOverdrive(getPerspectiveSeat(), Number(b.dataset.od));
      document.getElementById('overdrive-overlay').classList.remove('open');
      setHint(r.ok ? '裂界超頻發動成功！' : r.msg);
      publishOnlineState();
      renderAll();
    });
  });

  // End Turn
  document.getElementById('btn-end-turn').addEventListener('click', async () => {
    if (!isMyTurn() || aiBusy) return;
    clearSelections();
    engine.endTurn();
    await publishOnlineState();
    renderAll();

    if (playMode === 'ai' && engine.winner === null && engine.activePlayer === 1) {
      await runAiTurn();
    } else if (playMode === 'hotseat' && engine.winner === null) {
      document.getElementById('curtain-text').textContent =
        `請交給【${engine.players[engine.activePlayer].name}】— 點擊顯示手牌`;
      document.getElementById('curtain-overlay').classList.add('open');
    }
  });

  // Defense pass
  document.getElementById('btn-defense-pass').addEventListener('click', () => finishDefenseChoice({}));

  // Hotseat curtain dismiss
  document.getElementById('curtain-card').addEventListener('click', () => {
    document.getElementById('curtain-overlay').classList.remove('open');
    renderAll();
  });

  // Inspector & Log & Rematch
  document.getElementById('btn-close-inspect').addEventListener('click', () => {
    document.getElementById('inspect-overlay').classList.remove('open');
  });
  document.getElementById('btn-toggle-log').addEventListener('click', () => {
    document.getElementById('log-drawer').classList.toggle('open');
  });
  document.getElementById('btn-close-log').addEventListener('click', () => {
    document.getElementById('log-drawer').classList.remove('open');
  });
  document.getElementById('btn-rematch').addEventListener('click', async () => {
    voluntaryRoomExit = true;
    if (playMode === 'online' && syncClient && engine.winner !== null && typeof syncClient.deleteRoom === 'function') {
      await syncClient.deleteRoom();
      syncClient.destroy();
      syncClient = null;
    }
    onlineMatchStarted = false;
    clearActiveOnlineRoom();
    updateEndRoomButton();
    document.getElementById('gameover-overlay').classList.remove('open');
    document.getElementById('lobby-overlay').classList.add('open');
    voluntaryRoomExit = false;
  });
}

init().catch((err) => {
  console.error(err);
  setHint(`Init error: ${err.message}`);
});
