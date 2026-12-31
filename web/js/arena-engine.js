/**
 * Aether Sync (裂界共鳴) v2.3b Complete Client-Side Rules Engine & Heuristic AI
 * Faithfully ported from tools/balance_sim.py (locked v2.3b):
 * - All 6 Front-Row Formations (五行三才陣, 純陰陣, 純陽陣, 太極兩儀陣, 太極三才陣 + safe HP clamp, 無三才 + HP>=2 overheat & 1-HP floor backlash)
 * - 0-Energy Ambush flip in Main Phase + same-turn evolution
 * - 4 Built-in 40-Card Decks (A, B, C-balanced, D)
 * - Energy injection cap (3/unit), 5 Shields + ⚡逆轉 Triggers, 裂界超頻 (4 Sync), 急防, Back-Row Traps, all 35 card effects
 */

export const GENERATES = {
  wood: 'fire',
  fire: 'earth',
  earth: 'metal',
  metal: 'water',
  water: 'wood'
};

export const COUNTERS = {
  wood: 'earth',
  fire: 'metal',
  earth: 'water',
  metal: 'wood',
  water: 'fire',
  yang: 'yin',
  yin: 'yang'
};

export const ELEMENT_INFO = {
  wood:    { zh: '木', hex: '#2E9E5B' },
  fire:    { zh: '火', hex: '#E0432D' },
  earth:   { zh: '土', hex: '#C98A2C' },
  metal:   { zh: '金', hex: '#8D99AE' },
  water:   { zh: '水', hex: '#2484C6' },
  yang:    { zh: '陽', hex: '#F2C94C' },
  yin:     { zh: '陰', hex: '#6B3FA0' },
  neutral: { zh: '無', hex: '#A8B2BD' }
};

export const FORMATION_LABELS = {
  wuxing_triad:  { zh: '五行三才陣', desc: '首動 +1 共鳴 · 氣脈相生限回 1 隻' },
  pure_yin:      { zh: '純陰陣',     desc: '首動 +1 共鳴 · 首攻陰/翻影 ATK+1' },
  pure_yang:     { zh: '純陽陣',     desc: '首動 +1 共鳴 · 首攻陽 ATK+2' },
  taiji_triad:   { zh: '太極三才陣', desc: '首動 +1 共鳴 · 中軍無 ATK+1 / HP+2' },
  neutral_triad: { zh: '無三才',     desc: '中軍 HP≥2 首動 +1 共鳴 · 回合末中軍 -1HP(保底1)' },
  taiji_duality: { zh: '太極兩儀陣', desc: '陰↔陽調和 · 首攻陰/陽 ATK+1' }
};

export const DECK_META = {
  A: { name: 'Deck A｜入門・五行強攻', sub: '木 / 火 / 土 / 陽（氣脈連生與貫穿壓制）' },
  B: { name: 'Deck B｜入門・陰影控場', sub: '陰 / 金 / 水（潛伏翻開、陷阱與冰凍控場）' },
  C: { name: 'Deck C｜進階・四象連生', sub: '木 / 火 / 土 / 金（雙五行三才鏈平衡構築）' },
  D: { name: 'Deck D｜進階・太極無相', sub: '陰 / 陽 / 無 / 水（太極三才與兩儀混軸）' }
};

// Balanced 40-card Deck C recipe (Wood 10 + Fire 12 + Earth 10 + Metal 6 + Neutral 2 = 40)
export const DECK_C_RECIPE = {
  'AS-A01': 3, 'AS-A02': 3, 'AS-A06': 2, 'AS-A15': 2,
  'AS-A03': 3, 'AS-A07': 3, 'AS-A10': 2, 'AS-A14': 2, 'AS-A17': 2,
  'AS-A04': 3, 'AS-A08': 3, 'AS-A11': 2, 'AS-A16': 2,
  'AS-B04': 2, 'AS-B09': 2, 'AS-B12': 1, 'AS-B16': 1,
  'AS-A13': 2
};

// 40-card Deck D recipe (Neutral 6 + Yin 16 + Yang 5 + Water 13 = 40)
export const DECK_D_RECIPE = {
  'AS-B03': 3, 'AS-A05': 3,
  'AS-B01': 3, 'AS-B02': 3, 'AS-B06': 2, 'AS-B07': 2, 'AS-B10': 2, 'AS-B13': 2, 'AS-B17': 2,
  'AS-A09': 3, 'AS-A12': 2,
  'AS-B05': 3, 'AS-B08': 3, 'AS-B11': 2, 'AS-B14': 3, 'AS-B15': 2
};

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

let _uidSeq = 1;
function nextUid() {
  return `u${_uidSeq++}`;
}

export class ArenaEngine {
  constructor(cardsData) {
    this.cardsData = cardsData;
    this.cardsById = new Map();
    for (const c of cardsData.cards) {
      this.cardsById.set(c.id, c);
    }
    this.deckTemplates = this._buildTemplates();
    this.reset('A', 'B');
  }

  _buildTemplates() {
    const t = { A: [], B: [], C: [], D: [] };
    for (const c of this.cardsData.cards) {
      if (c.deck === 'A') for (let i = 0; i < c.qty; i++) t.A.push(c.id);
      if (c.deck === 'B') for (let i = 0; i < c.qty; i++) t.B.push(c.id);
    }
    for (const [cid, qty] of Object.entries(DECK_C_RECIPE)) {
      for (let i = 0; i < qty; i++) t.C.push(cid);
    }
    for (const [cid, qty] of Object.entries(DECK_D_RECIPE)) {
      for (let i = 0; i < qty; i++) t.D.push(cid);
    }
    return t;
  }

  card(id) {
    return this.cardsById.get(id) || null;
  }

  _makePlayer(idx, name, deckId) {
    let deck = shuffle(this.deckTemplates[deckId] || this.deckTemplates.A);
    let hand = deck.splice(-5, 5);
    // Smart Mulligan once if opening hand has no Lv.1 unit
    const hasLv1 = hand.some((cid) => {
      const c = this.card(cid);
      return c && c.type === 'unit' && c.level === 1;
    });
    if (!hasLv1) {
      deck = shuffle(deck.concat(hand));
      hand = deck.splice(-5, 5);
    }
    const shields = deck.splice(-5, 5);

    return {
      idx,
      name,
      deckId,
      deck,
      hand,
      shields,
      discard: [],
      front: [null, null, null], // { uid, cardId, faceDown, rested, summonedTurn, flippedTurn, damage, injectedEnergy, tempAtkBonus, evolved, underCards }
      back: [null, null],        // { uid, cardId, setTurn }
      energyTotal: 0,
      energyReady: 0,
      energyDeckLeft: 10,
      syncPoints: 0,
      overdriveAtkBuff: 0,
      overdriveUsedTurn: -1,
      swapUsedTurn: -1,
      extraSwapAvailable: false,
      crossEvoSyncTurn: -1,
      triSyncTurn: -1,
      formAtkUsedTurn: -1,
      netherSyncTurn: -1,
      taijiAuraUid: null
    };
  }

  reset(deck0 = 'A', deck1 = 'B', names = ['玩家 A', '玩家 B'], firstPlayerIdx = 0) {
    this.players = [
      this._makePlayer(0, names[0], deck0),
      this._makePlayer(1, names[1], deck1)
    ];
    this.fieldCardId = null;
    this.turn = 1;
    this.firstPlayerIdx = firstPlayerIdx === 1 ? 1 : 0;
    this.activePlayer = this.firstPlayerIdx;
    this.phase = 'main';   // 'main' | 'battle' | 'gameover'
    this.winner = null;
    this.endReason = '';
    this.pendingCombat = null; // When awaiting defender Guard / Intercept response
    this.log = [];
    this.lastEvent = null; // Used by UI for attack/hit animations
    this.actionSeq = 0;
    this.lastAction = null; // Compact action descriptor stored inside arenaState for Online replay & SFX
    this._actionCutins = [];

    const firstP = this.players[this.firstPlayerIdx];
    const secondP = this.players[1 - this.firstPlayerIdx];
    this._addLog(`對戰開始！${firstP.name} (${DECK_META[firstP.deckId].name}) 先攻 vs ${secondP.name} (${DECK_META[secondP.deckId].name}) 後攻`);
    this._startTurnPhase(this.firstPlayerIdx);
  }

