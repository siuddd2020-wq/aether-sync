/**
 * UI & Match Controller for Aether Sync (裂界共鳴) v2.3c Battle Arena
 * Supports:
 * - Solo vs AI (step-by-step paced async playback queue + 1x/2x speed)
 * - Online 2-Player Room (Firestore single-doc sync, turn lock, lastAction replay, reconnect, collision guard, deep link)
 * - Local Hotseat (pass-and-play privacy curtain)
 * - Zero-asset procedural Web Audio SFX (web/js/arena-sfx.js)
 */
import { ArenaEngine, ELEMENT_INFO, FORMATION_LABELS } from './arena-engine.js';
import { createRoomSyncClient, checkRoomDocOnce, isFirebaseConfigured } from './firebase-config.js';
import { ArenaSfx } from './arena-sfx.js';

const ACTIVE_ROOM_STORAGE_KEY = 'aether_sync_arena_active_room';

const sfx = new ArenaSfx();

let engine = null;
let playMode = 'ai';       // 'ai' | 'online' | 'hotseat'
let localSeat = 0;         // 0 or 1 (in hotseat, tracks current active player)
let syncClient = null;
let stateVersion = 0;
let onlineMatchStarted = false;
let savedReconnectInfo = null;
let voluntaryRoomExit = false;

// Animation & SFX playback state
let animSpeed = 1;         // 1 or 2
let lastPlayedActionId = 0;
let matchEndSfxPlayed = false;
let replayQueue = Promise.resolve();
let coinBannerTimer = null;
let actionToastTimer = null;
let turnBannerTimer = null;

// Interactive UI selection state
let selectedHandIdx = null;
let selectedBoardLane = null;
let selectedAttackerLane = null;
let swapSelecting = false;
let swapFirstLane = null;
let ambushIntent = false;
let aiBusy = false;

// Misclick guard for End Turn
let endTurnConfirmUntil = 0;
let endTurnConfirmTimer = null;

// Floating Card Preview Tooltip state
let previewAnchorEl = null;
let activePreviewHoldTimer = null;

function cardThumbUrl(card) {
  if (!card) return '';
  return `./thumbs/cards/card_${card.tag_id}.webp`;
}

function spriteThumbUrl(card) {
  if (!card) return '';
  return card.ar_sprite_path
    ? `./thumbs/sprites/sprite_${card.tag_id}.webp`
    : cardThumbUrl(card);
}

function thumbUrlFromImagePath(imgPath) {
  if (!imgPath) return '';
  const m = String(imgPath).match(/card_(\d+)\.png$/i);
  return m ? `./thumbs/cards/card_${m[1]}.webp` : `../${imgPath}`;
}

function scaledMs(ms) {
  return Math.max(80, Math.round(ms / animSpeed));
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, scaledMs(ms)));
}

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

function updateSfxButton() {
  const btn = document.getElementById('btn-sfx');
  if (!btn) return;
  btn.textContent = sfx.isMuted() ? '🔇 靜音' : '🔊 音效';
  btn.classList.toggle('active', !sfx.isMuted());
}

function updateSpeedButton() {
  const btn = document.getElementById('btn-speed');
  if (!btn) return;
  btn.textContent = animSpeed === 2 ? '⚡ 2x' : '⚡ 1x';
  btn.classList.toggle('active', animSpeed === 2);
}

function resetEndTurnGuard() {
  endTurnConfirmUntil = 0;
  clearTimeout(endTurnConfirmTimer);
  endTurnConfirmTimer = null;
  const btn = document.getElementById('btn-end-turn');
  if (btn) {
    btn.textContent = '結束回合 ▶';
    btn.classList.remove('confirm-end');
  }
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

  updateSfxButton();
  updateSpeedButton();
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
  selectedBoardLane = null;
  selectedAttackerLane = null;
  swapSelecting = false;
  swapFirstLane = null;
  ambushIntent = false;
  resetEndTurnGuard();
  hideCardPreview();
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
  coinBannerTimer = setTimeout(() => el.classList.remove('show'), 4000);
}

function showActionToast(text) {
  const el = document.getElementById('action-toast');
  if (!el || !text) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(actionToastTimer);
  actionToastTimer = setTimeout(() => el.classList.remove('show'), scaledMs(1600));
}

function showTurnBanner(isYours) {
  const el = document.getElementById('turn-banner');
  if (!el) return;
  el.textContent = isYours ? '⚔️ 你的回合' : '⏳ 對手回合';
  el.classList.toggle('opp-turn', !isYours);
  el.classList.add('show');
  clearTimeout(turnBannerTimer);
  turnBannerTimer = setTimeout(() => el.classList.remove('show'), scaledMs(620));
}

async function showCutin(cutin, durationMs = 900) {
  const el = document.getElementById('cutin-banner');
  if (!el || !cutin) return;
  const tagMap = {
    trap: '⚡ 陷阱翻開',
    guard: '🛡️ 急防發動',
    trigger: '⚡ 護盾逆轉觸發'
  };
  const imgEl = document.getElementById('cutin-img');
  imgEl.onerror = () => { imgEl.onerror = null; imgEl.src = `../${cutin.imgPath}`; };
  imgEl.src = thumbUrlFromImagePath(cutin.imgPath);
  document.getElementById('cutin-tag').textContent = tagMap[cutin.kind] || '⚡ 效應觸發';
  document.getElementById('cutin-name').textContent = cutin.nameZh || '';
  document.getElementById('cutin-summary').textContent = cutin.summary || '';
  sfx.trapGuard();
  el.classList.add('show');
  await waitMs(durationMs);
  el.classList.remove('show');
  await waitMs(120);
}

function getLaneElement(pIdx, lane) {
  const isMine = pIdx === getPerspectiveSeat();
  const wrap = document.getElementById(isMine ? 'my-lanes' : 'opp-lanes');
  return wrap ? wrap.children[lane] || null : null;
}

function getBackSlotElement(pIdx, backIdx) {
  const isMine = pIdx === getPerspectiveSeat();
  const wrap = document.getElementById(isMine ? 'my-traps' : 'opp-traps');
  return wrap ? wrap.children[backIdx] || null : null;
}

