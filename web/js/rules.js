/**
 * Aether Sync (裂界共鳴) v2.2 Rules Engine
 * Shared by the WebAR Companion HUD, 3D Synergy Beams, and Desktop Simulator.
 */

export const ELEMENT_META = {
  wood:    { zh: '木', hex: '#2E9E5B', generates: 'fire',  counters: 'earth' },
  fire:    { zh: '火', hex: '#E0432D', generates: 'earth', counters: 'metal' },
  earth:   { zh: '土', hex: '#C98A2C', generates: 'metal', counters: 'water' },
  metal:   { zh: '金', hex: '#8D99AE', generates: 'water', counters: 'wood'  },
  water:   { zh: '水', hex: '#2484C6', generates: 'wood',  counters: 'fire'  },
  yang:    { zh: '陽', hex: '#F2C94C', generates: null,    counters: 'yin'   },
  yin:     { zh: '陰', hex: '#6B3FA0', generates: null,    counters: 'yang'  },
  neutral: { zh: '無', hex: '#A8B2BD', generates: null,    counters: null    }
};

export function doesGenerate(elA, elB) {
  if (!elA || !elB) return false;
  return ELEMENT_META[elA]?.generates === elB;
}

export function doesCounter(attackerEl, defenderEl) {
  if (!attackerEl || !defenderEl) return false;
  return ELEMENT_META[attackerEl]?.counters === defenderEl;
}

/**
 * Evaluate front-row (3 lanes: [0, 1, 2]) Wu Xing Qi-Flow links and Tri-Element Formation (三才連生陣).
 * Each lane item is null or { card, faceDown, rested, energy, damage }.
 * Returns:
 *  - links: Array<{ from: number, to: number, element: string, hex: string }>
 *  - isTriFormation: boolean
 *  - healTargets: Set<number>  (receiver lanes heal +1 HP on Recharge)
 */
export function evaluateFrontRowSynergy(lanes) {
  const links = [];
  const healTargets = new Set();

  for (const [a, b] of [[0, 1], [1, 2]]) {
    const la = lanes[a];
    const lb = lanes[b];
    if (!la || !lb || la.faceDown || lb.faceDown || !la.card || !lb.card) continue;

    const elA = la.card.element;
    const elB = lb.card.element;
    if (doesGenerate(elA, elB)) {
      links.push({ from: a, to: b, element: elA, hex: ELEMENT_META[elA].hex });
      healTargets.add(b);
    } else if (doesGenerate(elB, elA)) {
      links.push({ from: b, to: a, element: elB, hex: ELEMENT_META[elB].hex });
      healTargets.add(a);
    }
  }

  // 三才連生陣: all 3 face-up and sequentially generating (L->C->R or R->C->L)
  let isTriFormation = false;
  if (lanes[0] && lanes[1] && lanes[2] && !lanes[0].faceDown && !lanes[1].faceDown && !lanes[2].faceDown) {
    const e0 = lanes[0].card?.element;
    const e1 = lanes[1].card?.element;
    const e2 = lanes[2].card?.element;
    if ((doesGenerate(e0, e1) && doesGenerate(e1, e2)) || (doesGenerate(e2, e1) && doesGenerate(e1, e0))) {
      isTriFormation = true;
    }
  }

  return { links, isTriFormation, healTargets };
}

/**
 * Resolve v2.2 combat preview between attacker and defender elements & stats.
 */