  exportState() {
    return JSON.parse(JSON.stringify({
      players: this.players,
      fieldCardId: this.fieldCardId,
      turn: this.turn,
      firstPlayerIdx: this.firstPlayerIdx,
      activePlayer: this.activePlayer,
      phase: this.phase,
      winner: this.winner,
      endReason: this.endReason,
      pendingCombat: this.pendingCombat,
      log: this.log.slice(-60),
      lastEvent: this.lastEvent,
      actionSeq: this.actionSeq,
      lastAction: this.lastAction
    }));
  }

  importState(snapshot) {
    if (!snapshot || !snapshot.players) return;
    this.players = JSON.parse(JSON.stringify(snapshot.players));
    this.fieldCardId = snapshot.fieldCardId ?? null;
    this.turn = snapshot.turn ?? 1;
    this.firstPlayerIdx = snapshot.firstPlayerIdx ?? 0;
    this.activePlayer = snapshot.activePlayer ?? this.firstPlayerIdx;
    this.phase = snapshot.phase ?? 'main';
    this.winner = snapshot.winner ?? null;
    this.endReason = snapshot.endReason ?? '';
    this.pendingCombat = snapshot.pendingCombat ?? null;
    this.log = Array.isArray(snapshot.log) ? snapshot.log.slice() : [];
    this.lastEvent = snapshot.lastEvent ?? null;
    this.actionSeq = snapshot.actionSeq ?? 0;
    this.lastAction = snapshot.lastAction ?? null;
    this._actionCutins = [];
  }

  _addLog(msg) {
    this.log.push({ turn: this.turn, msg });
    if (this.log.length > 100) this.log.shift();
  }

  _setEvent(type, data = {}) {
    this.lastEvent = { type, ts: Date.now(), ...data };
  }

  _pushCutin(kind, cardId, summary) {
    const c = this.card(cardId);
    if (!c) return;
    this._actionCutins.push({
      kind,
      cardId,
      nameZh: c.name_zh,
      imgPath: c.image_path,
      summary
    });
  }

  _recordAction(kind, data = {}) {
    this.actionSeq = (this.actionSeq || 0) + 1;
    const cutins = this._actionCutins.length ? this._actionCutins.slice() : [];
    this._actionCutins = [];
    this.lastAction = {
      id: this.actionSeq,
      kind,
      ts: Date.now(),
      ...data,
      ...(cutins.length ? { cutins } : {})
    };
    return this.lastAction;
  }

  unitElement(u) {
    if (!u) return 'neutral';
    return u.faceDown ? 'neutral' : this.card(u.cardId).element;
  }

  unitBaseMaxHp(u) {
    if (!u) return 0;
    return u.faceDown ? 2 : Number(this.card(u.cardId).hp || 0);
  }

  unitHasKeyword(u, kw) {
    if (!u || u.faceDown) return false;
    return (this.card(u.cardId).keywords || []).includes(kw);
  }

  getFormations(p) {
    const inSyn = new Set();
    const receivers = new Set();
    const links = [];
    let taijiDuality = false;

    for (const [a, b] of [[0, 1], [1, 2]]) {
      const ua = p.front[a];
      const ub = p.front[b];
      if (!ua || !ub || ua.faceDown || ub.faceDown) continue;
      const ea = this.unitElement(ua);
      const eb = this.unitElement(ub);
      if (GENERATES[ea] === eb) {
        inSyn.add(a); inSyn.add(b); receivers.add(b);
        links.push({ from: a, to: b, element: ea, hex: ELEMENT_INFO[ea].hex });
      } else if (GENERATES[eb] === ea) {
        inSyn.add(a); inSyn.add(b); receivers.add(a);
        links.push({ from: b, to: a, element: eb, hex: ELEMENT_INFO[eb].hex });
      }
      if ((ea === 'yin' && eb === 'yang') || (ea === 'yang' && eb === 'yin')) {
        taijiDuality = true;
        links.push({ from: a, to: b, element: 'yang', hex: '#d8b4fe', taiji: true });
      }
    }

    let wuxingTriad = false;
    let pureYin = false;
    let pureYang = false;
    let taijiTriad = false;
    let neutralTriad = false;

    if (p.front.every((u) => u && !u.faceDown)) {
      const e0 = this.unitElement(p.front[0]);
      const e1 = this.unitElement(p.front[1]);
      const e2 = this.unitElement(p.front[2]);
      if ((GENERATES[e0] === e1 && GENERATES[e1] === e2) || (GENERATES[e2] === e1 && GENERATES[e1] === e0)) {
        wuxingTriad = true;
      } else if (e0 === 'yin' && e1 === 'yin' && e2 === 'yin') {
        pureYin = true;
      } else if (e0 === 'yang' && e1 === 'yang' && e2 === 'yang') {
        pureYang = true;
      } else if (e1 === 'neutral' && e0 !== 'neutral' && e2 !== 'neutral') {
        if ((e0 === 'yin' && e2 === 'yang') || (e0 === 'yang' && e2 === 'yin')) {
          taijiTriad = true;
        } else {
          // v2.3c: ANY non-Neutral L & R (including same-element pairs like 水-無-水, 火-無-火)
          neutralTriad = true;
        }
      }
    }

    const primaryTriad = wuxingTriad ? 'wuxing_triad'
      : pureYin ? 'pure_yin'
      : pureYang ? 'pure_yang'
      : taijiTriad ? 'taiji_triad'
      : neutralTriad ? 'neutral_triad'
      : null;

    return {
      inSyn,
      receivers,
      links,
      taijiDuality,
      wuxingTriad,
      pureYin,
      pureYang,
      taijiTriad,
      neutralTriad,
      primaryTriad
    };
  }

  /**
   * Safe mid-turn Taiji Triad (+1 ATK / +2 HP on Front C) aura clamp:
   * when Taiji Triad breaks mid-turn, clamp surviving center HP to base max HP
   * (minimum 1 HP if alive) so losing the aura never causes negative HP or instant death.
   */
  syncTaijiAura(p) {
    const isTaiji = this.getFormations(p).taijiTriad;
    if (isTaiji && p.front[1]) {
      p.taijiAuraUid = p.front[1].uid;
      return;
    }
    if (p.taijiAuraUid) {
      const prevU = p.front.find((u) => u && u.uid === p.taijiAuraUid);
      if (prevU) {
        const baseMax = this.unitBaseMaxHp(prevU);
        const curBefore = baseMax + 2 - prevU.damage;
        if (curBefore > 0) {
          const clampedHp = Math.min(curBefore, baseMax);
          prevU.damage = Math.max(0, baseMax - clampedHp);
        }
      }
      p.taijiAuraUid = null;
    }
  }

  unitMaxHp(p, lane) {
    const u = p.front[lane];
    if (!u) return 0;
    const bonus = (lane === 1 && !u.faceDown && this.getFormations(p).taijiTriad) ? 2 : 0;
    return this.unitBaseMaxHp(u) + bonus;
  }

  unitCurrentHp(p, lane) {
    const u = p.front[lane];
    if (!u) return 0;
    return Math.max(0, this.unitMaxHp(p, lane) - u.damage);
  }

  effectiveAtk(p, lane) {
    const u = p.front[lane];
    if (!u) return 0;
    const base = u.faceDown ? 1 : Number(this.card(u.cardId).atk || 0);
    let atk = base + u.injectedEnergy + u.tempAtkBonus + p.overdriveAtkBuff;
    const f = this.getFormations(p);
    if (!u.faceDown) {
      if (lane === 1 && f.taijiTriad) atk += 1;
      if (u.cardId === 'AS-A03' && f.inSyn.has(lane)) atk += 1;
      if (this.fieldCardId === 'AS-A17' && f.inSyn.has(lane) && ['wood', 'fire', 'earth'].includes(this.unitElement(u))) {
        atk += 1;
      }
    }
    return Math.max(0, atk);
  }

  addSync(p, amt) {
    p.syncPoints = Math.min(6, p.syncPoints + amt);
  }

  drawCard(pIdx) {
    const p = this.players[pIdx];
    if (p.deck.length === 0) {
      this.winner = 1 - pIdx;
      this.phase = 'gameover';
      this.endReason = `${p.name} 牌庫耗盡！`;
      this._addLog(`🏆 ${this.players[this.winner].name} 獲勝（對手抽牌時牌庫已空）！`);
      return null;
    }
    const cid = p.deck.pop();
    p.hand.push(cid);
    return cid;
  }