function getShieldZoneElement(pIdx) {
  const isMine = pIdx === getPerspectiveSeat();
  return document.getElementById(isMine ? 'my-shield-zone' : 'opp-shield-zone');
}

function triggerClassAnim(el, cls, ms = 500) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), scaledMs(ms));
}

function spawnSlashOn(el) {
  if (!el) return;
  const slash = document.createElement('div');
  slash.className = 'fx-slash';
  el.appendChild(slash);
  setTimeout(() => slash.remove(), scaledMs(420));
}

function spawnDamagePopOn(el, label) {
  if (!el || !label) return;
  const pop = document.createElement('div');
  pop.className = 'fx-dmg-pop';
  pop.textContent = label;
  el.appendChild(pop);
  setTimeout(() => pop.remove(), scaledMs(920));
}

/**
 * Enqueues and replays visual transitions + Web Audio SFX for a recorded engine action.
 * Deduplicated by `action.id` so local actions, AI steps, and Online `onSnapshot` never double-fire.
 */
function enqueueActionReplay(action) {
  if (!action || !action.id || action.id <= lastPlayedActionId) {
    return replayQueue;
  }
  lastPlayedActionId = action.id;
  replayQueue = replayQueue
    .then(() => runActionReplay(action))
    .catch(() => {});
  return replayQueue;
}

async function runActionReplay(action) {
  if (!engine || !action) return;
  const actorName = engine.players[action.actorIdx]?.name || '玩家';
  const meIdx = getPerspectiveSeat();

  if (action.kind === 'summon' || action.kind === 'evolve') {
    sfx.playCard();
    showActionToast(
      action.kind === 'evolve'
        ? `⬆️ ${actorName} 進化【${action.nameZh}】`
        : `✨ ${actorName} 召喚【${action.nameZh}】`
    );
    const laneEl = getLaneElement(action.actorIdx, action.lane);
    triggerClassAnim(laneEl, 'anim-drop-in', 450);

    if (Array.isArray(action.cutins) && action.cutins.length) {
      await waitMs(220);
      for (const c of action.cutins) {
        await showCutin(c, 900);
      }
      const hitEl = getLaneElement(action.actorIdx, action.lane);
      spawnSlashOn(hitEl);
      triggerClassAnim(hitEl, 'anim-hit', 440);
      spawnDamagePopOn(hitEl, '-3 HP');
    }
  } else if (action.kind === 'ambush') {
    sfx.setCard();
    showActionToast(`👁️ ${actorName} 潛伏召喚了暗影`);
    triggerClassAnim(getLaneElement(action.actorIdx, action.lane), 'anim-drop-in', 450);
  } else if (action.kind === 'set_backrow') {
    sfx.setCard();
    showActionToast(`🎴 ${actorName} 蓋放了後排卡`);
    triggerClassAnim(getBackSlotElement(action.actorIdx, action.backIdx), 'newly-set', 1400);
  } else if (action.kind === 'field') {
    sfx.playCard();
    showActionToast(`🌌 ${actorName} 展開領域【${action.nameZh}】`);
  } else if (action.kind === 'spell') {
    sfx.playCard();
    showActionToast(`✨ ${actorName} 發動法術【${action.nameZh}】`);
    if (action.dmg > 0 && action.targetIdx != null && action.targetLane != null) {
      const tgtEl = getLaneElement(action.targetIdx, action.targetLane);
      spawnSlashOn(tgtEl);
      triggerClassAnim(tgtEl, 'anim-hit', 440);
      spawnDamagePopOn(tgtEl, `-${action.dmg} HP`);
    }
  } else if (action.kind === 'flip') {
    sfx.trapGuard();
    showActionToast(`👁️ ${actorName} 翻開潛伏【${action.nameZh}】`);
    triggerClassAnim(getLaneElement(action.actorIdx, action.lane), 'anim-drop-in', 450);
  } else if (action.kind === 'swap') {
    sfx.setCard();
    showActionToast(`⇄ ${actorName} 戰術換陣`);
  } else if (action.kind === 'overdrive') {
    sfx.trapGuard();
    showActionToast(`⚡ ${actorName} 發動裂界超頻！`);
  } else if (action.kind === 'inject') {
    sfx.playCard();
    showActionToast(`💎 ${actorName} 注入能量 (+1 ATK)`);
  } else if (action.kind === 'attack') {
    const cutins = Array.isArray(action.cutins) ? action.cutins : [];
    const preCutins = cutins.filter((c) => c.kind === 'trap' || c.kind === 'guard');
    const postCutins = cutins.filter((c) => c.kind === 'trigger');

    // 1. Attacker lunge + slash sound
    const atkEl = getLaneElement(action.actorIdx, action.atkLane);
    const lungeCls = action.actorIdx === meIdx ? 'anim-lunge-up' : 'anim-lunge-down';
    triggerClassAnim(atkEl, lungeCls, 440);
    sfx.attackSlash();
    showActionToast(
      action.targetLane == null
        ? `⚔️ ${action.atkNameZh || actorName} 直擊護盾！`
        : `⚔️ ${action.atkNameZh || actorName} 發動攻擊！`
    );

    // 2. Pre-damage Guard / Trap Cut-ins (~900ms each)
    if (preCutins.length) {
      await waitMs(180);
      for (const c of preCutins) {
        await showCutin(c, 900);
      }
    } else {
      await waitMs(160);
    }

    // 3. Target hit slash + shake + floating damage / shield break
    if (action.targetLane != null) {
      const defEl = getLaneElement(action.targetIdx, action.targetLane);
      spawnSlashOn(defEl);
      triggerClassAnim(defEl, 'anim-hit', 440);
      if (action.dmgToDef > 0) spawnDamagePopOn(defEl, `-${action.dmgToDef} HP`);
      if (action.dmgToAtk > 0) {
        const atkAfterEl = getLaneElement(action.actorIdx, action.atkLane);
        triggerClassAnim(atkAfterEl, 'anim-hit', 440);
        spawnDamagePopOn(atkAfterEl, `-${action.dmgToAtk} HP`);
      }
    }

    if (action.shieldBroken) {
      sfx.shieldBreak();
      const shEl = getShieldZoneElement(action.targetIdx);
      triggerClassAnim(shEl, 'anim-shield-break', 580);
      const barEl = document.getElementById(action.targetIdx === meIdx ? 'my-bar' : 'opp-bar');
      spawnDamagePopOn(barEl, action.directWin ? '💥 直接擊破獲勝！' : '💥 護盾擊破！');
    }

    // 4. Shield Trigger Cut-in after shield break
    if (postCutins.length) {
      await waitMs(220);
      for (const c of postCutins) {
        await showCutin(c, 900);
      }
    }
  } else if (action.kind === 'end_turn') {
    sfx.turnChange();
    showTurnBanner(engine.activePlayer === meIdx);
  }

  // Victory / Defeat cue once per match
  if (engine.winner !== null && !matchEndSfxPlayed) {
    matchEndSfxPlayed = true;
    await waitMs(240);
    if (engine.winner === meIdx) sfx.victory();
    else sfx.defeat();
  }
}