export function resolveCombatMatchup(attacker, defender) {
  const atkEl = attacker.faceDown ? 'neutral' : (attacker.card?.element || 'neutral');
  const defEl = defender.faceDown ? 'neutral' : (defender.card?.element || 'neutral');

  const baseAtk = attacker.faceDown ? 1 : (attacker.card?.atk ?? 0);
  const baseDefHp = defender.faceDown ? 2 : (defender.card?.hp ?? 0);
  const atkEnergy = Math.min(3, attacker.energy || 0);

  let atkBonus = 0;
  let defDamageReduction = 0;
  let atkSyncGain = 0;
  let defSyncGain = 0;
  let label = '無相剋 (Neutral)';
  let type = 'neutral';

  const isYinYangClash =
    (atkEl === 'yang' && defEl === 'yin') ||
    (atkEl === 'yin' && defEl === 'yang');

  if (isYinYangClash) {
    atkBonus = 2;
    atkSyncGain = 1;
    label = `陰陽互剋！ATK +2 · 共鳴 +1`;
    type = 'yinyang';
  } else if (doesCounter(atkEl, defEl)) {
    atkBonus = 1;
    atkSyncGain = 1;
    label = `五行相剋 (${ELEMENT_META[atkEl].zh}剋${ELEMENT_META[defEl].zh})！ATK +1 · 共鳴 +1`;
    type = 'advantage';
  } else if (doesCounter(defEl, atkEl)) {
    defDamageReduction = 1;
    defSyncGain = 1;
    label = `逆剋 (${ELEMENT_META[defEl].zh}剋${ELEMENT_META[atkEl].zh})！防守受傷 -1 · 防守方共鳴 +1`;
    type = 'disadvantage';
  }

  const effectiveAtk = Math.max(0, baseAtk + atkEnergy + atkBonus - defDamageReduction);
  const remainingDefHp = Math.max(0, baseDefHp - (defender.damage || 0) - effectiveAtk);

  return {
    atkEl,
    defEl,
    effectiveAtk,
    remainingDefHp,
    atkBonus,
    defDamageReduction,
    atkSyncGain,
    defSyncGain,
    label,
    type
  };
}

/**
 * Compute live ATK / HP values including injected energy (max 3) and optional Overdrive buff.
 */
export function computeUnitStats(slot, overdriveBuff = false) {
  if (!slot) return null;
  if (slot.faceDown) {
    const energy = Math.min(3, slot.energy || 0);
    return {
      atk: 1 + energy + (overdriveBuff ? 1 : 0),
      maxHp: 2,
      hp: Math.max(0, 2 - (slot.damage || 0)),
      energy,
      element: 'neutral',
      elementZh: '無',
      hex: '#A8B2BD',
      nameZh: '潛伏暗影',
      nameEn: 'Ambush Shadow'
    };
  }
  const card = slot.card;
  const el = ELEMENT_META[card.element] || ELEMENT_META.neutral;
  const energy = Math.min(3, slot.energy || 0);
  const maxHp = card.hp ?? 0;
  return {
    atk: (card.atk ?? 0) + energy + (overdriveBuff ? 1 : 0),
    maxHp,
    hp: Math.max(0, maxHp - (slot.damage || 0)),
    energy,
    element: card.element,
    elementZh: el.zh,
    hex: el.hex,
    nameZh: card.name_zh,
    nameEn: card.name_en
  };
}

/**
 * Filter a public-safe snapshot of a player's board for the opponent device.
 * Any face-down card ONLY exposes { state: "ambush_shadow" | "face_down_trap" },
 * keeping the real card ID private in the owner's local / owner-only record.
 */
export function sanitizePublicBoardState(playerBoard) {
  const safeFront = playerBoard.front.map((slot) => {
    if (!slot) return null;
    if (slot.faceDown) {
      return {
        state: 'ambush_shadow',
        faceDown: true,
        rested: Boolean(slot.rested),
        energy: Math.min(3, slot.energy || 0),
        damage: slot.damage || 0
      };
    }
    return {
      state: 'face_up',
      tagId: slot.card.tag_id,
      faceDown: false,
      rested: Boolean(slot.rested),
      energy: Math.min(3, slot.energy || 0),
      damage: slot.damage || 0
    };
  });

  const safeBack = playerBoard.back.map((slot) => {
    if (!slot) return null;
    if (slot.faceDown) {
      return { state: 'face_down_trap', faceDown: true };
    }
    return { state: 'face_up', tagId: slot.card.tag_id, faceDown: false };
  });

  return {
    syncPoints: playerBoard.syncPoints,
    shields: playerBoard.shields,
    overdriveActive: Boolean(playerBoard.overdriveActive),
    fieldTagId: playerBoard.fieldTagId || null,
    front: safeFront,
    back: safeBack,
    updatedAt: Date.now()
  };
}