  destroyUnit(pIdx, lane) {
    const p = this.players[pIdx];
    const u = p.front[lane];
    if (!u) return;
    p.discard.push(u.cardId);
    if (u.underCards?.length) p.discard.push(...u.underCards);
    u.injectedEnergy = 0;
    p.front[lane] = null;
    if (p.taijiAuraUid === u.uid) p.taijiAuraUid = null;
    this.syncTaijiAura(p);
  }

  dealEffectDamage(targetIdx, lane, dmg) {
    const p = this.players[targetIdx];
    const u = p.front[lane];
    if (!u || dmg <= 0) return;
    u.damage += dmg;
    this._setEvent('hit', { targetIdx, lane, dmg });
    if (this.unitCurrentHp(p, lane) <= 0) {
      this._addLog(`💥 ${p.name} 的 ${u.faceDown ? '潛伏暗影' : this.card(u.cardId).name_zh} 陣亡！`);
      this.destroyUnit(targetIdx, lane);
    }
  }

  _startTurnPhase(pIdx) {
    const p = this.players[pIdx];
    this.activePlayer = pIdx;
    this.phase = 'main';
    this.pendingCombat = null;

    // Recharge & Flow
    for (const u of p.front) {
      if (u) {
        u.rested = false;
        u.injectedEnergy = 0;
        u.tempAtkBonus = 0;
      }
    }
    p.overdriveAtkBuff = 0;
    p.extraSwapAvailable = false;

    // v2.3b Qi-Flow healing cap: at most 1 eligible damaged receiver heals +1 HP
    const f = this.getFormations(p);
    const damaged = Array.from(f.receivers).filter((l) => p.front[l] && p.front[l].damage > 0);
    if (damaged.length > 0) {
      damaged.sort((a, b) => ((this.card(p.front[b].cardId).level || 0) - (this.card(p.front[a].cardId).level || 0)) || (p.front[b].damage - p.front[a].damage));
      const hl = damaged[0];
      p.front[hl].damage -= 1;
      this._addLog(`🌿 氣脈相生：${p.name} 的 ${this.card(p.front[hl].cardId).name_zh} 回復 1 HP`);
    }

    // AS-A11 玄岳神將 共鳴 3 充能加成
    for (const u of p.front) {
      if (u && !u.faceDown && u.cardId === 'AS-A11' && p.syncPoints >= 3) {
        if (u.damage > 0) u.damage -= 1;
        for (const ally of p.front) {
          if (ally && !ally.faceDown && ['wood', 'fire'].includes(this.unitElement(ally))) {
            ally.tempAtkBonus += 1;
          }
        }
        this._addLog(`⛰️ 玄岳神將【共鳴 3】：回 1 HP 並令木/火戰靈 ATK +1`);
      }
    }

    // Draw & Energy (Turn 1 First Player skips draw and gains 1 energy)
    let gain = 2;
    if (this.turn === 1 && pIdx === this.firstPlayerIdx) {
      gain = Math.min(1, p.energyDeckLeft);
    } else {
      this.drawCard(pIdx);
      if (this.winner !== null) return;
      gain = Math.min(2, p.energyDeckLeft);
    }
    p.energyDeckLeft -= gain;
    p.energyTotal = Math.min(10, p.energyTotal + gain);
    p.energyReady = p.energyTotal;
    this._addLog(`--- 第 ${this.turn} 回合：${p.name}（能量 ${p.energyReady}/${p.energyTotal}） ---`);
  }

  canEvolve(p, lane, evoCardId) {
    const base = p.front[lane];
    const evo = this.card(evoCardId);
    if (!base || !evo || base.faceDown) return { ok: false, isCross: false, cost: 99 };
    if (base.summonedTurn === this.turn && base.flippedTurn !== this.turn) return { ok: false, isCross: false, cost: 99 };
    if (evo.type !== 'unit' || evo.level == null) return { ok: false, isCross: false, cost: 99 };
    const baseCard = this.card(base.cardId);
    if (evo.level !== baseCard.level + 1) return { ok: false, isCross: false, cost: 99 };

    const bEl = this.unitElement(base);
    const eEl = evo.element;
    const cost = evo.evo_cost != null ? evo.evo_cost : evo.cost;
    if (bEl === eEl) return { ok: true, isCross: false, cost };
    if (GENERATES[bEl] === eEl) return { ok: true, isCross: true, cost };
    if (baseCard.level === 1 && bEl === 'neutral' && (eEl === 'yin' || eEl === 'yang')) {
      return { ok: true, isCross: false, cost };
    }
    return { ok: false, isCross: false, cost: 99 };
  }

  triggerFlipEffect(pIdx, lane, negated = false) {
    const p = this.players[pIdx];
    const opp = this.players[1 - pIdx];
    const u = p.front[lane];
    if (!u || !u.faceDown) return;

    u.faceDown = false;
    u.flippedTurn = this.turn;
    this.syncTaijiAura(p);
    const c = this.card(u.cardId);
    this._addLog(`👁 ${p.name} 翻開潛伏暗影 → 【${c.name_zh}】${negated ? '（效應無效）' : ''}`);

    if (this.fieldCardId === 'AS-B17' && p.netherSyncTurn !== this.turn) {
      p.netherSyncTurn = this.turn;
      this.addSync(p, 1);
      this._addLog(`🌫️ 幽冥霧境：${p.name} 獲得 +1 共鳴分`);
    }

    for (const other of p.front) {
      if (other && !other.faceDown && other.cardId === 'AS-B10') {
        other.tempAtkBonus += 2;
      }
    }

    if (negated) return;

    if (c.id === 'AS-A05') {
      this.addSync(p, 1);
    } else if (c.id === 'AS-B01') {
      const upright = opp.front.map((ou, i) => (ou && !ou.rested ? i : -1)).filter((i) => i >= 0);
      if (upright.length && opp.hand.length <= 2) {
        opp.front[upright[0]].rested = true;
        this._addLog(`🐺 幽影忍犬：橫置對手戰靈`);
      } else if (opp.hand.length) {
        opp.discard.push(opp.hand.pop());
        this._addLog(`🐺 幽影忍犬：對手棄 1 張手牌`);
      }
    } else if (c.id === 'AS-B02') {
      u.tempAtkBonus += 2;
    } else if (c.id === 'AS-B03') {
      if (p.back.some((b) => b !== null)) {
        this.drawCard(pIdx);
      }
    }
  }