/* Hover / Tap-Hold Zoomed Card Preview Tooltip (never overlaps #center-divider toolbar) */
function showCardPreview(cid, anchorEl) {
  const tip = document.getElementById('card-preview-tooltip');
  const c = engine?.card(cid);
  if (!tip || !c || !anchorEl || !document.body.contains(anchorEl)) return;

  previewAnchorEl = anchorEl;
  const elMeta = ELEMENT_INFO[c.element] || ELEMENT_INFO.neutral;
  const imgEl = document.getElementById('prev-img');
  imgEl.onerror = () => { imgEl.onerror = null; imgEl.src = `../${c.image_path}`; };
  imgEl.src = cardThumbUrl(c);
  document.getElementById('prev-name').textContent = c.name_zh;
  document.getElementById('prev-cost').textContent = `${c.cost}費 · ${elMeta.zh}`;
  document.getElementById('prev-stats').textContent = c.type === 'unit'
    ? `Lv.${c.level}｜ATK ${c.atk} / HP ${c.hp}${c.evo_cost != null ? `｜進化 ${c.evo_cost}費` : ''}｜急防 +${c.guard || 0}`
    : `${c.type.toUpperCase()}｜急防 +${c.guard || 0}`;
  document.getElementById('prev-effect').textContent = c.effect_zh || '';

  const trigEl = document.getElementById('prev-trigger');
  if (c.trigger_zh) {
    trigEl.textContent = `⚡ 逆轉：${c.trigger_zh}`;
    trigEl.style.display = 'block';
  } else {
    trigEl.style.display = 'none';
  }

  const rect = anchorEl.getBoundingClientRect();
  const midEl = document.getElementById('center-divider');
  const midRect = midEl ? midEl.getBoundingClientRect() : null;
  const tipW = window.innerWidth <= 640 ? 215 : 236;
  const tipH = Math.min(248, tip.offsetHeight || 236);

  // Horizontal placement beside anchor card, clamped inside viewport
  let left = rect.right + 10;
  if (left + tipW > window.innerWidth - 10) {
    left = rect.left - tipW - 10;
  }
  if (left < 10) {
    left = Math.max(10, Math.min(window.innerWidth - tipW - 10, rect.left + rect.width / 2 - tipW / 2));
  }

  // Vertical placement strictly avoiding #center-divider (戰術換陣 / 超頻 / 結束回合)
  let top = rect.top - 10;
  if (midRect && midRect.height > 0) {
    const midTopSafe = midRect.top - 8;
    const midBottomSafe = midRect.bottom + 8;
    const anchorBelowMid = rect.top >= midRect.top;

    if (anchorBelowMid) {
      // Bottom area (hand / my lanes / my traps): try fitting strictly below toolbar, else strictly above toolbar
      if (midBottomSafe + tipH <= window.innerHeight - 8) {
        top = Math.max(midBottomSafe, Math.min(rect.top - tipH + 40, window.innerHeight - tipH - 8));
      } else {
        top = Math.max(8, midTopSafe - tipH);
      }
    } else {
      // Top area (opponent lanes): stay strictly above toolbar
      top = Math.max(8, Math.min(rect.top, midTopSafe - tipH));
    }
  } else {
    top = Math.max(8, Math.min(top, window.innerHeight - tipH - 8));
  }

  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.classList.add('show');
}

function hideCardPreview() {
  clearTimeout(activePreviewHoldTimer);
  activePreviewHoldTimer = null;
  previewAnchorEl = null;
  const tip = document.getElementById('card-preview-tooltip');
  if (tip) tip.classList.remove('show');
}