  _triggerOnPlayOrEvo(pIdx, lane, isEvo) {
    const p = this.players[pIdx];
    const opp = this.players[1 - pIdx];
    const u = p.front[lane];
    if (!u || u.faceDown) return;
    const cid = u.cardId;

    if (cid === 'AS-A01') {
      const top = [];
      for (let i = 0; i < 3 && p.deck.length; i++) top.push(p.deck.pop());
      const pickIdx = top.findIndex((id) => {
        const tc = this.card(id);
        return tc.type === 'unit' && ['wood', 'fire', 'earth'].includes(tc.element);
      });
      if (pickIdx >= 0) {
        const picked = top.splice(pickIdx, 1)[0];
        p.hand.push(picked);
        this._addLog(`🦊 青芽靈狐檢索：入手【${this.card(picked).name_zh}】`);
      }
      for (const rem of top) p.deck.unshift(rem);
    } else if (cid === 'AS-A09') {
      const sh = opp.front.findIndex((ou) => ou && ou.faceDown);
      if (sh >= 0) this.triggerFlipEffect(1 - pIdx, sh, true);
    } else if (cid === 'AS-B05') {
      this.drawCard(pIdx);
      if (p.hand.length && this.winner === null) {
        p.deck.unshift(p.hand.pop());
      }
    } else if (cid === 'AS-B08') {
      const cands = opp.front.map((ou, i) => (ou && !ou.rested ? i : -1)).filter((i) => i >= 0);
      if (cands.length) {
        cands.sort((a, b) => this.effectiveAtk(opp, b) - this.effectiveAtk(opp, a));
        opp.front[cands[0]].rested = true;
        this._addLog(`❄️ 玄冰法師：強制橫置對手戰靈`);
      }
    }

    if (isEvo) {
      if (cid === 'AS-A06') {
        for (const ally of p.front) {
          if (ally && ally.damage > 0) ally.damage -= 1;
        }
        this._addLog(`🌳 古樹賢者【進化登場】：全場回復 1 HP`);
      } else if (cid === 'AS-A10') {
        const tgts = opp.front.map((ou, i) => (ou ? i : -1)).filter((i) => i >= 0);
        if (tgts.length) {
          tgts.sort((a, b) => (this.unitCurrentHp(opp, a) <= 2 ? -1 : 1) || (this.effectiveAtk(opp, b) - this.effectiveAtk(opp, a)));
          this._addLog(`🐉 炎煌龍帝【進化登場】：造成 2 點傷害！`);
          this.dealEffectDamage(1 - pIdx, tgts[0], 2);
        }
      } else if (cid === 'AS-B06') {
        const bIdx = p.back.findIndex((b) => b !== null);
        const tgts = opp.front.map((ou, i) => (ou ? i : -1)).filter((i) => i >= 0);
        if (bIdx >= 0 && tgts.length) {
          p.discard.push(p.back[bIdx].cardId);
          p.back[bIdx] = null;
          tgts.sort((a, b) => (this.unitCurrentHp(opp, a) <= 2 ? -1 : 1));
          this._addLog(`🗡️ 暗月刺客【進化登場】：棄後排蓋卡造成 2 點傷害！`);
          this.dealEffectDamage(1 - pIdx, tgts[0], 2);
        }
      } else if (cid === 'AS-B11' && p.syncPoints >= 3) {
        const tgts = opp.front.map((ou, i) => (ou && (ou.faceDown || (this.card(ou.cardId).level || 9) <= 2) ? i : -1)).filter((i) => i >= 0);
        if (tgts.length) {
          const t = tgts[0];
          const ou = opp.front[t];
          opp.hand.push(ou.cardId);
          if (ou.underCards?.length) opp.discard.push(...ou.underCards);
          opp.front[t] = null;
          this.syncTaijiAura(opp);
          this._addLog(`🌊 滄海蛟龍【共鳴 3】：將對手戰靈彈回手牌！`);
        }
      }

      // Opponent Trap AS-B16 斷鋼反斬 (v2.3b: 3 dmg + draw 1)
      for (let bi = 0; bi < 2; bi++) {
        const bs = opp.back[bi];
        if (bs && bs.cardId === 'AS-B16' && bs.setTurn < this.turn) {
          opp.discard.push(bs.cardId);
          opp.back[bi] = null;
          this._pushCutin('trap', bs.cardId, '陷阱翻開：對剛進化戰靈造成 3 傷並抽 1 張牌');
          this._addLog(`⚔️ 陷阱觸發【斷鋼反斬】：對剛進化戰靈造成 3 傷並抽 1 張牌！`);
          this.dealEffectDamage(pIdx, lane, 3);
          this.drawCard(1 - pIdx);
          break;
        }
      }
    }
  }

  // ===== PLAYER ACTIONS =====

  playCardFromHand(pIdx, handIdx, targetLane = null, asAmbush = false) {
    if (this.winner !== null || this.activePlayer !== pIdx || this.phase !== 'main') return { ok: false, msg: '非你的主要階段' };
    const p = this.players[pIdx];
    const opp = this.players[1 - pIdx];
    const cid = p.hand[handIdx];
    if (!cid) return { ok: false, msg: '找不到手牌' };
    const c = this.card(cid);

    // Trap or bluff set to back row (0 cost)
    if (c.type === 'trap' || (asAmbush && c.type !== 'unit')) {
      const bi = p.back.findIndex((b) => b === null);
      if (bi < 0) return { ok: false, msg: '後排戰術格已滿（2/2）' };
      this._actionCutins = [];
      p.hand.splice(handIdx, 1);
      p.back[bi] = { uid: nextUid(), cardId: cid, setTurn: this.turn };
      this._addLog(`🪤 ${p.name} 在後排蓋覆了 1 張戰術卡`);
      this._recordAction('set_backrow', { actorIdx: pIdx, backIdx: bi });
      return { ok: true };
    }

    // Field card
    if (c.type === 'field') {
      if (p.energyReady < c.cost) return { ok: false, msg: '能量不足' };
      this._actionCutins = [];
      p.energyReady -= c.cost;
      p.hand.splice(handIdx, 1);
      if (this.fieldCardId) p.discard.push(this.fieldCardId);
      this.fieldCardId = cid;
      this._addLog(`🌌 ${p.name} 展開領域【${c.name_zh}】`);
      this._recordAction('field', { actorIdx: pIdx, cardId: cid, nameZh: c.name_zh });
      return { ok: true };
    }

    // Spell card
    if (c.type === 'spell') {
      if (p.energyReady < c.cost) return { ok: false, msg: '能量不足' };
      if (cid === 'AS-A14' && !opp.front.some((u) => u)) return { ok: false, msg: '對手場上沒有戰靈' };
      if (cid === 'AS-B13' && !p.front.some((u) => u && u.faceDown)) return { ok: false, msg: '場上沒有潛伏暗影' };
      if (cid === 'AS-B14' && !opp.front.some((u) => u && !u.rested)) return { ok: false, msg: '對手沒有直立戰靈' };

      this._actionCutins = [];
      p.energyReady -= c.cost;
      p.hand.splice(handIdx, 1);
      p.discard.push(cid);
      this._addLog(`✨ ${p.name} 發動法術【${c.name_zh}】`);

      let spellTargetIdx = null;
      let spellTargetLane = null;
      let spellDmg = 0;

      if (cid === 'AS-A13') {
        const inSyn = this.getFormations(p).inSyn.size > 0;
        if (inSyn) {
          this.drawCard(pIdx);
          this.drawCard(pIdx);
          if (p.hand.length && this.winner === null) p.discard.push(p.hand.pop());
        } else {
          this.drawCard(pIdx);
        }
      } else if (cid === 'AS-A14') {
        const tgts = opp.front.map((u, i) => (u ? i : -1)).filter((i) => i >= 0);
        const tl = (targetLane != null && opp.front[targetLane]) ? targetLane : tgts[0];
        spellTargetIdx = 1 - pIdx;
        spellTargetLane = tl;
        spellDmg = 3;
        this.dealEffectDamage(1 - pIdx, tl, 3);
      } else if (cid === 'AS-B13') {
        const sh = p.front.findIndex((u) => u && u.faceDown);
        if (sh >= 0) {
          this.triggerFlipEffect(pIdx, sh);
          if (p.front[sh]) p.front[sh].tempAtkBonus += 2;
          this.drawCard(pIdx);
        }
      } else if (cid === 'AS-B14') {
        const up = opp.front.findIndex((u) => u && !u.rested);
        if (up >= 0) opp.front[up].rested = true;
        this.drawCard(pIdx);
      }
      this._recordAction('spell', {
        actorIdx: pIdx,
        cardId: cid,
        nameZh: c.name_zh,
        targetIdx: spellTargetIdx,
        targetLane: spellTargetLane,
        dmg: spellDmg
      });
      return { ok: true };
    }

    // Unit card: Ambush summon (Lv.1, 1 Energy), Evolve onto targetLane, or Direct summon
    if (c.type === 'unit') {
      if (asAmbush) {
        if (c.level !== 1) return { ok: false, msg: '只有 Lv.1 戰靈可以潛伏召喚' };
        if (p.energyReady < 1) return { ok: false, msg: '需要 1 能量' };
        const lane = (targetLane != null && !p.front[targetLane]) ? targetLane : p.front.findIndex((u) => u === null);
        if (lane < 0) return { ok: false, msg: '前排戰靈格已滿' };
        this._actionCutins = [];
        p.energyReady -= 1;
        p.hand.splice(handIdx, 1);
        p.front[lane] = {
          uid: nextUid(), cardId: cid, faceDown: true, rested: false,
          summonedTurn: this.turn, flippedTurn: -1, damage: 0,
          injectedEnergy: 0, tempAtkBonus: 0, evolved: false, underCards: []
        };
        this.syncTaijiAura(p);
        this._addLog(`🌑 ${p.name} 潛伏召喚了 1 隻暗影至前排 ${['左', '中', '右'][lane]}`);
        this._recordAction('ambush', { actorIdx: pIdx, lane });
        return { ok: true };
      }

      // Check evolution if targetLane has an existing unit
      if (targetLane != null && p.front[targetLane]) {
        const evo = this.canEvolve(p, targetLane, cid);
        if (!evo.ok) return { ok: false, msg: '不符合進化條件' };
        if (p.energyReady < evo.cost) return { ok: false, msg: `進化需要 ${evo.cost} 能量` };
        this._actionCutins = [];
        p.energyReady -= evo.cost;
        p.hand.splice(handIdx, 1);
        const base = p.front[targetLane];
        p.front[targetLane] = {
          uid: nextUid(), cardId: cid, faceDown: false, rested: base.rested,
          summonedTurn: base.summonedTurn, flippedTurn: -1, damage: 0,
          injectedEnergy: base.injectedEnergy, tempAtkBonus: 0, evolved: true,
          underCards: [...(base.underCards || []), base.cardId]
        };
        this.syncTaijiAura(p);
        this._addLog(`⬆️ ${p.name} 共鳴進化 → 【${c.name_zh}】（回滿血＋抽 1 牌）`);
        this.drawCard(pIdx);
        if (evo.isCross && p.crossEvoSyncTurn !== this.turn) {
          p.crossEvoSyncTurn = this.turn;
          this.addSync(p, 1);
          this._addLog(`✨ 五行相生跨屬進化：+1 共鳴分`);
        }
        this._triggerOnPlayOrEvo(pIdx, targetLane, true);
        this._recordAction('evolve', { actorIdx: pIdx, lane: targetLane, cardId: cid, nameZh: c.name_zh });
        return { ok: true };
      }

      // Direct summon
      if (p.energyReady < c.cost) return { ok: false, msg: `需要 ${c.cost} 能量` };
      const lane = (targetLane != null && !p.front[targetLane]) ? targetLane : p.front.findIndex((u) => u === null);
      if (lane < 0) return { ok: false, msg: '前排戰靈格已滿' };
      this._actionCutins = [];
      p.energyReady -= c.cost;
      p.hand.splice(handIdx, 1);
      p.front[lane] = {
        uid: nextUid(), cardId: cid, faceDown: false, rested: false,
        summonedTurn: this.turn, flippedTurn: -1, damage: 0,
        injectedEnergy: 0, tempAtkBonus: 0, evolved: false, underCards: []
      };
      this.syncTaijiAura(p);
      this._addLog(`⚔️ ${p.name} 召喚【${c.name_zh}】至前排 ${['左', '中', '右'][lane]}`);
      this._triggerOnPlayOrEvo(pIdx, lane, false);
      this._recordAction('summon', { actorIdx: pIdx, lane, cardId: cid, nameZh: c.name_zh });
      return { ok: true };
    }

    return { ok: false, msg: '無法使用此卡' };
  }

  flipAmbushFree(pIdx, lane) {
    if (this.winner !== null || this.activePlayer !== pIdx || this.phase !== 'main') return { ok: false, msg: '非主要階段' };
    const p = this.players[pIdx];
    const u = p.front[lane];
    if (!u || !u.faceDown) return { ok: false, msg: '該格並非潛伏暗影' };
    if (u.summonedTurn === this.turn) return { ok: false, msg: '剛潛伏當回合不可翻開' };
    // v2.3b: 0 Energy free flip + allowed to evolve same turn!
    this._actionCutins = [];
    this.triggerFlipEffect(pIdx, lane, false);
    const fc = this.card(u.cardId);
    this._recordAction('flip', { actorIdx: pIdx, lane, cardId: u.cardId, nameZh: fc?.name_zh || '' });
    return { ok: true };
  }

  injectEnergy(pIdx, lane) {
    if (this.winner !== null || this.activePlayer !== pIdx || this.phase !== 'main') return { ok: false, msg: '非主要階段' };
    const p = this.players[pIdx];
    const u = p.front[lane];
    if (!u) return { ok: false, msg: '該格無戰靈' };
    if (p.energyReady < 1) return { ok: false, msg: '無可用能量' };
    if (u.injectedEnergy >= 3) return { ok: false, msg: '每隻戰靈上限注入 3 張能量' };
    this._actionCutins = [];
    p.energyReady -= 1;
    u.injectedEnergy += 1;
    this._addLog(`💎 ${p.name} 注入能量至 ${u.faceDown ? '潛伏暗影' : this.card(u.cardId).name_zh}（+${u.injectedEnergy} ATK）`);
    this._recordAction('inject', { actorIdx: pIdx, lane });
    return { ok: true };
  }

  swapLanes(pIdx, a, b) {
    if (this.winner !== null || this.activePlayer !== pIdx || this.phase !== 'main') return { ok: false, msg: '非主要階段' };
    const p = this.players[pIdx];
    if (p.swapUsedTurn === this.turn && !p.extraSwapAvailable) return { ok: false, msg: '本回合已使用戰術換陣' };
    this._actionCutins = [];
    if (p.swapUsedTurn === this.turn) p.extraSwapAvailable = false;
    else p.swapUsedTurn = this.turn;
    [p.front[a], p.front[b]] = [p.front[b], p.front[a]];
    this.syncTaijiAura(p);
    this._addLog(`⇄ ${p.name} 戰術換陣：${['左', '中', '右'][a]} ↔ ${['左', '中', '右'][b]}`);
    this._recordAction('swap', { actorIdx: pIdx, laneA: a, laneB: b });
    return { ok: true };
  }

  activateOverdrive(pIdx, optionIdx, healLane = null) {
    if (this.winner !== null || this.activePlayer !== pIdx || this.phase !== 'main') return { ok: false, msg: '非主要階段' };
    const p = this.players[pIdx];
    if (p.overdriveUsedTurn === this.turn) return { ok: false, msg: '每回合限發動 1 次裂界超頻' };
    if (p.syncPoints < 4) return { ok: false, msg: '需要 4 點共鳴分' };

    this._actionCutins = [];
    p.syncPoints -= 4;
    p.overdriveUsedTurn = this.turn;
    if (optionIdx === 1) {
      this.drawCard(pIdx);
      p.energyReady = Math.min(p.energyTotal, p.energyReady + 1);
      this._addLog(`⚡ ${p.name} 裂界超頻【戰術補給】：抽 1 牌＋直立 1 能量`);
    } else if (optionIdx === 2) {
      p.overdriveAtkBuff += 1;
      this._addLog(`⚡ ${p.name} 裂界超頻【極限突破】：全場戰靈本回合 ATK +1`);
    } else {
      const target = (healLane != null && p.front[healLane]) ? p.front[healLane] : p.front.find((u) => u && u.damage > 0);
      if (target) target.damage = Math.max(0, target.damage - 2);
      p.extraSwapAvailable = true;
      this._addLog(`⚡ ${p.name} 裂界超頻【生生不息】：回 2 HP＋額外 1 次換陣`);
    }
    this._recordAction('overdrive', { actorIdx: pIdx, optionIdx });
    return { ok: true };
  }

  canUnitAttack(pIdx, lane) {
    if (this.winner !== null || this.activePlayer !== pIdx) return false;
    if (this.turn === 1 && pIdx === this.firstPlayerIdx) return false;
    const u = this.players[pIdx].front[lane];
    if (!u || u.rested) return false;
    if (u.summonedTurn === this.turn && !this.unitHasKeyword(u, '速攻')) return false;
    return true;
  }