function attachPreviewHandlers(el, cid) {
  if (!el || !cid) return;
  el.dataset.previewCard = cid;
  el.addEventListener('mouseenter', () => {
    if (window.matchMedia('(hover: hover)').matches) {
      showCardPreview(cid, el);
    }
  });
  el.addEventListener('mouseleave', hideCardPreview);
  el.addEventListener('pointerdown', hideCardPreview);
  el.addEventListener('dragstart', hideCardPreview);
  el.addEventListener('touchstart', () => {
    clearTimeout(activePreviewHoldTimer);
    activePreviewHoldTimer = setTimeout(() => showCardPreview(cid, el), 420);
  }, { passive: true });
  el.addEventListener('touchend', () => {
    clearTimeout(activePreviewHoldTimer);
    activePreviewHoldTimer = null;
    hideCardPreview();
  }, { passive: true });
  el.addEventListener('touchmove', () => {
    clearTimeout(activePreviewHoldTimer);
    activePreviewHoldTimer = null;
    hideCardPreview();
  }, { passive: true });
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
  // Always dismiss any floating preview tooltip before DOM re-render (prevents stale discarded card tooltips)
  hideCardPreview();
  if (!engine) return;
  const meIdx = getPerspectiveSeat();
  const oppIdx = 1 - meIdx;
  const me = engine.players[meIdx];
  const opp = engine.players[oppIdx];
  const appEl = document.querySelector('.arena-app');

  // Online Room Turn Lock banner & dimming
  const isOnlineOpponentTurn = (playMode === 'online' && onlineMatchStarted && engine.winner === null && !isMyTurn());
  const isLocked = isOnlineOpponentTurn || aiBusy;
  appEl.classList.toggle('opponent-turn-locked', isLocked);

  const lockBanner = document.getElementById('online-turn-lock');
  const hintLabel = document.getElementById('hint-label');
  if (isOnlineOpponentTurn) {
    lockBanner.textContent = `⏳ 等待對手（${engine.players[engine.activePlayer].name}）行動中...`;
    lockBanner.style.display = 'inline-flex';
    hintLabel.style.display = 'none';
  } else {
    lockBanner.style.display = 'none';
    hintLabel.style.display = 'inline';
  }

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

  // Prominent Active Formation Banners above Front Rows
  const renderFormBanner = (elId, p) => {
    const f = engine.getFormations(p);
    const key = f.primaryTriad || (f.taijiDuality ? 'taiji_duality' : null);
    const el = document.getElementById(elId);
    if (key) {
      const info = FORMATION_LABELS[key];
      const paused = (key === 'neutral_triad' && engine.unitCurrentHp(p, 1) < 2) ? '（過熱暫停）' : '';
      el.textContent = `✨ 陣型啟動：${info.zh}${paused} — ${info.desc}`;
      el.style.display = 'inline-flex';
    } else {
      el.style.display = 'none';
    }
  };
  renderFormBanner('my-form', me);
  renderFormBanner('opp-form', opp);

  // Center turn / field / controls
  document.getElementById('turn-label').textContent = `第 ${engine.turn} 回合 · ${engine.players[engine.activePlayer].name}`;
  const fCard = engine.fieldCardId ? engine.card(engine.fieldCardId) : null;
  document.getElementById('field-chip').textContent = fCard ? `🌌 領域：${fCard.name_zh}` : '🌌 領域：無';

  const myTurn = isMyTurn() && !aiBusy && !engine.pendingCombat;
  document.getElementById('btn-end-turn').disabled = !myTurn;
  document.getElementById('btn-swap').disabled = !myTurn || engine.phase !== 'main' || (me.swapUsedTurn === engine.turn && !me.extraSwapAvailable);
  document.getElementById('btn-swap').classList.toggle('active', swapSelecting);

  // Overdrive button glow ONLY when resonance >= 4 and available
  const odBtn = document.getElementById('btn-overdrive');
  const odReady = myTurn && engine.phase === 'main' && me.syncPoints >= 4 && me.overdriveUsedTurn !== engine.turn;
  odBtn.disabled = !odReady;
  odBtn.classList.toggle('overdrive-ready', odReady);
  odBtn.classList.toggle('overdrive-locked', !odReady);
  odBtn.textContent = odReady ? '⚡ 裂界超頻 (4)' : `🔒 超頻 (${me.syncPoints}/4)`;

  document.getElementById('btn-cancel-select').style.display =
    (selectedHandIdx != null || selectedBoardLane != null || selectedAttackerLane != null || swapSelecting) ? 'inline-block' : 'none';

  // Direct Shield Attack Highlight (pulsing red border + explicit button)
  const oppHasGuard = opp.front.some((u) => u && engine.unitHasKeyword(u, '守護'));
  const canDirectShield = myTurn && selectedAttackerLane != null && !oppHasGuard;
  const oppShieldZone = document.getElementById('opp-shield-zone');
  oppShieldZone.classList.toggle('direct-attack-ready', canDirectShield);
  document.getElementById('btn-attack-shield').style.display = canDirectShield ? 'inline-block' : 'none';

  // Render Visual Backrow Mini-Card Slots
  renderTrapSlots('opp-traps', opp, false);
  renderTrapSlots('my-traps', me, true);

  // Render Front Lanes
  renderLanes('opp-lanes', oppIdx, false);
  renderLanes('my-lanes', meIdx, true);

  // Render Hand & Contextual Action Bar
  renderHand(meIdx);
  updateContextActionBar();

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
  el.innerHTML = '';
  p.back.forEach((b, i) => {
    const slot = document.createElement('div');
    if (!b) {
      slot.className = 'trap-slot';
      slot.textContent = `後排 ${i + 1}`;
    } else if (!isMine) {
      // Opponent's set card: glowing stylized card-back icon (strict privacy)
      slot.className = 'trap-slot opp-set';
      slot.title = '對手蓋放的後排戰術卡（面朝下隱藏）';
      slot.innerHTML = `
        <div class="cardback-rune">
          <span style="font-size:0.88rem">🎴</span>
          <span class="cardback-badge">蓋放</span>
        </div>
      `;
    } else {
      // Player's own set card: lightweight WebP thumbnail art + shadow veil + lock badge + preview
      const c = engine.card(b.cardId);
      slot.className = 'trap-slot my-set';
      slot.innerHTML = `
        <img src="${cardThumbUrl(c)}" onerror="this.onerror=null;this.src='../${c.image_path}'" alt="${c.name_en}" />
        <div class="my-set-overlay">
          <span class="my-set-lock">🔒 隱藏中</span>
          <span class="my-set-name">${c.name_zh}</span>
        </div>
      `;
      attachPreviewHandlers(slot, b.cardId);
      slot.addEventListener('click', () => openInspect(b.cardId));
    }
    el.appendChild(slot);
  });
}