  declareAttack(pIdx, lane, targetLane = null, allowInteractiveDefense = false) {
    if (!this.canUnitAttack(pIdx, lane)) return { ok: false, msg: '此戰靈目前無法攻擊' };
    const p = this.players[pIdx];
    const opp = this.players[1 - pIdx];
    const u = p.front[lane];

    // Guard enforcement
    const guardLanes = opp.front.map((ou, i) => (ou && this.unitHasKeyword(ou, '守護') ? i : -1)).filter((i) => i >= 0);
    if (guardLanes.length && !guardLanes.includes(targetLane)) {
      targetLane = guardLanes[0];
    }
    // Cannot attack upright non-guard unit directly
    if (targetLane != null && opp.front[targetLane] && !opp.front[targetLane].rested && !this.unitHasKeyword(opp.front[targetLane], '守護')) {
      return { ok: false, msg: '只能攻擊對手橫置戰靈、守護戰靈或護盾' };
    }

    this.phase = 'battle';
    u.rested = true;
    this._setEvent('attack', { attackerIdx: pIdx, lane, targetLane });

    // Formation +1 Sync (v2.3b: 無三才 requires center HP >= 2)
    const f = this.getFormations(p);
    const triad = f.primaryTriad;
    const canTriSync = triad && (triad !== 'neutral_triad' || this.unitCurrentHp(p, 1) >= 2);
    if (canTriSync && p.triSyncTurn !== this.turn) {
      p.triSyncTurn = this.turn;
      this.addSync(p, 1);
      this._addLog(`✨ ${p.name}【${FORMATION_LABELS[triad].zh}】首動：+1 共鳴分`);
    }

    // Formation once/turn attack ATK bonus
    let formAtkBonus = 0;
    if (p.formAtkUsedTurn !== this.turn) {
      if (f.pureYin && ((!u.faceDown && this.unitElement(u) === 'yin') || u.flippedTurn === this.turn)) {
        formAtkBonus = 1; p.formAtkUsedTurn = this.turn;
      } else if (f.pureYang && !u.faceDown && this.unitElement(u) === 'yang') {
        formAtkBonus = 2; p.formAtkUsedTurn = this.turn;
      } else if (f.taijiDuality && !u.faceDown && ['yin', 'yang'].includes(this.unitElement(u))) {
        formAtkBonus = 1; p.formAtkUsedTurn = this.turn;
      }
    }

    if (u.faceDown) this.triggerFlipEffect(pIdx, lane, false);

    const forbidGuard = (u.cardId === 'AS-A12' && p.syncPoints >= 4);
    this.pendingCombat = {
      attackerIdx: pIdx,
      defenderIdx: 1 - pIdx,
      atkLane: lane,
      targetLane,
      formAtkBonus,
      forbidGuard
    };

    if (allowInteractiveDefense) {
      const hasIntercept = targetLane == null && opp.front.some((ou) => ou && !ou.rested);
      const hasGuard = !forbidGuard && opp.hand.some((cid) => (this.card(cid).guard || 0) > 0);
      const hasBackBluff = opp.back.some((b) => b !== null);
      if (hasIntercept || hasGuard || hasBackBluff) {
        return { ok: true, awaitingDefense: true };
      }
    }

    // Auto-resolve defender response (AI or no options)
    this.resolvePendingCombat({ autoDefend: true });
    return { ok: true, awaitingDefense: false };
  }

  resolvePendingCombat(choice = {}) {
    const pc = this.pendingCombat;
    if (!pc) return;
    this.pendingCombat = null;

    const pIdx = pc.attackerIdx;
    const dIdx = pc.defenderIdx;
    const p = this.players[pIdx];
    const opp = this.players[dIdx];
    const lane = pc.atkLane;
    const u = p.front[lane];
    if (!u) return;

    let targetLane = pc.targetLane;
    let dmgReduction = 0;
    this._actionCutins = [];
    const atkNameZh = this.card(u.cardId)?.name_zh || '';

    // 1. Optional active intercept
    if (targetLane == null) {
      if (choice.interceptLane != null && opp.front[choice.interceptLane] && !opp.front[choice.interceptLane].rested) {
        targetLane = choice.interceptLane;
      } else if (choice.autoDefend && opp.shields.length <= 2) {
        const ints = opp.front.map((ou, i) => (ou && !ou.rested ? i : -1)).filter((i) => i >= 0);
        if (ints.length) {
          ints.sort((a, b) => this.unitCurrentHp(opp, b) - this.unitCurrentHp(opp, a));
          targetLane = ints[0];
        }
      }
      if (targetLane != null) {
        opp.front[targetLane].rested = true;
        this._addLog(`🛡️ ${opp.name} 以 ${opp.front[targetLane].faceDown ? '潛伏暗影' : this.card(opp.front[targetLane].cardId).name_zh} 主動攔截！`);
        const of = this.getFormations(opp);
        const ot = of.primaryTriad;
        if (ot && (ot !== 'neutral_triad' || this.unitCurrentHp(opp, 1) >= 2) && opp.triSyncTurn !== this.turn) {
          opp.triSyncTurn = this.turn;
          this.addSync(opp, 1);
        }
      }
    }

    if (targetLane != null && opp.front[targetLane]?.faceDown) {
      this.triggerFlipEffect(dIdx, targetLane, false);
    }

    // 2. Automatic Defender Back-Row Traps
    for (let bi = 0; bi < 2; bi++) {
      const bs = opp.back[bi];
      if (!bs || bs.setTurn >= this.turn) continue;
      const tid = bs.cardId;
      if (tid === 'AS-A15' && targetLane != null) {
        opp.discard.push(tid); opp.back[bi] = null;
        dmgReduction += 2;
        this._pushCutin('trap', tid, '陷阱翻開：受傷 -2 並反擊 1 傷');
        this._addLog(`🌿 陷阱【荊棘反噬】：受傷 -2 並對攻擊方造成 1 傷！`);
        this.dealEffectDamage(pIdx, lane, 1);
        break;
      } else if (tid === 'AS-A16') {
        opp.discard.push(tid); opp.back[bi] = null;
        dmgReduction += 1;
        const rAlly = opp.front.findIndex((ou) => ou && ou.rested);
        if (rAlly >= 0) opp.front[rAlly].rested = false;
        this._pushCutin('trap', tid, '陷阱翻開：受傷 -1 並直立 1 隻戰靈');
        this._addLog(`🪨 陷阱【大地壁壘】：受傷 -1 並直立 1 隻戰靈！`);
        break;
      } else if (tid === 'AS-B15' && targetLane == null) {
        const ally = opp.front.findIndex((ou) => ou !== null);
        if (ally >= 0) {
          opp.discard.push(tid); opp.back[bi] = null;
          targetLane = ally;
          dmgReduction += 2;
          if (opp.front[targetLane].faceDown) this.triggerFlipEffect(dIdx, targetLane, false);
          this.drawCard(dIdx);
          this._pushCutin('trap', tid, '陷阱翻開：改目標＋傷害 -2＋抽 1 牌');
          this._addLog(`💧 陷阱【鏡花水月】：改目標＋傷害 -2＋抽 1 牌！`);
          break;
        }
      }
    }

    if (!p.front[lane]) {
      this._recordAction('attack', {
        actorIdx: pIdx,
        atkLane: lane,
        atkNameZh,
        targetIdx: dIdx,
        targetLane,
        dmgToDef: 0,
        dmgToAtk: 1,
        shieldBroken: false
      });
      return; // Attacker died to Briar Backlash
    }

    // 3. Guard from hand or Discard back-row bluff
    if (!pc.forbidGuard && targetLane != null && opp.front[targetLane]) {
      if (choice.guardHandIdx != null && opp.hand[choice.guardHandIdx]) {
        const gCard = this.card(opp.hand[choice.guardHandIdx]);
        if ((gCard.guard || 0) > 0) {
          opp.discard.push(opp.hand.splice(choice.guardHandIdx, 1)[0]);
          dmgReduction += gCard.guard;
          this._pushCutin('guard', gCard.id, `急防發動：減傷 ${gCard.guard}`);
          this._addLog(`🛡️ ${opp.name} 發動急防【${gCard.name_zh}】（受傷 -${gCard.guard}）`);
        }
      } else if (choice.discardBackIdx != null && opp.back[choice.discardBackIdx]) {
        const bCid = opp.back[choice.discardBackIdx].cardId;
        opp.discard.push(bCid);
        opp.back[choice.discardBackIdx] = null;
        dmgReduction += 1;
        this._pushCutin('guard', bCid, '棄後排蓋卡防禦：減傷 1');
        this._addLog(`🪤 ${opp.name} 棄後排蓋卡換取 1 點減傷`);
      } else if (choice.autoDefend) {
        const guardIdxs = opp.hand
          .map((cid, i) => ({ i, g: this.card(cid).guard || 0 }))
          .filter((x) => x.g > 0)
          .sort((a, b) => b.g - a.g);
        if (guardIdxs.length) {
          const rawAtk = this.effectiveAtk(p, lane) + pc.formAtkBonus;
          const defHp = this.unitCurrentHp(opp, targetLane);
          const best = guardIdxs[0];
          if (rawAtk - dmgReduction >= defHp && rawAtk - dmgReduction - best.g < defHp) {
            const gCid = opp.hand.splice(best.i, 1)[0];
            opp.discard.push(gCid);
            dmgReduction += best.g;
            this._pushCutin('guard', gCid, `急防發動：減傷 ${best.g}`);
            this._addLog(`🛡️ ${opp.name} 發動急防【${this.card(gCid).name_zh}】（受傷 -${best.g}）`);
          }
        }
      }
    }

    // 4. Direct shield strike or unit vs unit combat
    if (targetLane == null || !opp.front[targetLane]) {
      const shBefore = opp.shields.length;
      this._breakShield(dIdx, pIdx);
      this._recordAction('attack', {
        actorIdx: pIdx,
        atkLane: lane,
        atkNameZh,
        targetIdx: dIdx,
        targetLane: null,
        dmgToDef: 0,
        dmgToAtk: 0,
        shieldBroken: true,
        directWin: shBefore === 0,
        remainingShields: opp.shields.length
      });
      return;
    }

    const du = opp.front[targetLane];
    const atkEl = this.unitElement(u);
    const defEl = this.unitElement(du);
    let atkVal = this.effectiveAtk(p, lane) + pc.formAtkBonus;
    let defVal = this.effectiveAtk(opp, targetLane);

    // v2.3b AS-B17 幽冥霧境: Yin or flipped this turn ATK +1 when attacking
    if (this.fieldCardId === 'AS-B17' && ((!u.faceDown && atkEl === 'yin') || u.flippedTurn === this.turn)) {
      atkVal += 1;
    }
    if (u.cardId === 'AS-B12' && this.unitHasKeyword(du, '守護')) atkVal += 2;
    if (du.cardId === 'AS-A08' && this.getFormations(opp).inSyn.has(targetLane)) defVal += 1;

    // 4a: Element counter
    if ((atkEl === 'yang' && defEl === 'yin') || (atkEl === 'yin' && defEl === 'yang')) {
      atkVal += 2; this.addSync(p, 1);
      this._addLog(`☯️ 陰陽互剋！${this.card(u.cardId).name_zh} ATK +2 · +1 共鳴`);
    } else if (COUNTERS[atkEl] === defEl) {
      atkVal += 1; this.addSync(p, 1);
      this._addLog(`⚡ 五行相剋！${this.card(u.cardId).name_zh} ATK +1 · +1 共鳴`);
    } else if (COUNTERS[defEl] === atkEl) {
      dmgReduction += 1; this.addSync(opp, 1);
      this._addLog(`🛡️ 逆剋防守！${opp.name} 受傷 -1 · +1 共鳴`);
    }

    // 4b: Sync X check
    const hasPierce = this.unitHasKeyword(u, '貫穿') || (u.cardId === 'AS-A07' && p.syncPoints >= 2);

    // 4c: Simultaneous damage
    const finalToDef = Math.max(0, atkVal - dmgReduction);
    const defHpBefore = this.unitCurrentHp(opp, targetLane);
    du.damage += finalToDef;
    u.damage += defVal;
    this._setEvent('clash', { attackerIdx: pIdx, atkLane: lane, targetLane, dmgToDef: finalToDef, dmgToAtk: defVal });
    this._addLog(`⚔️ ${this.card(u.cardId).name_zh}(${finalToDef}) ⇄ ${this.card(du.cardId).name_zh}(${defVal})`);

    const defDied = this.unitCurrentHp(opp, targetLane) <= 0;
    const atkDied = this.unitCurrentHp(p, lane) <= 0;
    if (defDied) this.destroyUnit(dIdx, targetLane);
    if (atkDied) this.destroyUnit(pIdx, lane);

    let piercedShield = false;
    if (defDied && hasPierce && finalToDef > defHpBefore) {
      piercedShield = true;
      this._addLog(`🔥 貫穿觸發！額外擊破 1 張護盾！`);
      this._breakShield(dIdx, pIdx);
    }

    this._recordAction('attack', {
      actorIdx: pIdx,
      atkLane: lane,
      atkNameZh,
      targetIdx: dIdx,
      targetLane,
      dmgToDef: finalToDef,
      dmgToAtk: defVal,
      shieldBroken: piercedShield,
      remainingShields: opp.shields.length
    });
  }

  _breakShield(defIdx, atkIdx) {
    const def = this.players[defIdx];
    const atk = this.players[atkIdx];
    if (def.shields.length === 0) {
      this.winner = atkIdx;
      this.phase = 'gameover';
      this.endReason = `${atk.name} 直接攻擊獲勝！`;
      this._addLog(`🏆 ${atk.name} 擊破防線，直接攻擊獲勝！`);
      return;
    }
    const cid = def.shields.pop();
    const c = this.card(cid);
    this._setEvent('shield', { defIdx, remaining: def.shields.length });
    this._addLog(`🛡️💥 ${def.name} 護盾被擊破（剩餘 ${def.shields.length}）`);

    if (c.trigger_zh) {
      this._pushCutin('trigger', cid, `逆轉觸發：${c.trigger_zh}`);
      this._addLog(`⚡ 逆轉發動【${c.name_zh}】：${c.trigger_zh}`);
      if (cid === 'AS-A02') {
        const em = def.front.findIndex((u) => u === null);
        if (em >= 0) {
          def.front[em] = { uid: nextUid(), cardId: cid, faceDown: false, rested: false, summonedTurn: this.turn, flippedTurn: -1, damage: 0, injectedEnergy: 0, tempAtkBonus: 0, evolved: false, underCards: [] };
          this.syncTaijiAura(def);
          return;
        }
      } else if (cid === 'AS-B02') {
        const em = def.front.findIndex((u) => u === null);
        if (em >= 0) {
          def.front[em] = { uid: nextUid(), cardId: cid, faceDown: true, rested: false, summonedTurn: this.turn, flippedTurn: -1, damage: 0, injectedEnergy: 0, tempAtkBonus: 0, evolved: false, underCards: [] };
          return;
        }
      } else if (cid === 'AS-A14' || cid === 'AS-B16') {
        const tgts = atk.front.map((u, i) => (u ? i : -1)).filter((i) => i >= 0);
        if (tgts.length) this.dealEffectDamage(atkIdx, tgts[0], 2);
        if (c.type === 'spell') { def.discard.push(cid); return; }
      } else if (cid === 'AS-A15' || cid === 'AS-B15') {
        const be = def.back.findIndex((b) => b === null);
        if (be >= 0) { def.back[be] = { uid: nextUid(), cardId: cid, setTurn: this.turn - 1 }; return; }
      } else if (cid === 'AS-A16') {
        this.addSync(def, 2);
      } else if (cid === 'AS-B14') {
        const up = atk.front.findIndex((u) => u && !u.rested);
        if (up >= 0) atk.front[up].rested = true;
        def.discard.push(cid);
        return;
      }
    }
    def.hand.push(cid);
  }

  endTurn() {
    if (this.winner !== null) return;
    const pIdx = this.activePlayer;
    const p = this.players[pIdx];

    // v2.3b 無三才 Backlash: ONLY center 無 loses 1 HP, floored at 1 HP
    const endF = this.getFormations(p);
    if (endF.neutralTriad && p.front[1] && !p.front[1].faceDown) {
      if (this.unitCurrentHp(p, 1) > 1) {
        p.front[1].damage += 1;
        this._addLog(`🌉 無三才反噬：中軍 ${this.card(p.front[1].cardId).name_zh} 扣除 1 HP（保底 1 HP）`);
      }
    }

    // Discard down to 7
    while (p.hand.length > 7) {
      p.hand.sort((a, b) => (this.card(a).cost || 0) - (this.card(b).cost || 0));
      p.discard.push(p.hand.pop());
    }

    const nextIdx = 1 - pIdx;
    if (nextIdx === this.firstPlayerIdx) this.turn += 1;
    this._startTurnPhase(nextIdx);
    this._recordAction('end_turn', { actorIdx: pIdx, nextActivePlayer: nextIdx, turn: this.turn });
  }

  // ===== HEURISTIC AI (PORTED FROM tools/balance_sim.py) =====

  _scoreFormation(p) {
    const f = this.getFormations(p);
    let score = f.inSyn.size * 3;
    if (f.wuxingTriad) score += 20;
    else if (f.pureYin || f.pureYang) score += 22;
    else if (f.taijiTriad) score += 24;
    else if (f.neutralTriad) score += (this.unitCurrentHp(p, 1) >= 2 ? 14 : 2);
    if (f.taijiDuality) score += 8;
    if (p.front[1] && !p.front[1].faceDown && this.unitElement(p.front[1]) === 'neutral' && this.unitCurrentHp(p, 1) >= 2) {
      score += 4;
    }
    return score;
  }