function renderLanes(elId, pIdx, isMine) {
  const container = document.getElementById(elId);
  const p = engine.players[pIdx];
  const f = engine.getFormations(p);
  const laneNames = ['左翼 L', '中軍 C', '右翼 R'];
  const myTurnNow = isMyTurn() && !aiBusy && !engine.pendingCombat;

  container.innerHTML = '';
  for (let lane = 0; lane < 3; lane++) {
    const u = p.front[lane];
    const div = document.createElement('div');
    div.className = 'unit-lane';
    if (f.inSyn.has(lane)) div.classList.add('synergy-linked');

    // Highlight selectable targets
    if (isMine && myTurnNow && selectedHandIdx != null) {
      const hc = engine.card(p.hand[selectedHandIdx]);
      if (hc?.type === 'unit') {
        if (!u && !ambushIntent) div.classList.add('selectable');
        if (!u && ambushIntent && hc.level === 1) div.classList.add('selectable');
        if (u && !ambushIntent && engine.canEvolve(p, lane, hc.id).ok) div.classList.add('selectable');
      }
    }
    if (isMine && swapSelecting) div.classList.add('selectable');
    if (isMine && (selectedAttackerLane === lane || selectedBoardLane === lane)) div.classList.add('selectable');
    if (!isMine && myTurnNow && selectedAttackerLane != null && u) {
      const canTarget = engine.unitHasKeyword(u, '守護') || u.rested;
      if (canTarget) div.classList.add('attack-target');
    }

    if (!u) {
      div.innerHTML = `<span class="lane-tag">${laneNames[lane]}</span><span style="font-size:0.7rem;color:var(--muted);opacity:0.55">空戰靈格</span>`;
    } else {
      const elKey = engine.unitElement(u);
      const elMeta = ELEMENT_INFO[elKey] || ELEMENT_INFO.neutral;
      const atk = engine.effectiveAtk(p, lane);
      const hp = engine.unitCurrentHp(p, lane);
      const maxHp = engine.unitMaxHp(p, lane);
      const c = engine.card(u.cardId);

      const showShadow = u.faceDown;
      if (u.rested) div.classList.add('is-rested');
      if (showShadow) div.classList.add('is-ambush');
      if (isMine && myTurnNow && !u.rested && engine.canUnitAttack(pIdx, lane)) {
        div.classList.add('can-act');
      }

      const displayName = showShadow ? (isMine ? `影(${c.name_zh})` : '潛伏暗影') : c.name_zh;
      const kwBadges = (!showShadow && c.keywords?.length) ? c.keywords.map((k) => k[0]).join('') : '';

      // Status pill badges (top-right)
      const pills = [];
      if (u.rested) pills.push(`<span class="status-pill rested-pill" title="已橫置（本回合已行動）">↷ 橫置</span>`);
      if (showShadow) pills.push(`<span class="status-pill ambush-pill" title="潛伏狀態（對對手隱藏）">👁️ 潛伏</span>`);
      if (!showShadow && u.evolved) pills.push(`<span class="status-pill evo-pill" title="共鳴進化戰靈">⬆ 進</span>`);
      if (!showShadow || isMine) {
        pills.push(`<button class="mini-info-btn" data-info="1" title="預覽卡片詳情" type="button">ⓘ</button>`);
      }

      // Only the visual stage rotates 90 deg on rested; bottom HUD stays horizontal & upright
      const visualInner = showShadow
        ? `<div class="shadow-mist">?</div>`
        : `<img class="unit-sprite" src="${spriteThumbUrl(c)}" onerror="this.onerror=null;this.src='../${c.ar_sprite_path || c.image_path}'" alt="${c.name_en}" />`;

      div.style.setProperty('--el-hex', showShadow ? '#9d6bff' : elMeta.hex);
      div.innerHTML = `
        <span class="lane-tag">${laneNames[lane]}${kwBadges ? ' · ' + kwBadges : ''}</span>
        <div class="status-badges">${pills.join('')}</div>
        <div class="element-ring"></div>
        <div class="unit-visual-stage ${u.rested ? 'rested' : ''}">
          ${visualInner}
        </div>
        <div class="unit-hud">
          <span class="unit-name">${displayName}</span>
          <span class="unit-nums">
            <span class="num-atk">⚔${atk}</span>
            <span class="num-hp">♥${hp}/${maxHp}</span>
            ${u.injectedEnergy ? `<span class="num-en">💎${u.injectedEnergy}</span>` : ''}
          </span>
        </div>
      `;

      // Hover / tap-hold card preview (strict privacy: never preview opponent face-down shadow)
      if (!showShadow || isMine) {
        attachPreviewHandlers(div, u.cardId);
      }
    }

    div.addEventListener('click', (e) => {
      const infoBtn = e.target.closest('[data-info]');
      if (infoBtn && u && (!u.faceDown || isMine)) {
        e.stopPropagation();
        openInspect(u.cardId);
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
      <img src="${cardThumbUrl(c)}" onerror="this.onerror=null;this.src='../${c.image_path}'" alt="${c.name_en}" />
      <div class="hand-card-meta">
        <div class="hand-card-top"><span>${c.cost}費 ${elMeta.zh}</span><span>${statLine}</span></div>
        <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${c.name_zh}</div>
      </div>
    `;
    attachPreviewHandlers(cardEl, cid);
    cardEl.addEventListener('click', () => {
      if (selectedHandIdx === idx) {
        openInspect(cid);
        return;
      }
      selectedHandIdx = idx;
      selectedBoardLane = null;
      selectedAttackerLane = null;
      swapSelecting = false;
      swapFirstLane = null;
      ambushIntent = false;
      resetEndTurnGuard();
      renderAll();
    });
    tray.appendChild(cardEl);
  });
}

function updateContextActionBar() {
  const bar = document.getElementById('selected-hand-actions');
  const btnPrimary = document.getElementById('btn-act-summon');
  const btnAmbush = document.getElementById('btn-act-ambush');
  const btnUnit1 = document.getElementById('btn-act-unit-1');
  const btnUnit2 = document.getElementById('btn-act-unit-2');
  const meIdx = getPerspectiveSeat();
  const me = engine.players[meIdx];
  const canActNow = isMyTurn() && !aiBusy && !engine.pendingCombat;

  btnUnit1.style.display = 'none';
  btnUnit2.style.display = 'none';

  // Mode A: Hand card selected
  if (selectedHandIdx != null && me.hand[selectedHandIdx]) {
    const c = engine.card(me.hand[selectedHandIdx]);
    bar.style.display = 'flex';
    const canPlayMain = canActNow && engine.phase === 'main';
    btnPrimary.style.display = 'inline-block';
    btnPrimary.disabled = !canPlayMain;
    btnPrimary.className = 'btn primary';

    if (c.type === 'trap') {
      btnPrimary.textContent = '🎴 蓋放陷阱 (0費)';
    } else if (c.type === 'unit') {
      const canEvoAny = [0, 1, 2].some((l) => me.front[l] && engine.canEvolve(me, l, c.id).ok);
      const hasEmpty = me.front.some((u) => !u);
      if (canEvoAny && !hasEmpty) btnPrimary.textContent = `⬆️ 進化 (${c.evo_cost ?? c.cost}費)`;
      else if (canEvoAny) btnPrimary.textContent = `✨ 召喚 / ⬆️ 進化`;
      else btnPrimary.textContent = `✨ 召喚 (${c.cost}費)`;
    } else {
      btnPrimary.textContent = `✨ 發動 (${c.cost}費)`;
    }

    btnAmbush.style.display = (c.type === 'unit' && c.level === 1 && canPlayMain) ? 'inline-block' : 'none';
    btnAmbush.textContent = '👁️ 潛伏 (1費)';
    btnAmbush.classList.toggle('active', ambushIntent);
    return;
  }

  // Mode B: Own Board unit selected
  if (selectedBoardLane != null && me.front[selectedBoardLane]) {
    const u = me.front[selectedBoardLane];
    bar.style.display = 'flex';
    btnAmbush.style.display = 'none';

    const canAtk = canActNow && engine.canUnitAttack(meIdx, selectedBoardLane);
    btnPrimary.style.display = canAtk ? 'inline-block' : 'none';
    btnPrimary.disabled = !canAtk;
    btnPrimary.className = 'btn danger';
    btnPrimary.textContent = selectedAttackerLane === selectedBoardLane ? '⚔️ 已選擇（請點目標）' : '⚔️ 選擇攻擊目標';

    const canFlip = canActNow && engine.phase === 'main' && u.faceDown && u.summonedTurn < engine.turn;
    if (canFlip) {
      btnUnit1.style.display = 'inline-block';
      btnUnit1.disabled = false;
      btnUnit1.textContent = '👁️ 翻開 (0費)';
      btnUnit1.dataset.action = 'flip';
    }

    const canInject = canActNow && engine.phase === 'main' && me.energyReady > 0 && u.injectedEnergy < 3;
    if (canInject) {
      btnUnit2.style.display = 'inline-block';
      btnUnit2.disabled = false;
      btnUnit2.textContent = '💎 注能 (+1攻)';
      btnUnit2.dataset.action = 'inject';
    }
    return;
  }

  bar.style.display = 'none';
}

function openInspect(cid) {
  const c = engine.card(cid);
  if (!c) return;
  hideCardPreview();
  const elMeta = ELEMENT_INFO[c.element] || ELEMENT_INFO.neutral;
  document.getElementById('inspect-title').textContent = `${c.name_zh} (${c.id})`;
  const inspImg = document.getElementById('inspect-img');
  inspImg.onerror = () => { inspImg.onerror = null; inspImg.src = `../${c.image_path}`; };
  inspImg.src = cardThumbUrl(c);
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

async function handleUnitContextAction(action, lane) {
  const meIdx = getPerspectiveSeat();
  if (action === 'flip') {
    const r = engine.flipAmbushFree(meIdx, lane);
    if (!r.ok) { setHint(r.msg); return; }
    clearSelections();
    renderAll();
    await publishOnlineState();
    await enqueueActionReplay(engine.lastAction);
  } else if (action === 'inject') {
    const r = engine.injectEnergy(meIdx, lane);
    if (!r.ok) { setHint(r.msg); return; }
    renderAll();
    await publishOnlineState();
    await enqueueActionReplay(engine.lastAction);
  } else if (action === 'atk') {
    selectedAttackerLane = lane;
    selectedBoardLane = lane;
    selectedHandIdx = null;
    swapSelecting = false;
    swapFirstLane = null;
    setHint('⚔️ 請點選對手「橫置／守護戰靈」或上方發光的「⚔ 直擊護盾」');
    renderAll();
  }
}

async function handleDirectShieldAttack() {
  if (selectedAttackerLane == null || !isMyTurn() || aiBusy) return;
  const meIdx = getPerspectiveSeat();
  const opp = engine.players[1 - meIdx];
  if (opp.front.some((u) => u && engine.unitHasKeyword(u, '守護'))) {
    setHint('對手場上有「守護」戰靈，必須先攻擊守護戰靈！');
    return;
  }
  const r = engine.declareAttack(meIdx, selectedAttackerLane, null, playMode === 'hotseat');
  if (!r.ok) { setHint(r.msg); return; }
  clearSelections();
  renderAll();
  await publishOnlineState();
  if (r.awaitingDefense) {
    sfx.trapGuard();
    showDefenseModal();
  } else {
    await enqueueActionReplay(engine.lastAction);
  }
}

async function handleLaneClick(pIdx, lane, isMine) {
  const meIdx = getPerspectiveSeat();
  const myTurnNow = isMyTurn() && !aiBusy && !engine.pendingCombat;

  // 1. Tactical swap mode (2-click: choose any 2 front lanes L/C/R)
  if (isMine && myTurnNow && swapSelecting) {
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
    renderAll();
    if (r.ok) {
      await publishOnlineState();
      await enqueueActionReplay(engine.lastAction);
    }
    return;
  }

  // 2. Placing / evolving selected hand card onto own lane
  if (isMine && myTurnNow && selectedHandIdx != null) {
    const r = engine.playCardFromHand(meIdx, selectedHandIdx, lane, ambushIntent);
    if (!r.ok) {
      setHint(r.msg);
      return;
    }
    clearSelections();
    setHint('出牌完成！');
    renderAll();
    await publishOnlineState();
    await enqueueActionReplay(engine.lastAction);
    return;
  }

  // 3. Attacking opponent lane
  if (!isMine && myTurnNow && selectedAttackerLane != null) {
    const allowInteractive = (playMode === 'hotseat');
    const r = engine.declareAttack(meIdx, selectedAttackerLane, lane, allowInteractive);
    if (!r.ok) {
      setHint(r.msg);
      return;
    }
    clearSelections();
    renderAll();
    await publishOnlineState();
    if (r.awaitingDefense) {
      sfx.trapGuard();
      showDefenseModal();
    } else {
      await enqueueActionReplay(engine.lastAction);
    }
    return;
  }

  // 4. Selecting own unit opens contextual action bar (preventing accidental plays)
  const u = engine.players[pIdx].front[lane];
  if (isMine && u && myTurnNow) {
    selectedBoardLane = lane;
    selectedHandIdx = null;
    selectedAttackerLane = engine.canUnitAttack(meIdx, lane) ? lane : null;
    setHint(
      selectedAttackerLane != null
        ? '已選擇戰靈：可直接點選對手目標／直擊護盾，或使用下方操作列'
        : '已選擇戰靈：請使用下方操作列執行翻開、注能或查看詳情'
    );
    renderAll();
    return;
  }

  // 5. Otherwise inspect face-up unit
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

  if (pc.targetLane != null) {
    def.back.forEach((bs, bi) => {
      if (bs) {
        const b = document.createElement('button');
        b.className = 'btn yin';
        b.textContent = `🎴 棄後排蓋卡【${engine.card(bs.cardId).name_zh}】（受傷 -1）`;
        b.onclick = () => finishDefenseChoice({ discardBackIdx: bi });
        box.appendChild(b);
      }
    });
  }

  document.getElementById('defense-overlay').classList.add('open');
}

async function finishDefenseChoice(choice) {
  document.getElementById('defense-overlay').classList.remove('open');
  engine.resolvePendingCombat(choice);
  renderAll();
  await publishOnlineState();
  await enqueueActionReplay(engine.lastAction);
  if (playMode === 'ai' && engine.activePlayer === 1 && engine.winner === null) {
    await waitMs(480);
    await continueAiAttackLoop();
  }
}

/* Step-by-Step Paced AI Turn Execution (~750-900ms pauses scaled by 1x / 2x) */
async function runAiTurn() {
  if (playMode !== 'ai' || engine.winner !== null || engine.activePlayer !== 1) return;
  aiBusy = true;
  clearSelections();
  setHint('🤖 電腦 AI 行動中…');
  renderAll();

  await waitMs(520);

  for (let guard = 0; guard < 20 && playMode === 'ai' && engine.winner === null && engine.activePlayer === 1; guard++) {
    const step = engine.stepAiMainPhase(1);
    if (!step.acted) break;
    renderAll();
    await enqueueActionReplay(step.action);
    await waitMs(780);
  }

  await continueAiAttackLoop();
}

async function continueAiAttackLoop() {
  while (playMode === 'ai' && engine.winner === null && engine.activePlayer === 1) {
    const nextAtk = engine.getNextAiAttack(1);
    if (!nextAtk) break;
    await waitMs(320);
    const res = engine.declareAttack(1, nextAtk.lane, nextAtk.targetLane, true);
    renderAll();
    if (res.awaitingDefense) {
      sfx.trapGuard();
      showDefenseModal();
      return; // Resumes in finishDefenseChoice
    }
    await enqueueActionReplay(engine.lastAction);
    await waitMs(820);
  }

  if (playMode === 'ai' && engine.winner === null && engine.activePlayer === 1) {
    await waitMs(480);
    engine.endTurn();
    renderAll();
    await enqueueActionReplay(engine.lastAction);
  }

  aiBusy = false;
  setHint('輪到你的回合！點選手牌召喚或點擊己方戰靈操作');
  renderAll();
}

function wireEvents() {
  // Global preview tooltip dismissal: click/pointerdown/drag/scroll/resize or pointer moving off previewable cards
  const dismissOnGlobalEvent = () => hideCardPreview();
  window.addEventListener('pointerdown', dismissOnGlobalEvent, { capture: true, passive: true });
  window.addEventListener('click', dismissOnGlobalEvent, { capture: true, passive: true });
  window.addEventListener('dragstart', dismissOnGlobalEvent, { capture: true, passive: true });
  window.addEventListener('wheel', dismissOnGlobalEvent, { passive: true });
  window.addEventListener('scroll', dismissOnGlobalEvent, { capture: true, passive: true });
  window.addEventListener('resize', dismissOnGlobalEvent, { passive: true });
  window.addEventListener('blur', dismissOnGlobalEvent);
  document.addEventListener('pointermove', (e) => {
    if (!previewAnchorEl) return;
    const hit = e.target instanceof Element ? e.target.closest('[data-preview-card]') : null;
    if (!hit || hit !== previewAnchorEl || !document.body.contains(previewAnchorEl)) {
      hideCardPreview();
    }
  }, { passive: true });

  // Animation speed toggle (1x / 2x)
  document.getElementById('btn-speed').addEventListener('click', () => {
    animSpeed = animSpeed === 1 ? 2 : 1;
    updateSpeedButton();
    sfx.confirmClick();
  });

  // Web Audio SFX mute toggle
  document.getElementById('btn-sfx').addEventListener('click', () => {
    sfx.toggleMute();
    updateSfxButton();
  });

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
    lastPlayedActionId = 0;
    matchEndSfxPlayed = false;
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

      // 1. Both players ready in lobby -> Host resolves coin flip ONCE and starts match
      if (docData.status === 'lobby' && docData.lobby) {
        const lb = docData.lobby;
        if (localSeat === 0 && lb.hostReady && lb.guestReady && lb.deckB && !onlineMatchStarted && !hostStartingLock) {
          hostStartingLock = true;
          const modeSetting = lb.turnOrderMode || turnOrderMode || 'random';
          const { firstIdx, wasRandom } = resolveFirstPlayer(modeSetting);
          engine.reset(lb.deckA || myDeck, lb.deckB, ['玩家 A', '玩家 B'], firstIdx);
          onlineMatchStarted = true;
          lastPlayedActionId = engine.actionSeq || 0;
          matchEndSfxPlayed = false;
          saveActiveOnlineRoom(code, localSeat);
          waitBox.style.display = 'none';
          document.getElementById('reconnect-box').style.display = 'none';
          startBtn.disabled = false;
          document.getElementById('lobby-overlay').classList.remove('open');
          document.getElementById('mode-badge').textContent = `Online #${code} (A · ${syncClient.mode})`;
          await publishOnlineState({ turnOrderMode: modeSetting });
          renderAll();
          sfx.turnChange();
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
          lastPlayedActionId = engine.actionSeq || 0;
          matchEndSfxPlayed = engine.winner !== null;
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
          sfx.turnChange();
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
          if (engine.lastAction) {
            await enqueueActionReplay(engine.lastAction);
          }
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
      startBtn.disabled = true;
      waitBox.style.display = 'flex';
      waitStatus.textContent = `⏳ 房間 #${code} 已建立（你的牌組已鎖定 🔒）— 等待 Player B 加入…`;
      saveActiveOnlineRoom(code, 0);
      await syncClient.createLobby(myDeck, turnOrderMode);
    } else {
      if (existingBefore.status === 'playing' && existingBefore.arenaState) {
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
    lastPlayedActionId = 0;
    matchEndSfxPlayed = false;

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
      sfx.turnChange();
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
      sfx.turnChange();
      const firstLabel = firstIdx === 0 ? '玩家 A' : '玩家 B';
      showCoinBanner(`${wasRandom ? '🎲 擲幣結果' : '⚔️ 先後手'}：${firstLabel} 先攻！`);
      document.getElementById('curtain-text').textContent =
        `${wasRandom ? '🎲 擲幣結果：' : ''}${firstLabel} 先攻！請交給【${firstLabel}】— 點擊顯示手牌`;
      document.getElementById('curtain-overlay').classList.add('open');
      return;
    }

    const code = (document.getElementById('inp-room-code').value.trim().replace(/\D/g, '') || '2308').padStart(4, '0').slice(0, 4);
    const side = Number(document.getElementById('sel-online-side').value);
    await connectOnlineRoom(code, side, { isReconnect: false });
  });

  // Contextual Action Bar buttons (Hand & Board)
  document.getElementById('btn-act-summon').addEventListener('click', async () => {
    const meIdx = getPerspectiveSeat();
    if (selectedBoardLane != null) {
      await handleUnitContextAction('atk', selectedBoardLane);
      return;
    }
    if (selectedHandIdx == null) return;
    const c = engine.card(engine.players[meIdx].hand[selectedHandIdx]);
    ambushIntent = false;
    if (c.type !== 'unit') {
      const r = engine.playCardFromHand(meIdx, selectedHandIdx);
      setHint(r.ok ? `已執行 ${c.name_zh}` : r.msg);
      if (r.ok) {
        clearSelections();
        renderAll();
        await publishOnlineState();
        await enqueueActionReplay(engine.lastAction);
      } else {
        renderAll();
      }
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

  document.getElementById('btn-act-unit-1').addEventListener('click', async (e) => {
    if (selectedBoardLane != null && e.currentTarget.dataset.action) {
      await handleUnitContextAction(e.currentTarget.dataset.action, selectedBoardLane);
    }
  });

  document.getElementById('btn-act-unit-2').addEventListener('click', async (e) => {
    if (selectedBoardLane != null && e.currentTarget.dataset.action) {
      await handleUnitContextAction(e.currentTarget.dataset.action, selectedBoardLane);
    }
  });

  document.getElementById('btn-act-inspect').addEventListener('click', () => {
    const me = engine.players[getPerspectiveSeat()];
    if (selectedHandIdx != null && me.hand[selectedHandIdx]) {
      openInspect(me.hand[selectedHandIdx]);
    } else if (selectedBoardLane != null && me.front[selectedBoardLane]) {
      openInspect(me.front[selectedBoardLane].cardId);
    }
  });

  document.getElementById('btn-act-cancel').addEventListener('click', () => {
    clearSelections();
    renderAll();
  });

  document.getElementById('btn-cancel-select').addEventListener('click', () => {
    clearSelections();
    renderAll();
  });

  // Direct Shield Attack (both explicit button and clickable pulsing shield chip)
  document.getElementById('btn-attack-shield').addEventListener('click', handleDirectShieldAttack);
  document.getElementById('opp-shield-zone').addEventListener('click', () => {
    if (document.getElementById('opp-shield-zone').classList.contains('direct-attack-ready')) {
      handleDirectShieldAttack();
    }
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
    b.addEventListener('click', async () => {
      const r = engine.activateOverdrive(getPerspectiveSeat(), Number(b.dataset.od));
      document.getElementById('overdrive-overlay').classList.remove('open');
      setHint(r.ok ? '裂界超頻發動成功！' : r.msg);
      renderAll();
      if (r.ok) {
        await publishOnlineState();
        await enqueueActionReplay(engine.lastAction);
      }
    });
  });

  // End Turn with 2.5s Misclick Guard when upright attackers remain
  document.getElementById('btn-end-turn').addEventListener('click', async () => {
    if (!isMyTurn() || aiBusy || engine.pendingCombat) return;
    const meIdx = getPerspectiveSeat();
    const hasUnusedAttacker = [0, 1, 2].some((l) => engine.canUnitAttack(meIdx, l));

    if (hasUnusedAttacker && Date.now() > endTurnConfirmUntil) {
      endTurnConfirmUntil = Date.now() + 2500;
      const btn = document.getElementById('btn-end-turn');
      btn.textContent = '確認結束？';
      btn.classList.add('confirm-end');
      setHint('⚠️ 場上仍有可攻擊的直立戰靈！2.5 秒內再點一次「確認結束？」確認結束回合');
      clearTimeout(endTurnConfirmTimer);
      endTurnConfirmTimer = setTimeout(resetEndTurnGuard, 2500);
      return;
    }

    clearSelections();
    engine.endTurn();
    renderAll();
    await publishOnlineState();
    await enqueueActionReplay(engine.lastAction);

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