  /**
   * Executes ONE AI main-phase decision following the locked v2.3c heuristic priority.
   * Returns `{ acted: true, action }` if an action was taken, or `{ acted: false }` when done.
   */
  stepAiMainPhase(pIdx) {
    const p = this.players[pIdx];
    const opp = this.players[1 - pIdx];
    if (this.winner !== null || this.activePlayer !== pIdx || this.phase !== 'main') {
      return { acted: false };
    }

    // 1. Field
    const fIdx = p.hand.findIndex((cid) => this.card(cid).type === 'field' && this.card(cid).cost <= p.energyReady && cid !== this.fieldCardId);
    if (fIdx >= 0) {
      const r = this.playCardFromHand(pIdx, fIdx);
      if (r.ok) return { acted: true, action: this.lastAction };
    }

    // 2. Spells
    const sIdx = p.hand.findIndex((cid) => {
      const c = this.card(cid);
      if (c.type !== 'spell' || c.cost > p.energyReady) return false;
      if (cid === 'AS-A14') return opp.front.some((u) => u);
      if (cid === 'AS-B13') return p.front.some((u) => u && u.faceDown);
      if (cid === 'AS-B14') return opp.front.some((u) => u && !u.rested);
      return true;
    });
    if (sIdx >= 0) {
      const r = this.playCardFromHand(pIdx, sIdx);
      if (r.ok) return { acted: true, action: this.lastAction };
    }

    // 2.5 Free 0-Energy Ambush flip before Evolution
    for (let lane = 0; lane < 3; lane++) {
      if (p.front[lane]?.faceDown && p.front[lane].summonedTurn < this.turn) {
        const r = this.flipAmbushFree(pIdx, lane);
        if (r.ok) return { acted: true, action: this.lastAction };
      }
    }

    // 3. Evolve (Deck D flank Yang awareness + Deck C dual-chain)
    let bestEvo = null;
    for (let lane = 0; lane < 3; lane++) {
      if (!p.front[lane]) continue;
      for (let hi = 0; hi < p.hand.length; hi++) {
        const cid = p.hand[hi];
        const evo = this.canEvolve(p, lane, cid);
        if (!evo.ok || evo.cost > p.energyReady) continue;
        const c = this.card(cid);
        let sc = (c.level * 10) + (evo.isCross ? 4 : 0) + (c.atk || 0);
        if (p.deckId === 'D' && c.element === 'yang') {
          if (lane === 0 || lane === 2) sc += 18;
          if ((lane === 0 || lane === 2) && p.front[1] && !p.front[1].faceDown && this.unitElement(p.front[1]) === 'neutral') sc += 14;
        }
        if (!bestEvo || sc > bestEvo.sc) bestEvo = { sc, lane, hi };
      }
    }
    if (bestEvo) {
      const r = this.playCardFromHand(pIdx, bestEvo.hi, bestEvo.lane, false);
      if (r.ok) return { acted: true, action: this.lastAction };
    }

    // 4. Summon units on-curve
    const empties = [0, 1, 2].filter((i) => !p.front[i]);
    if (empties.length) {
      const ambIdx = p.hand.findIndex((cid) => {
        const c = this.card(cid);
        return c.type === 'unit' && c.level === 1 && (c.keywords || []).includes('潛伏效應');
      });
      if (ambIdx >= 0 && p.energyReady >= 1 && (p.deckId === 'B' || p.deckId === 'D' || p.energyReady === 1)) {
        const ac = this.card(p.hand[ambIdx]);
        const lane = (ac.element === 'neutral' && empties.includes(1)) ? 1 : empties[0];
        const r = this.playCardFromHand(pIdx, ambIdx, lane, true);
        if (r.ok) return { acted: true, action: this.lastAction };
      }

      const playables = p.hand
        .map((cid, hi) => ({ hi, c: this.card(cid) }))
        .filter((x) => x.c.type === 'unit' && x.c.cost <= p.energyReady)
        .sort((a, b) => (b.c.cost - a.c.cost) || ((b.c.atk + b.c.hp) - (a.c.atk + a.c.hp)));
      if (playables.length) {
        const pick = playables[0];
        let bestLane = empties[0];
        let bestSc = -999;
        for (const lane of empties) {
          p.front[lane] = { uid: 'tmp', cardId: pick.c.id, faceDown: false, rested: false, summonedTurn: this.turn, flippedTurn: -1, damage: 0, injectedEnergy: 0, tempAtkBonus: 0, evolved: false, underCards: [] };
          const sc = this._scoreFormation(p);
          p.front[lane] = null;
          if (sc > bestSc) { bestSc = sc; bestLane = lane; }
        }
        const r = this.playCardFromHand(pIdx, pick.hi, bestLane, false);
        if (r.ok) return { acted: true, action: this.lastAction };
      }
    }

    // 5. Set Traps
    const tIdx = p.hand.findIndex((cid) => this.card(cid).type === 'trap');
    if (tIdx >= 0 && p.back.some((b) => b === null)) {
      const r = this.playCardFromHand(pIdx, tIdx);
      if (r.ok) return { acted: true, action: this.lastAction };
    }

    // 6. Optimize formation via free Swap
    if (p.swapUsedTurn !== this.turn) {
      let bestSc = this._scoreFormation(p);
      let bestPair = null;
      for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) {
        if (!p.front[a] && !p.front[b]) continue;
        [p.front[a], p.front[b]] = [p.front[b], p.front[a]];
        const sc = this._scoreFormation(p);
        [p.front[a], p.front[b]] = [p.front[b], p.front[a]];
        if (sc > bestSc) { bestSc = sc; bestPair = [a, b]; }
      }
      if (bestPair) {
        const r = this.swapLanes(pIdx, bestPair[0], bestPair[1]);
        if (r.ok) return { acted: true, action: this.lastAction };
      }
    }

    // 7. Overdrive
    if (p.syncPoints >= 4 && p.overdriveUsedTurn !== this.turn) {
      const atkers = [0, 1, 2].filter((l) => this.canUnitAttack(pIdx, l));
      const dmgLane = [0, 1, 2].find((l) => p.front[l] && p.front[l].damage >= 2);
      if (atkers.length >= 2) {
        const r = this.activateOverdrive(pIdx, 2);
        if (r.ok) return { acted: true, action: this.lastAction };
      } else if (dmgLane != null) {
        const r = this.activateOverdrive(pIdx, 3, dmgLane);
        if (r.ok) return { acted: true, action: this.lastAction };
      } else if (p.hand.length <= 2) {
        const r = this.activateOverdrive(pIdx, 1);
        if (r.ok) return { acted: true, action: this.lastAction };
      }
    }

    // 8. Inject leftover energy under attackers (1 unit per step)
    if (!(this.turn === 1 && pIdx === this.firstPlayerIdx) && p.energyReady > 0) {
      const atkers = [0, 1, 2].filter((l) => this.canUnitAttack(pIdx, l) && p.front[l].injectedEnergy < 3);
      if (atkers.length) {
        atkers.sort((a, b) => this.effectiveAtk(p, b) - this.effectiveAtk(p, a));
        const r = this.injectEnergy(pIdx, atkers[0]);
        if (r.ok) return { acted: true, action: this.lastAction };
      }
    }

    return { acted: false };
  }

  runAiMainPhase(pIdx) {
    for (let guard = 0; guard < 24; guard++) {
      if (!this.stepAiMainPhase(pIdx).acted) break;
    }
  }

  getNextAiAttack(pIdx) {
    if (this.winner !== null || this.activePlayer !== pIdx) return null;
    if (this.turn === 1 && pIdx === this.firstPlayerIdx) return null;
    const p = this.players[pIdx];
    const opp = this.players[1 - pIdx];
    const lane = [0, 1, 2].find((l) => this.canUnitAttack(pIdx, l));
    if (lane == null) return null;

    const guards = opp.front.map((ou, i) => (ou && this.unitHasKeyword(ou, '守護') ? i : -1)).filter((i) => i >= 0);
    if (guards.length) return { lane, targetLane: guards[0] };

    const myAtk = this.effectiveAtk(p, lane);
    const killable = opp.front
      .map((ou, i) => (ou && ou.rested && this.unitCurrentHp(opp, i) <= myAtk ? i : -1))
      .filter((i) => i >= 0);
    if (killable.length && opp.shields.length > 1) {
      return { lane, targetLane: killable[0] };
    }
    return { lane, targetLane: null };
  }
}
