#!/usr/bin/env python3
"""
Aether Sync (裂界共鳴) v2.2 Headless Game-Balance Simulator & Telemetry Reporter
Reads data/cards.json (read-only) and runs 2,500 Monte Carlo games:
  - 1,000 games: Deck A (First) vs Deck B (Second)
  - 1,000 games: Deck B (First) vs Deck A (Second)
  -   500 games: Mirror matches (250 A vs A, 250 B vs B)

Outputs full Chinese balance report to docs/BALANCE_REPORT.md.
"""
from __future__ import annotations

import argparse
import json
import random
import time
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
CARDS_JSON = ROOT / "data" / "cards.json"
REPORT_PATH = ROOT / "docs" / "BALANCE_REPORT.md"
REPORT_CD_PATH = ROOT / "docs" / "BALANCE_REPORT_CD.md"

DECK_C_RECIPE = {
    # Wood (9)
    "AS-A01": 3, "AS-A02": 3, "AS-A06": 2, "AS-A15": 1,
    # Fire (11)
    "AS-A03": 2, "AS-A07": 3, "AS-A10": 2, "AS-A14": 2, "AS-A17": 2,
    # Earth (10)
    "AS-A04": 3, "AS-A08": 3, "AS-A11": 2, "AS-A16": 2,
    # Metal (7)
    "AS-B04": 2, "AS-B09": 2, "AS-B12": 2, "AS-B16": 1,
    # Neutral (3)
    "AS-A13": 3,
}

DECK_D_RECIPE = {
    # Neutral (6)
    "AS-B03": 3, "AS-A05": 3,
    # Yin (16)
    "AS-B01": 3, "AS-B02": 3, "AS-B06": 2, "AS-B07": 2, "AS-B10": 2, "AS-B13": 2, "AS-B17": 2,
    # Yang (5)
    "AS-A09": 3, "AS-A12": 2,
    # Water (13)
    "AS-B05": 3, "AS-B08": 3, "AS-B11": 2, "AS-B14": 3, "AS-B15": 2,
}

GENERATES = {
    "wood": "fire",
    "fire": "earth",
    "earth": "metal",
    "metal": "water",
    "water": "wood",
}
COUNTERS = {
    "wood": "earth",
    "fire": "metal",
    "earth": "water",
    "metal": "wood",
    "water": "fire",
    "yang": "yin",
    "yin": "yang",
}

MAX_TURNS = 25


@dataclass
class UnitSlot:
    card: dict
    face_down: bool = False
    rested: bool = False
    summoned_turn: int = 0
    damage: int = 0
    injected_energy: int = 0
    temp_atk_bonus: int = 0
    evolved: bool = False
    flipped_turn: int = -1
    under_cards: List[dict] = field(default_factory=list)
    used_once_turn: int = -1

    @property
    def element(self) -> str:
        return "neutral" if self.face_down else self.card["element"]

    @property
    def max_hp(self) -> int:
        return 2 if self.face_down else int(self.card["hp"])

    @property
    def current_hp(self) -> int:
        return max(0, self.max_hp - self.damage)

    def has_keyword(self, kw: str) -> bool:
        if self.face_down:
            return False
        return kw in self.card.get("keywords", [])


@dataclass
class BackSlot:
    card: dict
    set_turn: int


@dataclass
class PlayerState:
    name: str
    deck_id: str
    deck: List[dict]
    hand: List[dict] = field(default_factory=list)
    shields: List[dict] = field(default_factory=list)
    discard: List[dict] = field(default_factory=list)
    front: List[Optional[UnitSlot]] = field(default_factory=lambda: [None, None, None])
    back: List[Optional[BackSlot]] = field(default_factory=lambda: [None, None])
    energy_total: int = 0
    energy_ready: int = 0
    energy_deck_left: int = 10
    sync_points: int = 0
    overdrive_atk_buff: int = 0
    overdrive_used_turn: int = -1
    swap_used_turn: int = -1
    cross_evo_sync_turn: int = -1
    tri_sync_turn: int = -1
    form_atk_used_turn: int = -1
    nether_sync_turn: int = -1
    taiji_aura_unit: Optional[UnitSlot] = None

    # Per-game telemetry
    drawn_ids: set = field(default_factory=set)
    played_ids: set = field(default_factory=set)
    overdrive_uses: int = 0
    tri_triggers: int = 0
    form_counts: Dict[str, int] = field(default_factory=lambda: defaultdict(int))
    ambush_flips: int = 0
    traps_triggered: int = 0
    guards_used: int = 0
    triggers_activated: int = 0
    synergy_heals: int = 0


class GameEngine:
    def __init__(self, cards_data: dict, rng: random.Random):
        self.rng = rng
        self.cards_by_id = {c["id"]: c for c in cards_data["cards"]}
        self.deck_templates: Dict[str, List[dict]] = {"A": [], "B": [], "C": [], "D": []}
        for c in cards_data["cards"]:
            if c["deck"] == "A":
                self.deck_templates["A"].extend([c] * int(c["qty"]))
            elif c["deck"] == "B":
                self.deck_templates["B"].extend([c] * int(c["qty"]))
        for cid, qty in DECK_C_RECIPE.items():
            self.deck_templates["C"].extend([self.cards_by_id[cid]] * qty)
        for cid, qty in DECK_D_RECIPE.items():
            self.deck_templates["D"].extend([self.cards_by_id[cid]] * qty)
        for dk, tmpl in self.deck_templates.items():
            assert len(tmpl) == 40, f"Deck {dk} has {len(tmpl)} cards, expected 40"

        self.field_card: Optional[dict] = None
        self.turn: int = 0
        self.winner: Optional[int] = None  # 0 = first player, 1 = second player
        self.end_reason: str = ""

    def _make_player(self, name: str, deck_id: str) -> PlayerState:
        deck = list(self.deck_templates[deck_id])
        self.rng.shuffle(deck)
        p = PlayerState(name=name, deck_id=deck_id, deck=deck)
        # Draw 5 with 1 smart Mulligan if no Lv.1 unit
        p.hand = [p.deck.pop() for _ in range(5)]
        has_lv1 = any(c["type"] == "unit" and c["level"] == 1 for c in p.hand)
        if not has_lv1:
            p.deck.extend(p.hand)
            self.rng.shuffle(p.deck)
            p.hand = [p.deck.pop() for _ in range(5)]
        for c in p.hand:
            p.drawn_ids.add(c["id"])
        # 5 face-down shields
        p.shields = [p.deck.pop() for _ in range(5)]
        return p

    def draw_card(self, p: PlayerState, opp_idx: int) -> Optional[dict]:
        if not p.deck:
            self.winner = opp_idx
            self.end_reason = "deck_out"
            return None
        c = p.deck.pop()
        p.hand.append(c)
        p.drawn_ids.add(c["id"])
        return c

    def get_formations(self, p: PlayerState) -> dict:
        """
        Evaluate v2.3a Front Row (L/C/R) formations (face-up units only):
          - wuxing_triad: 3 consecutive Qi-Flow elements
          - pure_yin:     陰 — 陰 — 陰
          - pure_yang:    陽 — 陽 — 陽
          - taiji_duality: adjacent 陰 ↔ 陽
          - taiji_triad:  陰 — 無 — 陽 or 陽 — 無 — 陰 (無 MUST be Front C)
          - neutral_triad: 無 in Front C + non-neutral L & R (陰-無-陰, 陽-無-陽, or different non-neutral != 陰/陽)
        """
        in_syn = set()
        receivers = set()
        taiji_duality = False

        for a, b in ((0, 1), (1, 2)):
            ua, ub = p.front[a], p.front[b]
            if not ua or not ub or ua.face_down or ub.face_down:
                continue
            ea, eb = ua.element, ub.element
            if GENERATES.get(ea) == eb:
                in_syn.add(a)
                in_syn.add(b)
                receivers.add(b)
            elif GENERATES.get(eb) == ea:
                in_syn.add(a)
                in_syn.add(b)
                receivers.add(a)
            if (ea == "yin" and eb == "yang") or (ea == "yang" and eb == "yin"):
                taiji_duality = True

        wuxing_triad = False
        pure_yin = False
        pure_yang = False
        taiji_triad = False
        neutral_triad = False

        if all(u and not u.face_down for u in p.front):
            e0, e1, e2 = p.front[0].element, p.front[1].element, p.front[2].element
            if (GENERATES.get(e0) == e1 and GENERATES.get(e1) == e2) or (
                GENERATES.get(e2) == e1 and GENERATES.get(e1) == e0
            ):
                wuxing_triad = True
            elif e0 == "yin" and e1 == "yin" and e2 == "yin":
                pure_yin = True
            elif e0 == "yang" and e1 == "yang" and e2 == "yang":
                pure_yang = True
            elif e1 == "neutral" and e0 != "neutral" and e2 != "neutral":
                if (e0 == "yin" and e2 == "yang") or (e0 == "yang" and e2 == "yin"):
                    taiji_triad = True
                else:
                    # v2.3c: ANY non-Neutral L & R (including same-element pairs like 水-無-水, 火-無-火)
                    neutral_triad = True

        primary_triad = (
            "wuxing_triad" if wuxing_triad else
            "pure_yin" if pure_yin else
            "pure_yang" if pure_yang else
            "taiji_triad" if taiji_triad else
            "neutral_triad" if neutral_triad else
            None
        )
        return {
            "in_syn": in_syn,
            "receivers": receivers,
            "taiji_duality": taiji_duality,
            "wuxing_triad": wuxing_triad,
            "pure_yin": pure_yin,
            "pure_yang": pure_yang,
            "taiji_triad": taiji_triad,
            "neutral_triad": neutral_triad,
            "primary_triad": primary_triad,
        }

    def get_synergy_info(self, p: PlayerState) -> Tuple[set, set, bool]:
        f = self.get_formations(p)
        return f["in_syn"], f["receivers"], f["wuxing_triad"]

    def unit_current_hp(self, p: PlayerState, lane: int) -> int:
        u = p.front[lane]
        if not u:
            return 0
        bonus_hp = 2 if (lane == 1 and not u.face_down and self.get_formations(p)["taiji_triad"]) else 0
        return max(0, u.max_hp + bonus_hp - u.damage)

    def effective_atk(self, p: PlayerState, lane: int) -> int:
        u = p.front[lane]
        if not u:
            return 0
        base = 1 if u.face_down else int(u.card["atk"])
        atk = base + u.injected_energy + u.temp_atk_bonus + p.overdrive_atk_buff
        f = self.get_formations(p)
        in_syn = f["in_syn"]
        if not u.face_down:
            if lane == 1 and f["taiji_triad"]:
                atk += 1
            if u.card["id"] == "AS-A03" and lane in in_syn:
                atk += 1
            if self.field_card and self.field_card["id"] == "AS-A17":
                if lane in in_syn and u.element in ("wood", "fire", "earth"):
                    atk += 1
        return max(0, atk)

    def add_sync(self, p: PlayerState, amt: int) -> None:
        p.sync_points = min(6, p.sync_points + amt)

    def sync_taiji_aura(self, p: PlayerState) -> None:
        """
        Safely track 太極三才陣 (+1 ATK / +2 HP on center 無 unit).
        When the formation breaks mid-turn, clamp the center unit's surviving HP cleanly
        to its base max HP (floor >= 1 if alive) so losing the +2 HP aura NEVER causes
        negative HP or unintended instant death.
        """
        is_taiji = self.get_formations(p)["taiji_triad"]
        if is_taiji:
            p.taiji_aura_unit = p.front[1]
            return
        if p.taiji_aura_unit is not None:
            prev_u = p.taiji_aura_unit
            if prev_u in p.front:
                cur_before = prev_u.max_hp + 2 - prev_u.damage
                if cur_before > 0:
                    clamped_hp = min(cur_before, prev_u.max_hp)
                    prev_u.damage = max(0, prev_u.max_hp - clamped_hp)
            p.taiji_aura_unit = None

    def destroy_unit(self, p: PlayerState, lane: int) -> None:
        u = p.front[lane]
        if not u:
            return
        p.discard.append(u.card)
        p.discard.extend(u.under_cards)
        # Injected energy returns rested to energy zone (energy_total unchanged, not ready)
        u.injected_energy = 0
        p.front[lane] = None
        if p.taiji_aura_unit is u:
            p.taiji_aura_unit = None
        self.sync_taiji_aura(p)

    def deal_effect_damage(self, target_p: PlayerState, lane: int, dmg: int) -> None:
        u = target_p.front[lane]
        if not u or dmg <= 0:
            return
        u.damage += dmg
        if self.unit_current_hp(target_p, lane) <= 0:
            self.destroy_unit(target_p, lane)

    def trigger_flip_effect(self, p: PlayerState, p_idx: int, opp: PlayerState, lane: int, negated: bool = False) -> None:
        u = p.front[lane]
        if not u or not u.face_down:
            return
        u.face_down = False
        u.flipped_turn = self.turn
        p.ambush_flips += 1
        self.sync_taiji_aura(p)

        # AS-B17 幽冥霧境: 每當任何玩家有潛伏戰靈翻開正面時，該玩家 +1 共鳴分（每回合限 1 次）
        if self.field_card and self.field_card["id"] == "AS-B17" and p.nether_sync_turn != self.turn:
            p.nether_sync_turn = self.turn
            self.add_sync(p, 1)

        # AS-B10 冥夜魔王: 每當己方有潛伏戰靈翻開時，此卡本回合 ATK +2
        for other in p.front:
            if other and not other.face_down and other.card["id"] == "AS-B10":
                other.temp_atk_bonus += 2

        if negated:
            return

        cid = u.card["id"]
        if cid == "AS-A05":  # 太初星童: +1 共鳴分
            self.add_sync(p, 1)
        elif cid == "AS-B01":  # 幽影忍犬: 對手棄1手牌或橫置1直立戰靈
            opp_upright = [i for i, ou in enumerate(opp.front) if ou and not ou.rested]
            if opp_upright and len(opp.hand) <= 2:
                opp.front[opp_upright[0]].rested = True
            elif opp.hand:
                opp.hand.sort(key=lambda c: c.get("cost", 0), reverse=True)
                opp.discard.append(opp.hand.pop())
        elif cid == "AS-B02":  # 夜幕魅貓: 本回合 ATK +2
            u.temp_atk_bonus += 2
        elif cid == "AS-B03":  # 無相人偶: 若後排有蓋覆卡抽 1 張
            if any(b is not None for b in p.back):
                self.draw_card(p, 1 - p_idx)

    def trigger_on_play_or_evo(self, p: PlayerState, p_idx: int, opp: PlayerState, lane: int, is_evo: bool) -> None:
        u = p.front[lane]
        if not u or u.face_down:
            return
        cid = u.card["id"]

        # 【登場】 effects (trigger on both normal summon and evo)
        if cid == "AS-A01":  # 青芽靈狐: 看牌頂3張揀1張木/火/土戰靈入手
            top = [p.deck.pop() for _ in range(min(3, len(p.deck)))]
            picked = None
            for i, c in enumerate(top):
                if c["type"] == "unit" and c["element"] in ("wood", "fire", "earth"):
                    picked = top.pop(i)
                    break
            if picked:
                p.hand.append(picked)
                p.drawn_ids.add(picked["id"])
            for rem in top:
                p.deck.insert(0, rem)
        elif cid == "AS-A09":  # 熾日劍士: 強制翻開對手1隻潛伏暗影（不觸發其潛伏效應）
            for i, ou in enumerate(opp.front):
                if ou and ou.face_down:
                    self.trigger_flip_effect(opp, 1 - p_idx, p, i, negated=True)
                    break
        elif cid == "AS-B05":  # 潮汐水靈: 抽1張再放1張手牌回牌底
            self.draw_card(p, 1 - p_idx)
            if p.hand and self.winner is None:
                p.hand.sort(key=lambda c: c.get("cost", 0), reverse=True)
                p.deck.insert(0, p.hand.pop())
        elif cid == "AS-B08":  # 玄冰法師: 橫置對手1隻直立戰靈
            cands = [i for i, ou in enumerate(opp.front) if ou and not ou.rested]
            if cands:
                cands.sort(key=lambda i: self.effective_atk(opp, i), reverse=True)
                opp.front[cands[0]].rested = True

        # 【進化登場】 effects
        if is_evo:
            if cid == "AS-A06":  # 古樹賢者: 回復己方全場 1 HP
                for ally in p.front:
                    if ally and ally.damage > 0:
                        ally.damage -= 1
            elif cid == "AS-A10":  # 炎煌龍帝: 對對手1隻戰靈造成2傷
                targets = [i for i, ou in enumerate(opp.front) if ou]
                if targets:
                    targets.sort(key=lambda i: (opp.front[i].current_hp <= 2, self.effective_atk(opp, i)), reverse=True)
                    self.deal_effect_damage(opp, targets[0], 2)
            elif cid == "AS-B06":  # 暗月刺客: 可棄後排1蓋覆卡對對手1戰靈造成2傷
                b_idx = next((i for i, b in enumerate(p.back) if b is not None), None)
                targets = [i for i, ou in enumerate(opp.front) if ou]
                if b_idx is not None and targets:
                    p.discard.append(p.back[b_idx].card)
                    p.back[b_idx] = None
                    targets.sort(key=lambda i: (opp.front[i].current_hp <= 2, self.effective_atk(opp, i)), reverse=True)
                    self.deal_effect_damage(opp, targets[0], 2)
            elif cid == "AS-B11" and p.sync_points >= 3:  # 滄海蛟龍: 共鳴3彈回對手1隻Lv.2以下戰靈
                targets = [i for i, ou in enumerate(opp.front) if ou and (ou.face_down or (ou.card["level"] or 9) <= 2)]
                if targets:
                    t = targets[0]
                    ou = opp.front[t]
                    opp.hand.append(ou.card)
                    opp.discard.extend(ou.under_cards)
                    opp.front[t] = None
                    self.sync_taiji_aura(opp)

            # Opponent Trap AS-B16 斷鋼反斬 (v2.3a): 對剛進化戰靈造成 3 傷並抽 1 張牌
            for bi, bs in enumerate(opp.back):
                if bs and bs.card["id"] == "AS-B16" and bs.set_turn < self.turn:
                    opp.played_ids.add(bs.card["id"])
                    opp.traps_triggered += 1
                    opp.discard.append(bs.card)
                    opp.back[bi] = None
                    self.deal_effect_damage(p, lane, 3)
                    self.draw_card(opp, p_idx)
                    break

    def can_evolve(self, base: UnitSlot, evo_card: dict) -> Tuple[bool, bool]:
        """Returns (can_evolve, is_cross_element_wuxing). v2.3a: flipped units may evolve same turn."""
        if base.face_down:
            return False, False
        if base.summoned_turn == self.turn and base.flipped_turn != self.turn:
            return False, False
        if evo_card["type"] != "unit" or evo_card["level"] is None:
            return False, False
        if evo_card["level"] != base.card["level"] + 1:
            return False, False
        b_el, e_el = base.element, evo_card["element"]
        if b_el == e_el:
            return True, False
        if GENERATES.get(b_el) == e_el:
            return True, True
        if base.card["level"] == 1 and b_el == "neutral" and e_el in ("yin", "yang"):
            return True, False
        return False, False

    def score_formation(self, p: PlayerState) -> int:
        f = self.get_formations(p)
        score = len(f["in_syn"]) * 3
        if f["wuxing_triad"]:
            score += 20
        elif f["pure_yin"] or f["pure_yang"]:
            score += 22
        elif f["taiji_triad"]:
            score += 24
        elif f["neutral_triad"]:
            # v2.3b Overheat Limit: neutral bridge only grants Sync while center HP >= 2
            score += 14 if self.unit_current_hp(p, 1) >= 2 else 2
        if f["taiji_duality"]:
            score += 8
        # Slight preference to put healthy neutral units (HP >= 2) in Front C (lane 1)
        if p.front[1] and not p.front[1].face_down and p.front[1].element == "neutral" and self.unit_current_hp(p, 1) >= 2:
            score += 4
        return score

    def optimize_formation(self, p: PlayerState) -> None:
        """Use once-per-turn tactical swap to form 五行三才 / 純陰 / 純陽 / 太極三才 / 無三才."""
        if p.swap_used_turn == self.turn:
            return
        best_score = self.score_formation(p)
        best_swap = None
        for a, b in ((0, 1), (1, 2), (0, 2)):
            if p.front[a] is None and p.front[b] is None:
                continue
            p.front[a], p.front[b] = p.front[b], p.front[a]
            score = self.score_formation(p)
            p.front[a], p.front[b] = p.front[b], p.front[a]
            if score > best_score:
                best_score = score
                best_swap = (a, b)
        if best_swap:
            a, b = best_swap
            p.front[a], p.front[b] = p.front[b], p.front[a]
            p.swap_used_turn = self.turn
            self.sync_taiji_aura(p)

    def break_shield(self, defender: PlayerState, def_idx: int, attacker: PlayerState) -> None:
        if not defender.shields:
            self.winner = 1 - def_idx
            self.end_reason = "direct_attack"
            return
        card = defender.shields.pop()
        defender.drawn_ids.add(card["id"])
        trig = card.get("trigger_zh")
        if trig:
            defender.triggers_activated += 1
            defender.played_ids.add(card["id"])
            cid = card["id"]
            if cid == "AS-A02":  # 直接正面召喚到空戰靈格
                empty = next((i for i, u in enumerate(defender.front) if u is None), None)
                if empty is not None:
                    defender.front[empty] = UnitSlot(card=card, summoned_turn=self.turn)
                    return
            elif cid == "AS-B02":  # 以潛伏狀態放到空戰靈格
                empty = next((i for i, u in enumerate(defender.front) if u is None), None)
                if empty is not None:
                    defender.front[empty] = UnitSlot(card=card, face_down=True, summoned_turn=self.turn)
                    return
            elif cid in ("AS-A14", "AS-B16"):  # 對對手1隻戰靈造成2傷
                targets = [i for i, u in enumerate(attacker.front) if u]
                if targets:
                    targets.sort(key=lambda i: (attacker.front[i].current_hp <= 2, self.effective_atk(attacker, i)), reverse=True)
                    self.deal_effect_damage(attacker, targets[0], 2)
                if card["type"] == "spell":
                    defender.discard.append(card)
                    return
            elif cid in ("AS-A15", "AS-B15"):  # 直接蓋到後排
                b_empty = next((i for i, b in enumerate(defender.back) if b is None), None)
                if b_empty is not None:
                    defender.back[b_empty] = BackSlot(card=card, set_turn=self.turn - 1)
                    return
            elif cid == "AS-A16":  # +2 共鳴分
                self.add_sync(defender, 2)
            elif cid == "AS-B14":  # 強制橫置對手1直立戰靈
                cands = [i for i, u in enumerate(attacker.front) if u and not u.rested]
                if cands:
                    attacker.front[cands[0]].rested = True
                defender.discard.append(card)
                return
        defender.hand.append(card)

    def ai_main_phase(self, p: PlayerState, p_idx: int, opp: PlayerState) -> None:
        # 1. Play Field card if helpful and affordable
        for i, c in enumerate(list(p.hand)):
            if c["type"] == "field" and c["cost"] <= p.energy_ready:
                if not self.field_card or self.field_card["id"] != c["id"]:
                    p.energy_ready -= c["cost"]
                    p.hand.remove(c)
                    if self.field_card:
                        p.discard.append(self.field_card)
                    self.field_card = c
                    p.played_ids.add(c["id"])
                    break

        # 2. Play beneficial Spells (draw / removal / flip ambush)
        for c in list(p.hand):
            if c not in p.hand or c["type"] != "spell" or c["cost"] > p.energy_ready:
                continue
            cid = c["id"]
            if cid == "AS-A13":  # 五行通脈
                p.energy_ready -= c["cost"]
                p.hand.remove(c)
                p.discard.append(c)
                p.played_ids.add(cid)
                in_syn, _, _ = self.get_synergy_info(p)
                if in_syn:
                    self.draw_card(p, 1 - p_idx)
                    self.draw_card(p, 1 - p_idx)
                    if p.hand and self.winner is None:
                        p.hand.sort(key=lambda x: x.get("cost", 0), reverse=True)
                        p.discard.append(p.hand.pop())
                else:
                    self.draw_card(p, 1 - p_idx)
            elif cid == "AS-A14":  # 燎原火彈: 3傷
                targets = [i for i, u in enumerate(opp.front) if u]
                if targets:
                    p.energy_ready -= c["cost"]
                    p.hand.remove(c)
                    p.discard.append(c)
                    p.played_ids.add(cid)
                    targets.sort(key=lambda i: (opp.front[i].current_hp <= 3, self.effective_atk(opp, i)), reverse=True)
                    self.deal_effect_damage(opp, targets[0], 3)
            elif cid == "AS-B13":  # 影遁偷襲: 翻開己方潛伏暗影 ATK+2 & 抽1
                shadows = [i for i, u in enumerate(p.front) if u and u.face_down]
                if shadows:
                    p.energy_ready -= c["cost"]
                    p.hand.remove(c)
                    p.discard.append(c)
                    p.played_ids.add(cid)
                    s = shadows[0]
                    self.trigger_flip_effect(p, p_idx, opp, s)
                    if p.front[s]:
                        p.front[s].temp_atk_bonus += 2
                    self.draw_card(p, 1 - p_idx)
            elif cid == "AS-B14":  # 寒流禁錮: 橫置對手1直立戰靈 + 抽1
                cands = [i for i, u in enumerate(opp.front) if u and not u.rested]
                if cands:
                    p.energy_ready -= c["cost"]
                    p.hand.remove(c)
                    p.discard.append(c)
                    p.played_ids.add(cid)
                    cands.sort(key=lambda i: self.effective_atk(opp, i), reverse=True)
                    opp.front[cands[0]].rested = True
                    self.draw_card(p, 1 - p_idx)
            if self.winner is not None:
                return

        # 2.5 (v2.3a) Free 0-Energy Ambush Flip BEFORE evolution so flipped units can evolve same turn!
        for lane, u in enumerate(p.front):
            if u and u.face_down and u.summoned_turn < self.turn:
                self.trigger_flip_effect(p, p_idx, opp, lane)
                if self.winner is not None:
                    return

        # 3. Evolve units (high priority: heals to full, draws 1, can attack immediately!)
        progressed = True
        while progressed and self.winner is None:
            progressed = False
            best_move = None
            for lane, base in enumerate(p.front):
                if not base:
                    continue
                for c in p.hand:
                    ok, is_cross = self.can_evolve(base, c)
                    if not ok:
                        continue
                    ec = int(c["evo_cost"]) if c["evo_cost"] is not None else int(c["cost"])
                    if ec <= p.energy_ready:
                        score = (c["level"] * 10) + (4 if is_cross else 0) + c["atk"]
                        # Deck D smart evolution: prefer evolving a FLANK Neutral Lv.1 into Yang (AS-A09)
                        # to assemble 太極三才陣 (陰-無-陽) or 太極兩儀陣 (陰↔陽), while keeping Front C Neutral if possible.
                        if p.deck_id == "D" and c["element"] == "yang":
                            if lane in (0, 2):
                                score += 18
                            elif p.front[0] and p.front[2]:
                                score += 8
                            # Bonus if another Neutral exists or already sits in Front C
                            if lane in (0, 2) and p.front[1] and not p.front[1].face_down and p.front[1].element == "neutral":
                                score += 14
                        if best_move is None or score > best_move[0]:
                            best_move = (score, lane, c, ec, is_cross)
            if best_move:
                _, lane, evo_c, ec, is_cross = best_move
                p.energy_ready -= ec
                p.hand.remove(evo_c)
                p.played_ids.add(evo_c["id"])
                base = p.front[lane]
                under = base.under_cards + [base.card]
                p.front[lane] = UnitSlot(
                    card=evo_c,
                    face_down=False,
                    rested=base.rested,
                    summoned_turn=base.summoned_turn,  # can attack immediately
                    damage=0,  # full heal
                    injected_energy=base.injected_energy,
                    evolved=True,
                    under_cards=under,
                )
                self.sync_taiji_aura(p)
                self.draw_card(p, 1 - p_idx)  # 【進化獎賞】
                if is_cross and p.cross_evo_sync_turn != self.turn:
                    p.cross_evo_sync_turn = self.turn
                    self.add_sync(p, 1)
                self.trigger_on_play_or_evo(p, p_idx, opp, lane, is_evo=True)
                progressed = True

        if self.winner is not None:
            return

        # 4. (v2.3a) Free 0-Energy Ambush flip already executed before Evolve.

        # 5. Summon units on-curve into optimal empty front lanes (Neutral -> Front C for 無三才)
        for _ in range(3):
            empty_lanes = [i for i, u in enumerate(p.front) if u is None]
            if not empty_lanes:
                break
            ambush_cands = [
                c for c in p.hand
                if c["type"] == "unit" and c["level"] == 1 and "潛伏效應" in c.get("keywords", [])
            ]
            if ambush_cands and p.energy_ready >= 1 and (p.deck_id in ("B", "D") or p.energy_ready == 1):
                # Prefer neutral ambush unit (AS-B03 / AS-A05) in Front C if open, or on a flank if Deck D holds Yang evo
                ambush_cands.sort(key=lambda x: (x["element"] == "neutral" and 1 in empty_lanes), reverse=True)
                c = ambush_cands[0]
                has_yang_in_hand = any(h["element"] == "yang" and h["level"] == 2 for h in p.hand)
                if c["element"] == "neutral":
                    if 1 in empty_lanes:
                        chosen_lane = 1
                    else:
                        chosen_lane = 2 if (has_yang_in_hand and 2 in empty_lanes) else empty_lanes[0]
                else:
                    chosen_lane = 0 if 0 in empty_lanes else (2 if 2 in empty_lanes else empty_lanes[0])
                p.energy_ready -= 1
                p.hand.remove(c)
                p.played_ids.add(c["id"])
                p.front[chosen_lane] = UnitSlot(card=c, face_down=True, summoned_turn=self.turn)
                self.sync_taiji_aura(p)
                continue

            playable_units = [c for c in p.hand if c["type"] == "unit" and c["cost"] <= p.energy_ready]
            if not playable_units:
                break
            playable_units.sort(key=lambda c: (c["cost"], c["atk"] + c["hp"]), reverse=True)
            c = playable_units[0]
            # Evaluate best lane for this unit (Neutral -> Front C, otherwise maximize formation score)
            best_lane = empty_lanes[0]
            best_sc = -999
            for lane in empty_lanes:
                p.front[lane] = UnitSlot(card=c, face_down=False, summoned_turn=self.turn)
                sc = self.score_formation(p)
                p.front[lane] = None
                if sc > best_sc:
                    best_sc = sc
                    best_lane = lane
            p.energy_ready -= c["cost"]
            p.hand.remove(c)
            p.played_ids.add(c["id"])
            p.front[best_lane] = UnitSlot(card=c, face_down=False, summoned_turn=self.turn)
            self.sync_taiji_aura(p)
            self.trigger_on_play_or_evo(p, p_idx, opp, best_lane, is_evo=False)
            if self.winner is not None:
                return

        # 6. Set back-row Traps (free!) or 1 bluff card if Deck B
        for c in list(p.hand):
            if c["type"] == "trap":
                bi = next((i for i, b in enumerate(p.back) if b is None), None)
                if bi is not None:
                    p.hand.remove(c)
                    p.back[bi] = BackSlot(card=c, set_turn=self.turn)

        # 7. Optimize front-row formation via free Tactical Swap
        self.optimize_formation(p)

        # 8. Overdrive (裂界超頻, 4 Sync Points, once/turn)
        if p.sync_points >= 4 and p.overdrive_used_turn != self.turn:
            attackers = [
                i for i, u in enumerate(p.front)
                if u and not u.rested and (u.summoned_turn < self.turn or u.has_keyword("速攻"))
            ]
            damaged_units = [u for u in p.front if u and u.damage >= 2]
            if len(attackers) >= 2 and not (self.turn == 1 and p_idx == 0):
                p.sync_points -= 4
                p.overdrive_used_turn = self.turn
                p.overdrive_atk_buff += 1
                p.overdrive_uses += 1
            elif damaged_units:
                p.sync_points -= 4
                p.overdrive_used_turn = self.turn
                damaged_units[0].damage = max(0, damaged_units[0].damage - 2)
                p.overdrive_uses += 1
            elif len(p.hand) <= 2:
                p.sync_points -= 4
                p.overdrive_used_turn = self.turn
                self.draw_card(p, 1 - p_idx)
                p.energy_ready = min(p.energy_total, p.energy_ready + 1)
                p.overdrive_uses += 1

        # 9. Energy Injection (inject leftover ready energy under attacking units, max 3/unit)
        if not (self.turn == 1 and p_idx == 0) and p.energy_ready > 0:
            attackers = [
                i for i, u in enumerate(p.front)
                if u and not u.rested and (u.summoned_turn < self.turn or u.has_keyword("速攻"))
            ]
            attackers.sort(key=lambda i: (p.front[i].has_keyword("貫穿"), self.effective_atk(p, i)), reverse=True)
            for lane in attackers:
                u = p.front[lane]
                while p.energy_ready > 0 and u.injected_energy < 3:
                    p.energy_ready -= 1
                    u.injected_energy += 1

    def ai_battle_phase(self, p: PlayerState, p_idx: int, opp: PlayerState) -> None:
        if self.turn == 1 and p_idx == 0:
            return  # First player cannot attack on Turn 1

        for lane in range(3):
            if self.winner is not None:
                return
            u = p.front[lane]
            if not u or u.rested:
                continue
            if u.summoned_turn == self.turn and not u.has_keyword("速攻"):
                continue

            # Step 1: Declare attack & resolve v2.3b Formation Sync/ATK bonuses
            u.rested = True
            f = self.get_formations(p)
            triad_kind = f["primary_triad"]
            # v2.3b Overheat Limit: 無三才 requires center 無 unit HP >= 2 to grant +1 Sync
            triad_can_sync = triad_kind is not None and (
                triad_kind != "neutral_triad" or self.unit_current_hp(p, 1) >= 2
            )
            if triad_can_sync and p.tri_sync_turn != self.turn:
                p.tri_sync_turn = self.turn
                p.tri_triggers += 1
                p.form_counts[triad_kind] += 1
                self.add_sync(p, 1)
            if f["taiji_duality"] and p.form_counts["taiji_duality"] == 0:
                p.form_counts["taiji_duality"] += 1

            # Formation once-per-turn attack ATK bonus
            form_atk_bonus = 0
            if p.form_atk_used_turn != self.turn:
                if f["pure_yin"] and ((not u.face_down and u.element == "yin") or u.flipped_turn == self.turn):
                    form_atk_bonus = 1
                    p.form_atk_used_turn = self.turn
                elif f["pure_yang"] and (not u.face_down and u.element == "yang"):
                    form_atk_bonus = 2
                    p.form_atk_used_turn = self.turn
                elif f["taiji_duality"] and (not u.face_down and u.element in ("yin", "yang")):
                    form_atk_bonus = 1
                    p.form_atk_used_turn = self.turn

            # Forced to attack Guard unit if opponent has one
            guard_lanes = [i for i, ou in enumerate(opp.front) if ou and ou.has_keyword("守護")]
            target_lane: Optional[int] = None
            if guard_lanes:
                target_lane = guard_lanes[0]
            else:
                # Attack rested opponent unit if favorable kill, else attack Shields
                rested_opp = [i for i, ou in enumerate(opp.front) if ou and ou.rested]
                my_atk = self.effective_atk(p, lane)
                killable = [i for i in rested_opp if self.unit_current_hp(opp, i) <= my_atk]
                if killable and len(opp.shields) > 1:
                    killable.sort(key=lambda i: self.effective_atk(opp, i), reverse=True)
                    target_lane = killable[0]
                else:
                    target_lane = None  # Target Shields / direct attack

            # Step 2: Reveal ambush attacker & optional defender intercept
            if u.face_down:
                self.trigger_flip_effect(p, p_idx, opp, lane)

            if target_lane is None and len(opp.shields) <= 2:
                # Defender intercepts with an upright unit to save shields/game
                interceptors = [i for i, ou in enumerate(opp.front) if ou and not ou.rested]
                if interceptors:
                    interceptors.sort(key=lambda i: (opp.front[i].current_hp, -self.effective_atk(opp, i)), reverse=True)
                    target_lane = interceptors[0]
                    opp.front[target_lane].rested = True
                    opp_f = self.get_formations(opp)
                    opp_triad = opp_f["primary_triad"]
                    opp_can_sync = opp_triad is not None and (
                        opp_triad != "neutral_triad" or self.unit_current_hp(opp, 1) >= 2
                    )
                    if opp_can_sync and opp.tri_sync_turn != self.turn:
                        opp.tri_sync_turn = self.turn
                        opp.tri_triggers += 1
                        opp.form_counts[opp_triad] += 1
                        self.add_sync(opp, 1)

            if target_lane is not None and opp.front[target_lane] and opp.front[target_lane].face_down:
                self.trigger_flip_effect(opp, 1 - p_idx, p, target_lane)

            # Step 3: Reaction window (Defender Traps & Guard)
            dmg_reduction = 0
            # Check defender traps
            for bi, bs in enumerate(opp.back):
                if not bs or bs.set_turn >= self.turn:
                    continue
                tid = bs.card["id"]
                if tid == "AS-A15" and target_lane is not None:  # 荊棘反噬: 受傷-2, 攻擊方受1傷
                    opp.played_ids.add(tid)
                    opp.traps_triggered += 1
                    opp.discard.append(bs.card)
                    opp.back[bi] = None
                    dmg_reduction += 2
                    self.deal_effect_damage(p, lane, 1)
                    break
                elif tid == "AS-A16":  # 大地壁壘: 受傷-1, 直立1橫置戰靈
                    opp.played_ids.add(tid)
                    opp.traps_triggered += 1
                    opp.discard.append(bs.card)
                    opp.back[bi] = None
                    dmg_reduction += 1
                    r_ally = next((i for i, ou in enumerate(opp.front) if ou and ou.rested), None)
                    if r_ally is not None:
                        opp.front[r_ally].rested = False
                    break
                elif tid == "AS-B15" and target_lane is None:  # 鏡花水月 (v2.3b): 改目標 + 傷害 -2 + 抽 1 張牌
                    allies = [i for i, ou in enumerate(opp.front) if ou]
                    if allies:
                        opp.played_ids.add(tid)
                        opp.traps_triggered += 1
                        opp.discard.append(bs.card)
                        opp.back[bi] = None
                        target_lane = allies[0]
                        dmg_reduction += 2
                        if opp.front[target_lane].face_down:
                            self.trigger_flip_effect(opp, 1 - p_idx, p, target_lane)
                        self.draw_card(opp, p_idx)
                        break

            if p.front[lane] is None:
                continue  # Attacker died to Briar Backlash

            # Defender Guard from hand (unless AS-A12 共鳴4 forbids Guard)
            forbid_guard = (u.card["id"] == "AS-A12" and p.sync_points >= 4)
            if target_lane is not None and not forbid_guard and opp.front[target_lane]:
                guard_cards = [c for c in opp.hand if c.get("guard", 0) > 0]
                if guard_cards:
                    my_raw = self.effective_atk(p, lane)
                    def_hp = self.unit_current_hp(opp, target_lane)
                    # Use guard if it saves the defender unit
                    guard_cards.sort(key=lambda c: c["guard"], reverse=True)
                    best_g = guard_cards[0]
                    if my_raw - dmg_reduction >= def_hp and my_raw - dmg_reduction - best_g["guard"] < def_hp:
                        opp.hand.remove(best_g)
                        opp.discard.append(best_g)
                        dmg_reduction += best_g["guard"]
                        opp.guards_used += 1

            # Step 4: Element counter (4a), Sync X check (4b), Damage & Shields (4c)
            if target_lane is None or opp.front[target_lane] is None:
                self.break_shield(opp, 1 - p_idx, p)
                continue

            du = opp.front[target_lane]
            atk_el, def_el = u.element, du.element
            atk_val = self.effective_atk(p, lane) + form_atk_bonus
            def_val = self.effective_atk(opp, target_lane)

            # AS-B17 幽冥霧境 (v2.3a): 己方陰屬性戰靈或本回合翻開的戰靈攻擊時 ATK +1
            if self.field_card and self.field_card["id"] == "AS-B17":
                if (not u.face_down and u.element == "yin") or (u.flipped_turn == self.turn):
                    atk_val += 1
            # AS-B12 破甲銀龍: 攻擊守護戰靈時 ATK +2
            if u.card["id"] == "AS-B12" and du.has_keyword("守護"):
                atk_val += 2
            # AS-A08 熔岩巨像: 相生時被攻擊反擊 +1
            opp_syn, _, _ = self.get_synergy_info(opp)
            if du.card["id"] == "AS-A08" and target_lane in opp_syn:
                def_val += 1

            # 4a: Element counters
            if (atk_el == "yang" and def_el == "yin") or (atk_el == "yin" and def_el == "yang"):
                atk_val += 2
                self.add_sync(p, 1)
            elif COUNTERS.get(atk_el) == def_el:
                atk_val += 1
                self.add_sync(p, 1)
            elif COUNTERS.get(def_el) == atk_el:
                dmg_reduction += 1
                self.add_sync(opp, 1)

            # 4b: Sync X check
            has_pierce = u.has_keyword("貫穿") or (u.card["id"] == "AS-A07" and p.sync_points >= 2)

            # 4c: Simultaneous damage
            final_dmg_to_def = max(0, atk_val - dmg_reduction)
            def_hp_before = self.unit_current_hp(opp, target_lane)
            du.damage += final_dmg_to_def
            u.damage += def_val

            def_died = self.unit_current_hp(opp, target_lane) <= 0
            atk_died = self.unit_current_hp(p, lane) <= 0
            if def_died:
                self.destroy_unit(opp, target_lane)
            if atk_died:
                self.destroy_unit(p, lane)

            if def_died and has_pierce and final_dmg_to_def > def_hp_before:
                self.break_shield(opp, 1 - p_idx, p)

    def play_game(self, deck_first: str, deck_second: str) -> dict:
        players = [
            self._make_player("P1", deck_first),
            self._make_player("P2", deck_second),
        ]

        for turn in range(1, MAX_TURNS + 1):
            self.turn = turn
            for p_idx in (0, 1):
                if self.winner is not None:
                    break
                p = players[p_idx]
                opp = players[1 - p_idx]

                # Phase 1: Recharge & Flow
                for u in p.front:
                    if u:
                        u.rested = False
                        u.injected_energy = 0
                        u.temp_atk_bonus = 0
                p.overdrive_atk_buff = 0

                # Qi-Flow synergy healing (v2.3a cap: at most 1 eligible damaged receiver heals +1 HP/turn)
                _, receivers, _ = self.get_synergy_info(p)
                damaged_receivers = [
                    lane for lane in receivers
                    if p.front[lane] and p.front[lane].damage > 0
                ]
                if damaged_receivers:
                    damaged_receivers.sort(
                        key=lambda i: (p.front[i].card["level"] or 0, p.front[i].damage),
                        reverse=True,
                    )
                    p.front[damaged_receivers[0]].damage -= 1
                    p.synergy_heals += 1

                # AS-A11 玄岳神將: 共鳴3充能額外回1HP並令木/火戰靈ATK+1
                for u in p.front:
                    if u and not u.face_down and u.card["id"] == "AS-A11" and p.sync_points >= 3:
                        if u.damage > 0:
                            u.damage -= 1
                        for ally in p.front:
                            if ally and not ally.face_down and ally.element in ("wood", "fire"):
                                ally.temp_atk_bonus += 1

                # Draw & Energy
                if turn == 1 and p_idx == 0:
                    gain = min(1, p.energy_deck_left)
                else:
                    self.draw_card(p, 1 - p_idx)
                    if self.winner is not None:
                        break
                    gain = min(2, p.energy_deck_left)

                p.energy_deck_left -= gain
                p.energy_total = min(10, p.energy_total + gain)
                p.energy_ready = p.energy_total

                # Phase 2: Main
                self.ai_main_phase(p, p_idx, opp)
                if self.winner is not None:
                    break

                # Phase 3: Battle
                self.ai_battle_phase(p, p_idx, opp)
                if self.winner is not None:
                    break

                # Phase 4: End (v2.3a 無三才 Backlash: ONLY center 無 unit loses 1 HP, floored at 1 HP)
                end_f = self.get_formations(p)
                if end_f["neutral_triad"] and p.front[1] and not p.front[1].face_down:
                    if self.unit_current_hp(p, 1) > 1:
                        p.front[1].damage += 1

                # Discard down to 7
                while len(p.hand) > 7:
                    p.hand.sort(key=lambda c: c.get("cost", 0), reverse=True)
                    p.discard.append(p.hand.pop())

            if self.winner is not None:
                break

        timeout = self.winner is None
        if timeout:
            # Tiebreak for telemetry (flagged as >25 turn timeout)
            s0, s1 = len(players[0].shields), len(players[1].shields)
            self.winner = 0 if s0 >= s1 else 1
            self.end_reason = "timeout_25"

        return {
            "winner": self.winner,
            "winner_deck": players[self.winner].deck_id,
            "turns": self.turn,
            "timeout": timeout,
            "end_reason": self.end_reason,
            "players": players,
        }


def run_suite(cards_data: dict, seed: int = 42) -> dict:
    rng = random.Random(seed)
    t0 = time.perf_counter()

    matchups = [
        ("A_first_vs_B", "A", "B", 1000),
        ("B_first_vs_A", "B", "A", 1000),
        ("A_mirror", "A", "A", 250),
        ("B_mirror", "B", "B", 250),
    ]

    summary = {}
    card_stats = defaultdict(lambda: {"drawn": 0, "drawn_wins": 0, "played": 0, "played_wins": 0, "games_in_deck": 0})
    mech = defaultdict(int)
    mech_win = defaultdict(int)
    total_games = 0
    timeouts = 0

    for label, d1, d2, n in matchups:
        p1_wins = 0
        deck_a_wins = 0
        turns_sum = 0
        local_timeouts = 0

        for _ in range(n):
            eng = GameEngine(cards_data, rng)
            res = eng.play_game(d1, d2)
            total_games += 1
            turns_sum += res["turns"]
            if res["timeout"]:
                timeouts += 1
                local_timeouts += 1
            if res["winner"] == 0:
                p1_wins += 1
            if res["winner_deck"] == "A":
                deck_a_wins += 1

            # Collect per-card and mechanic telemetry on A vs B games
            if d1 != d2:
                for pi, p in enumerate(res["players"]):
                    won = (res["winner"] == pi)
                    deck_cards = {c["id"] for c in cards_data["cards"] if c["deck"] == p.deck_id}
                    for cid in deck_cards:
                        card_stats[cid]["games_in_deck"] += 1
                    for cid in p.drawn_ids:
                        card_stats[cid]["drawn"] += 1
                        if won:
                            card_stats[cid]["drawn_wins"] += 1
                    for cid in p.played_ids:
                        card_stats[cid]["played"] += 1
                        if won:
                            card_stats[cid]["played_wins"] += 1

                    if p.overdrive_uses > 0:
                        mech["overdrive_games"] += 1
                        if won:
                            mech_win["overdrive_games"] += 1
                    for fk in ("wuxing_triad", "pure_yin", "pure_yang", "taiji_duality", "taiji_triad", "neutral_triad"):
                        if p.form_counts[fk] > 0:
                            mech[fk] += 1
                            if won:
                                mech_win[fk] += 1
                    if p.tri_triggers > 0:
                        mech["tri_games"] += 1
                        if won:
                            mech_win["tri_games"] += 1
                    if p.ambush_flips > 0:
                        mech["ambush_games"] += 1
                        if won:
                            mech_win["ambush_games"] += 1
                    if p.traps_triggered > 0:
                        mech["trap_games"] += 1
                        if won:
                            mech_win["trap_games"] += 1
                    if p.guards_used > 0:
                        mech["guard_games"] += 1
                        if won:
                            mech_win["guard_games"] += 1
                    if p.triggers_activated > 0:
                        mech["trigger_games"] += 1
                        if won:
                            mech_win["trigger_games"] += 1
                    mech["total_player_games"] += 1

        summary[label] = {
            "n": n,
            "p1_wins": p1_wins,
            "p1_wr": p1_wins / n * 100.0,
            "deck_a_wins": deck_a_wins,
            "avg_turns": turns_sum / n,
            "timeouts": local_timeouts,
        }

    elapsed = time.perf_counter() - t0
    return {
        "elapsed": elapsed,
        "total_games": total_games,
        "timeouts": timeouts,
        "summary": summary,
        "card_stats": card_stats,
        "mech": mech,
        "mech_win": mech_win,
    }


def write_report(cards_data: dict, res: dict) -> str:
    s = res["summary"]
    ab_total = s["A_first_vs_B"]["n"] + s["B_first_vs_A"]["n"]
    p1_wins_ab = s["A_first_vs_B"]["p1_wins"] + s["B_first_vs_A"]["p1_wins"]
    p1_wr_ab = p1_wins_ab / ab_total * 100.0
    p2_wr_ab = 100.0 - p1_wr_ab

    a_wins_ab = s["A_first_vs_B"]["deck_a_wins"] + s["B_first_vs_A"]["deck_a_wins"]
    a_wr_ab = a_wins_ab / ab_total * 100.0
    b_wr_ab = 100.0 - a_wr_ab
    avg_turns_ab = (s["A_first_vs_B"]["avg_turns"] + s["B_first_vs_A"]["avg_turns"]) / 2.0

    mirror_p1_wr = (s["A_mirror"]["p1_wins"] + s["B_mirror"]["p1_wins"]) / (s["A_mirror"]["n"] + s["B_mirror"]["n"]) * 100.0
    skew_flag = "⚠️ **警告：先後手偏差超過 54% / 46% 警戒線！**" if (p1_wr_ab > 54.0 or p1_wr_ab < 46.0) else "✅ 正常範圍內（46%–54%）"
    deck_flag = "⚠️ **警告：兩副牌組勝率差距顯著！**" if abs(a_wr_ab - 50.0) > 6.0 else "✅ 牌組平衡良好"

    # Per-card table
    rows = []
    overpowered = []
    underpowered = []
    rarely_played = []

    for c in cards_data["cards"]:
        cid = c["id"]
        st = res["card_stats"][cid]
        if c["deck"] == "shared":
            rows.append(f"| `{cid}` | {c['name_zh']} | 共用 | 能量 | — | — | — | 資源卡（每局必用） |")
            continue
        gid = max(1, st["games_in_deck"])
        play_rate = st["played"] / gid * 100.0
        drawn_wr = (st["drawn_wins"] / st["drawn"] * 100.0) if st["drawn"] else 0.0
        played_wr = (st["played_wins"] / st["played"] * 100.0) if st["played"] else 0.0

        flags = []
        if st["played"] >= 40 and played_wr > 58.0:
            flags.append("🔴 過強 (>58%)")
            overpowered.append((cid, c["name_zh"], c["deck"], played_wr, play_rate))
        elif st["played"] >= 40 and played_wr < 42.0:
            flags.append("🔵 偏弱 (<42%)")
            underpowered.append((cid, c["name_zh"], c["deck"], played_wr, play_rate))
        if play_rate < 12.0:
            flags.append("⚪ 極少打出 (<12%)")
            rarely_played.append((cid, c["name_zh"], c["deck"], played_wr, play_rate))

        flag_str = " / ".join(flags) if flags else "正常"
        rows.append(
            f"| `{cid}` | {c['name_zh']} | {c['deck']} | {c['type']} | "
            f"{play_rate:.1f}% | {drawn_wr:.1f}% | {played_wr:.1f}% | {flag_str} |"
        )

    tot_pg = max(1, res["mech"]["total_player_games"])
    def m_line(key: str, label: str) -> str:
        cnt = res["mech"][key]
        rate = cnt / tot_pg * 100.0
        wr = (res["mech_win"][key] / cnt * 100.0) if cnt else 0.0
        return f"| {label} | {cnt} / {tot_pg} ({rate:.1f}%) | **{wr:.1f}%** |"

    md = f"""# 《裂界共鳴》（Aether Sync）v2.3b 自動化平衡性模擬報告

> 模擬腳本：`tools/balance_sim.py`｜執行場次：**{res['total_games']:,} 場**（耗時 `{res['elapsed']:.2f}s`）｜逾時（>25 回合）或死鎖：**{res['timeouts']} 場**

---

## 0. v2.2 → v2.3a → v2.3b 平衡演進對比

| 指標 | v2.2 基線 | v2.3a | v2.3b（本次） | v2.3a → v2.3b 變化 |
| :--- | :---: | :---: | :---: | :---: |
| **先手勝率（A vs B 2,000 場）** | 48.6% | 48.6% | **{p1_wr_ab:.1f}%** | {p1_wr_ab - 48.6:+.1f}% |
| **後手勝率（A vs B 2,000 場）** | 51.4% | 51.4% | **{p2_wr_ab:.1f}%** | {p2_wr_ab - 51.4:+.1f}% |
| **Deck A（五行強攻）勝率** | 78.0% | 55.1% | **{a_wr_ab:.1f}%** | **{a_wr_ab - 55.1:+.1f}%** |
| **Deck B（陰影控場）勝率** | 22.0% | 44.9% | **{b_wr_ab:.1f}%** | **{b_wr_ab - 44.9:+.1f}%** |
| **平均分出勝負回合數** | 9.87 回合 | 10.30 回合 | **{avg_turns_ab:.2f} 回合** | {avg_turns_ab - 10.30:+.2f} |
| **鏡像對局先手勝率（500 場）** | 54.0% | 50.2% | **{mirror_p1_wr:.1f}%** | {mirror_p1_wr - 50.2:+.1f}% |

---

## 1. 核心總覽（先後手 & 牌組勝率）

| 指標 | 數值 | 判定 |
| :--- | :---: | :--- |
| **先手勝率（A vs B 綜合 2,000 場）** | **{p1_wr_ab:.1f}%**（後手 **{p2_wr_ab:.1f}%**） | {skew_flag} |
| **鏡像對局先手勝率（500 場）** | **{mirror_p1_wr:.1f}%** | 純先後手結構基準 |
| **Deck A（五行強攻）總勝率** | **{a_wr_ab:.1f}%**（{a_wins_ab} / {ab_total}） | {deck_flag} |
| **Deck B（陰影控場）總勝率** | **{b_wr_ab:.1f}%**（{ab_total - a_wins_ab} / {ab_total}） | — |
| **平均分出勝負回合數** | **{avg_turns_ab:.2f} 回合** | 目標約 6–10 回合（10–15 分鐘） |
| **無限迴圈 / 超過 25 回合** | **{res['timeouts']} 場** | {'✅ 無死鎖' if res['timeouts'] == 0 else '⚠️ 需檢查長盤局'} |

### 對局分組明細
- **Deck A 先手 vs Deck B 後手（1,000 場）：** Deck A 勝率 **{s['A_first_vs_B']['p1_wr']:.1f}%**｜平均 **{s['A_first_vs_B']['avg_turns']:.2f}** 回合
- **Deck B 先手 vs Deck A 後手（1,000 場）：** Deck B 勝率 **{s['B_first_vs_A']['p1_wr']:.1f}%**｜平均 **{s['B_first_vs_A']['avg_turns']:.2f}** 回合
- **Deck A 鏡像（250 場）：** 先手勝率 **{s['A_mirror']['p1_wr']:.1f}%**｜平均 **{s['A_mirror']['avg_turns']:.2f}** 回合
- **Deck B 鏡像（250 場）：** 先手勝率 **{s['B_mirror']['p1_wr']:.1f}%**｜平均 **{s['B_mirror']['avg_turns']:.2f}** 回合

---

## 2. 核心機制影響力（A vs B 2,000 場 / 4,000 玩家人次）

| 機制 | 觸發場次佔比 | 觸發該機制玩家之勝率 |
| :--- | :---: | :---: |
{m_line('overdrive_games', '⚡ 裂界超頻（4 共鳴）')}
{m_line('wuxing_triad', '✨ 五行三才陣（3 格連生）')}
{m_line('pure_yin', '🌑 純陰陣（陰-陰-陰）')}
{m_line('pure_yang', '☀️ 純陽陣（陽-陽-陽）')}
{m_line('taiji_duality', '☯️ 太極兩儀陣（陰↔陽）')}
{m_line('taiji_triad', '☯️ 太極三才陣（陰-無-陽）')}
{m_line('neutral_triad', '🌉 無三才（中軍無橋接＋反噬）')}
{m_line('ambush_games', '👁 潛伏暗影翻開（Ambush）')}
{m_line('trap_games', '🪤 後排陷阱觸發（Traps）')}
{m_line('guard_games', '🛡️ 手牌急防（Guard）')}
{m_line('trigger_games', '⚡ 護盾逆轉（Trigger）')}

---

## 3. 全 35 張卡牌遙測數據（Per-Card Telemetry）

| 卡號 | 卡名 | 牌組 | 類型 | 打出率 | 抽到勝率 | 打出勝率 | 異常標記 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
{chr(10).join(rows)}

---

## 4. 具體平衡調整建議（待您審閱批准後才改 `data/cards.json`）

### (A) 核心規則微調建議
"""
    if p1_wr_ab < 46.0:
        md += (
            f"1. **後手優勢過大（先手僅 {p1_wr_ab:.1f}% vs 後手 {p2_wr_ab:.1f}%）：**\n"
            "   - 現行規則「先手第 1 回合不抽牌、僅 1 能量、不可攻擊」對先手懲罰偏重，而後手第 1 回合即有 6 張手牌 + 2 能量 + 可攻擊。\n"
            "   - **建議調整：** 允許先手第 1 回合 **正常抽 1 張牌**（仍維持 1 能量且第 1 回合不可攻擊），或改為後手第 1 回合亦不可攻擊護盾，將先後手勝率拉回 48%–52%。\n"
        )
    elif p1_wr_ab > 54.0:
        md += (
            f"1. **先手優勢過大（先手 {p1_wr_ab:.1f}% vs 後手 {p2_wr_ab:.1f}%）：**\n"
            "   - **建議調整：** 給予後手玩家開場額外 **+1 共鳴分** 或第 1 回合 1 次免費「戰術換陣／濾牌」補償。\n"
        )
    else:
        md += f"1. **先後手節奏健康（先手 {p1_wr_ab:.1f}%）：** 維持現行先手第 1 回合限制即可。\n"

    if abs(a_wr_ab - 50.0) > 6.0:
        stronger = "Deck A（五行強攻）" if a_wr_ab > 50 else "Deck B（陰影控場）"
        weaker = "Deck B（陰影控場）" if a_wr_ab > 50 else "Deck A（五行強攻）"
        md += (
            f"2. **牌組強度差距（Deck A {a_wr_ab:.1f}% vs Deck B {b_wr_ab:.1f}%）：**\n"
            f"   - 目前 **{stronger}** 明顯領先 **{weaker}**，建議透過下方個別卡牌數值微調平衡中後期節奏。\n"
        )
    else:
        md += f"2. **兩副預設牌組強度接近（Deck A {a_wr_ab:.1f}% vs Deck B {b_wr_ab:.1f}%）：** 無需大幅改動整體骨架。\n"

    md += "\n### (B) 個別卡牌數值／費用／效果調整建議\n"
    if overpowered:
        md += "- **過強異常卡（打出勝率 > 58%）：**\n"
        for cid, name, dk, pwr, pr in sorted(overpowered, key=lambda x: -x[3])[:8]:
            md += f"  - `{cid}` **{name}**（Deck {dk}｜打出勝率 **{pwr:.1f}%**，打出率 {pr:.1f}%）：建議微調費用 +1 或 ATK/HP -1（或提高共鳴觸發門檻）。\n"
    else:
        md += "- 本次模擬無明顯超標（>58%）的單卡。\n"

    if underpowered:
        md += "- **偏弱異常卡（打出勝率 < 42%）：**\n"
        for cid, name, dk, pwr, pr in sorted(underpowered, key=lambda x: x[3])[:8]:
            md += f"  - `{cid}` **{name}**（Deck {dk}｜打出勝率 **{pwr:.1f}%**，打出率 {pr:.1f}%）：建議強化體質（+1 HP 或 +1 ATK）或降低進化費/費用 1 點。\n"
    else:
        md += "- 本次模擬無明顯過弱（<42%）的高頻卡。\n"

    if rarely_played:
        md += "- **低出場率／偏卡手卡（打出率 < 12%）：**\n"
        for cid, name, dk, pwr, pr in sorted(rarely_played, key=lambda x: x[4])[:8]:
            md += f"  - `{cid}` **{name}**（Deck {dk}｜打出率 **{pr:.1f}%**）：觸發條件偏窄或費用偏高，建議放寬發動時機或附加「抽 1 張」保底收益。\n"

    REPORT_PATH.write_text(md, encoding="utf-8")
    return md


def verify_taiji_aura_edge_case(cards_data: dict) -> None:
    """Unit test: breaking 太極三才陣 mid-turn clamps center 無 HP cleanly without instant death."""
    eng = GameEngine(cards_data, random.Random(1))
    p = eng._make_player("Test", "D")
    p.front = [
        UnitSlot(card=eng.cards_by_id["AS-B01"], face_down=False),  # Yin
        UnitSlot(card=eng.cards_by_id["AS-B03"], face_down=False),  # Neutral (base HP 3)
        UnitSlot(card=eng.cards_by_id["AS-A09"], face_down=False),  # Yang
    ]
    eng.sync_taiji_aura(p)
    assert eng.get_formations(p)["taiji_triad"] is True
    assert eng.unit_current_hp(p, 1) == 5, "Center 無 should have 3 + 2 = 5 HP in Taiji Triad"
    assert eng.effective_atk(p, 1) == 3, "Center 無 should have 2 + 1 = 3 ATK in Taiji Triad"

    # Center takes 3 damage (alive at 2/5 HP), then left Yin flank dies -> aura breaks mid-turn
    eng.deal_effect_damage(p, 1, 3)
    assert eng.unit_current_hp(p, 1) == 2
    eng.destroy_unit(p, 0)
    assert eng.get_formations(p)["taiji_triad"] is False
    assert p.front[1] is not None, "Center 無 must NOT die when Taiji aura fades!"
    assert eng.unit_current_hp(p, 1) == 2, f"Expected clamped HP 2/3, got {eng.unit_current_hp(p, 1)}"

    # Full-HP center (5/5) loses aura -> cleanly clamped to base max HP (3/3)
    p.front = [
        UnitSlot(card=eng.cards_by_id["AS-B01"], face_down=False),
        UnitSlot(card=eng.cards_by_id["AS-B03"], face_down=False),
        UnitSlot(card=eng.cards_by_id["AS-A09"], face_down=False),
    ]
    eng.sync_taiji_aura(p)
    eng.destroy_unit(p, 2)
    assert eng.unit_current_hp(p, 1) == 3
    assert p.front[1].damage == 0


def run_cd_suite(cards_data: dict, seed: int = 2027) -> dict:
    verify_taiji_aura_edge_case(cards_data)
    rng = random.Random(seed)
    t0 = time.perf_counter()

    # Main 2,000g C vs D + 4-Deck Cross-Matchup (400g each pair, 200/200)
    cd_card_stats = defaultdict(lambda: {"drawn": 0, "drawn_wins": 0, "played": 0, "played_wins": 0, "games_in_deck": 0})
    cd_mech = defaultdict(int)
    cd_mech_win = defaultdict(int)
    deck_cards_map = {
        "A": {c["id"] for c in cards_data["cards"] if c["deck"] == "A"},
        "B": {c["id"] for c in cards_data["cards"] if c["deck"] == "B"},
        "C": set(DECK_C_RECIPE.keys()),
        "D": set(DECK_D_RECIPE.keys()),
    }

    def run_pair(d1: str, d2: str, n_each_first: int, collect_cd: bool = False) -> dict:
        d1_wins = 0
        first_wins = 0
        turns_sum = 0
        timeouts = 0
        total = n_each_first * 2
        for order_idx, (fa, fb) in enumerate(((d1, d2), (d2, d1))):
            for _ in range(n_each_first):
                eng = GameEngine(cards_data, rng)
                res = eng.play_game(fa, fb)
                turns_sum += res["turns"]
                if res["timeout"]:
                    timeouts += 1
                if res["winner"] == 0:
                    first_wins += 1
                if res["winner_deck"] == d1:
                    d1_wins += 1
                if collect_cd:
                    for pi, p in enumerate(res["players"]):
                        won = (res["winner"] == pi)
                        dk = p.deck_id
                        for cid in deck_cards_map[dk]:
                            cd_card_stats[(dk, cid)]["games_in_deck"] += 1
                        for cid in p.drawn_ids:
                            cd_card_stats[(dk, cid)]["drawn"] += 1
                            if won:
                                cd_card_stats[(dk, cid)]["drawn_wins"] += 1
                        for cid in p.played_ids:
                            cd_card_stats[(dk, cid)]["played"] += 1
                            if won:
                                cd_card_stats[(dk, cid)]["played_wins"] += 1
                        for fk in ("wuxing_triad", "pure_yin", "pure_yang", "taiji_duality", "taiji_triad", "neutral_triad"):
                            if p.form_counts[fk] > 0:
                                cd_mech[fk] += 1
                                if won:
                                    cd_mech_win[fk] += 1
                        if p.overdrive_uses > 0:
                            cd_mech["overdrive_games"] += 1
                            if won:
                                cd_mech_win["overdrive_games"] += 1
                        if p.ambush_flips > 0:
                            cd_mech["ambush_games"] += 1
                            if won:
                                cd_mech_win["ambush_games"] += 1
                        cd_mech["total_player_games"] += 1
        return {
            "total": total,
            "d1": d1,
            "d2": d2,
            "d1_wins": d1_wins,
            "d1_wr": d1_wins / total * 100.0,
            "first_wr": first_wins / total * 100.0,
            "avg_turns": turns_sum / total,
            "timeouts": timeouts,
        }

    cd_main = run_pair("C", "D", 1000, collect_cd=True)
    cross = {
        ("C", "A"): run_pair("C", "A", 200),
        ("C", "B"): run_pair("C", "B", 200),
        ("D", "A"): run_pair("D", "A", 200),
        ("D", "B"): run_pair("D", "B", 200),
        ("A", "B"): run_pair("A", "B", 200),
    }
    elapsed = time.perf_counter() - t0
    return {
        "elapsed": elapsed,
        "cd_main": cd_main,
        "cross": cross,
        "cd_card_stats": cd_card_stats,
        "cd_mech": cd_mech,
        "cd_mech_win": cd_mech_win,
    }


def write_cd_report(cards_data: dict, res: dict) -> str:
    m = res["cd_main"]
    c_wr = m["d1_wr"]
    d_wr = 100.0 - c_wr
    p1_wr = m["first_wr"]
    tot_timeouts = m["timeouts"] + sum(v["timeouts"] for v in res["cross"].values())
    tot_games = m["total"] + sum(v["total"] for v in res["cross"].values())

    # 4x4 matrix helper: row deck WR vs col deck
    def pair_wr(r: str, c: str) -> str:
        if r == c:
            return "—"
        if (r, c) == ("C", "D"):
            return f"**{c_wr:.1f}%**"
        if (r, c) == ("D", "C"):
            return f"**{d_wr:.1f}%**"
        if (r, c) in res["cross"]:
            return f"{res['cross'][(r, c)]['d1_wr']:.1f}%"
        if (c, r) in res["cross"]:
            return f"{100.0 - res['cross'][(c, r)]['d1_wr']:.1f}%"
        return "—"

    tot_pg = max(1, res["cd_mech"]["total_player_games"])
    def f_line(key: str, label: str, extra_check: bool = False) -> str:
        cnt = res["cd_mech"][key]
        rate = cnt / tot_pg * 100.0
        wr = (res["cd_mech_win"][key] / cnt * 100.0) if cnt else 0.0
        note = "正常"
        if extra_check:
            flags = []
            if cnt >= 20 and wr > 70.0:
                flags.append("⚠️ 過強 (>70% WR)")
            if rate < 3.0:
                flags.append("⚠️ 偏稀少 (<3% 觸發率)")
            note = " / ".join(flags) if flags else "✅ 健康區間"
        return f"| {label} | {cnt} / {tot_pg} ({rate:.1f}%) | **{wr:.1f}%** | {note} |"

    # Per-card telemetry for Deck C and Deck D
    cards_by_id = {c["id"]: c for c in cards_data["cards"]}
    def build_deck_rows(dk: str, recipe: dict) -> Tuple[List[str], List[tuple]]:
        rows = []
        outliers = []
        for cid, qty in recipe.items():
            c = cards_by_id[cid]
            st = res["cd_card_stats"][(dk, cid)]
            gid = max(1, st["games_in_deck"])
            pr = st["played"] / gid * 100.0
            dwr = (st["drawn_wins"] / st["drawn"] * 100.0) if st["drawn"] else 0.0
            pwr = (st["played_wins"] / st["played"] * 100.0) if st["played"] else 0.0
            flag = "正常"
            if st["played"] >= 40 and pwr > 58.0:
                flag = "🔴 過強 (>58%)"
                outliers.append((dk, cid, c["name_zh"], pwr, pr, flag))
            elif st["played"] >= 40 and pwr < 42.0:
                flag = "🔵 偏弱 (<42%)"
                outliers.append((dk, cid, c["name_zh"], pwr, pr, flag))
            rows.append(
                f"| `{cid}` | {c['name_zh']} | ×{qty} | {c['element']} | {pr:.1f}% | {dwr:.1f}% | {pwr:.1f}% | {flag} |"
            )
        return rows, outliers

    c_rows, c_out = build_deck_rows("C", DECK_C_RECIPE)
    d_rows, d_out = build_deck_rows("D", DECK_D_RECIPE)
    all_out = c_out + d_out

    md = f"""# 《裂界共鳴》（Aether Sync）v2.3b 進階牌組（Deck C vs Deck D）壓力測試報告

> 模擬腳本：`tools/balance_sim.py --mode cd`｜總場次：**{tot_games:,} 場**（C vs D 2,000 場 + 4 牌組交叉 2,000 場，耗時 `{res['elapsed']:.2f}s`）｜死鎖 / 逾時（>25 回合）：**{tot_timeouts} 場**｜太極三才光環中斷邊界測試：**✅ PASSED**

---

## 1. 主對局：Deck C（四象連生）vs. Deck D（太極無相）— 2,000 場

| 指標 | 數值 | 判定 |
| :--- | :---: | :--- |
| **Deck C（四象連生：木/火/土/金）勝率** | **{c_wr:.1f}%**（{m['d1_wins']} / {m['total']}） | {'⚠️ 差距超過 6%' if abs(c_wr - 50.0) > 6.0 else '✅ 平衡良好'} |
| **Deck D（太極無相：陰/陽/無/水）勝率** | **{d_wr:.1f}%**（{m['total'] - m['d1_wins']} / {m['total']}） | — |
| **先手 / 後手勝率** | **先手 {p1_wr:.1f}% / 後手 {100.0 - p1_wr:.1f}%** | {'⚠️ 超出 46%–54%' if (p1_wr < 46.0 or p1_wr > 54.0) else '✅ 正常範圍（46%–54%）'} |
| **平均分出勝負回合數** | **{m['avg_turns']:.2f} 回合** | 目標 6–10 回合 |
| **無限迴圈 / 逾時（>25 回合）** | **{m['timeouts']} 場** | {'✅ 無死鎖' if m['timeouts'] == 0 else '⚠️ 發現逾時'} |

---

## 2. 六大陣型遙測（C vs D 2,000 場 / 4,000 玩家人次）

| 陣型 / 機制 | 觸發場次佔比 | 觸發者勝率 | 評估 |
| :--- | :---: | :---: | :--- |
{f_line('taiji_triad', '☯️ 太極三才陣（陰-無-陽）', extra_check=True)}
{f_line('taiji_duality', '☯️ 太極兩儀陣（陰↔陽）')}
{f_line('wuxing_triad', '✨ 五行三才陣（木火土 / 火土金）')}
{f_line('neutral_triad', '🌉 無三才（中軍無 HP≥2＋反噬）')}
{f_line('pure_yin', '🌑 純陰陣（陰-陰-陰）')}
{f_line('pure_yang', '☀️ 純陽陣（陽-陽-陽）')}
{f_line('overdrive_games', '⚡ 裂界超頻（4 共鳴）')}
{f_line('ambush_games', '👁 潛伏暗影翻開（Ambush）')}

---

## 3. 四牌組 4×4 交叉對局勝率矩陣（橫列對直行之勝率）

| 橫列 ＼ 對手 | Deck A（入門五行） | Deck B（入門陰影） | Deck C（進階四象） | Deck D（進階太極） |
| :--- | :---: | :---: | :---: | :---: |
| **Deck A** | {pair_wr('A', 'A')} | {pair_wr('A', 'B')} | {pair_wr('A', 'C')} | {pair_wr('A', 'D')} |
| **Deck B** | {pair_wr('B', 'A')} | {pair_wr('B', 'B')} | {pair_wr('B', 'C')} | {pair_wr('B', 'D')} |
| **Deck C** | {pair_wr('C', 'A')} | {pair_wr('C', 'B')} | {pair_wr('C', 'C')} | {pair_wr('C', 'D')} |
| **Deck D** | {pair_wr('D', 'A')} | {pair_wr('D', 'B')} | {pair_wr('D', 'C')} | {pair_wr('D', 'D')} |

> Cross-matchup 細項（各 400 場，200 先手 / 200 後手）：
> - `C vs A`：C 勝 **{res['cross'][('C','A')]['d1_wr']:.1f}%**（平均 {res['cross'][('C','A')]['avg_turns']:.2f} 回合）
> - `C vs B`：C 勝 **{res['cross'][('C','B')]['d1_wr']:.1f}%**（平均 {res['cross'][('C','B')]['avg_turns']:.2f} 回合）
> - `D vs A`：D 勝 **{res['cross'][('D','A')]['d1_wr']:.1f}%**（平均 {res['cross'][('D','A')]['avg_turns']:.2f} 回合）
> - `D vs B`：D 勝 **{res['cross'][('D','B')]['d1_wr']:.1f}%**（平均 {res['cross'][('D','B')]['avg_turns']:.2f} 回合）

---

## 4. Deck C & Deck D 單卡遙測（C vs D 2,000 場）

### Deck C（四象連生 — 40 張）
| 卡號 | 卡名 | 張數 | 屬性 | 打出率 | 抽到勝率 | 打出勝率 | 標記 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
{chr(10).join(c_rows)}

### Deck D（太極無相 — 40 張）
| 卡號 | 卡名 | 張數 | 屬性 | 打出率 | 抽到勝率 | 打出勝率 | 標記 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
{chr(10).join(d_rows)}

---

## 5. 異常單卡摘要（>58% 或 <42%）
"""
    if all_out:
        for dk, cid, name, pwr, pr, fl in sorted(all_out, key=lambda x: -x[3]):
            md += f"- Deck {dk} `{cid}` **{name}**：打出勝率 **{pwr:.1f}%**（打出率 {pr:.1f}%）— {fl}\n"
    else:
        md += "- ✅ Deck C 與 Deck D 所有單卡打出勝率皆落於 42%–58% 健康區間，無超標或廢卡。\n"

    REPORT_CD_PATH.write_text(md, encoding="utf-8")
    return md


def run_sanity_2000(cards_data: dict, seed: int = 2028) -> dict:
    """Run 1,000 A vs B (500/500) + 1,000 C vs D (500/500) for v2.3c sanity check."""
    verify_taiji_aura_edge_case(cards_data)
    rng = random.Random(seed)
    t0 = time.perf_counter()

    def run_block(d1: str, d2: str, n_each: int) -> dict:
        d1_wins = 0
        first_wins = 0
        turns_sum = 0
        timeouts = 0
        nt_games = 0
        nt_wins = 0
        total_pg = 0
        for fa, fb in ((d1, d2), (d2, d1)):
            for _ in range(n_each):
                eng = GameEngine(cards_data, rng)
                res = eng.play_game(fa, fb)
                turns_sum += res["turns"]
                if res["timeout"]:
                    timeouts += 1
                if res["winner"] == 0:
                    first_wins += 1
                if res["winner_deck"] == d1:
                    d1_wins += 1
                for pi, p in enumerate(res["players"]):
                    total_pg += 1
                    if p.form_counts["neutral_triad"] > 0:
                        nt_games += 1
                        if res["winner"] == pi:
                            nt_wins += 1
        total = n_each * 2
        return {
            "total": total,
            "d1_wr": d1_wins / total * 100.0,
            "d2_wr": (total - d1_wins) / total * 100.0,
            "first_wr": first_wins / total * 100.0,
            "avg_turns": turns_sum / total,
            "timeouts": timeouts,
            "nt_rate": nt_games / total_pg * 100.0,
            "nt_wr": (nt_wins / nt_games * 100.0) if nt_games else 0.0,
        }

    ab = run_block("A", "B", 500)
    cd = run_block("C", "D", 500)
    return {"elapsed": time.perf_counter() - t0, "ab": ab, "cd": cd}


def main() -> None:
    parser = argparse.ArgumentParser(description="Aether Sync v2.3c balance simulator")
    parser.add_argument("--mode", choices=("ab", "cd", "sanity"), default="ab", help="ab = Starter A/B, cd = Advanced C/D + 4x4, sanity = 1000 A/B + 1000 C/D")
    args = parser.parse_args()

    cards_data = json.loads(CARDS_JSON.read_text(encoding="utf-8"))
    if args.mode == "sanity":
        s = run_sanity_2000(cards_data, seed=2028)
        ab, cd = s["ab"], s["cd"]
        print(f"v2.3c Sanity Suite (2,000 games) finished in {s['elapsed']:.2f}s | Deadlocks/Timeouts: {ab['timeouts'] + cd['timeouts']}")
        print(f"  A vs B (1000g): Deck A {ab['d1_wr']:.1f}% / Deck B {ab['d2_wr']:.1f}% | First {ab['first_wr']:.1f}% | Avg {ab['avg_turns']:.2f}t | 無三才 {ab['nt_rate']:.1f}% (WR {ab['nt_wr']:.1f}%)")
        print(f"  C vs D (1000g): Deck C {cd['d1_wr']:.1f}% / Deck D {cd['d2_wr']:.1f}% | First {cd['first_wr']:.1f}% | Avg {cd['avg_turns']:.2f}t | 無三才 {cd['nt_rate']:.1f}% (WR {cd['nt_wr']:.1f}%)")
        return
    if args.mode == "cd":
        res = run_cd_suite(cards_data, seed=2027)
        write_cd_report(cards_data, res)
        m = res["cd_main"]
        print(f"Simulated C/D + 4x4 suite in {res['elapsed']:.2f}s (C vs D timeouts: {m['timeouts']})")
        print(f"Deck C vs Deck D (2000g): Deck C {m['d1_wr']:.1f}% / Deck D {100-m['d1_wr']:.1f}% | First {m['first_wr']:.1f}% | Avg Turns {m['avg_turns']:.2f}")
        for k, v in res["cross"].items():
            print(f"  {k[0]} vs {k[1]} (400g): {k[0]} {v['d1_wr']:.1f}% / {k[1]} {100-v['d1_wr']:.1f}% (avg {v['avg_turns']:.2f}t)")
        print(f"Report written to: {REPORT_CD_PATH}")
        return

    res = run_suite(cards_data, seed=2026)
    write_report(cards_data, res)

    s = res["summary"]
    ab_n = s["A_first_vs_B"]["n"] + s["B_first_vs_A"]["n"]
    p1_wr = (s["A_first_vs_B"]["p1_wins"] + s["B_first_vs_A"]["p1_wins"]) / ab_n * 100.0
    a_wr = (s["A_first_vs_B"]["deck_a_wins"] + s["B_first_vs_A"]["deck_a_wins"]) / ab_n * 100.0
    avg_t = (s["A_first_vs_B"]["avg_turns"] + s["B_first_vs_A"]["avg_turns"]) / 2.0

    print(f"Simulated {res['total_games']} games in {res['elapsed']:.2f}s (timeouts: {res['timeouts']})")
    print(f"First vs Second WR (A vs B 2000g): First {p1_wr:.1f}% / Second {100-p1_wr:.1f}%")
    print(f"Deck A vs Deck B WR (2000g):       Deck A {a_wr:.1f}% / Deck B {100-a_wr:.1f}%")
    print(f"Average Turns to Win:              {avg_t:.2f}")
    print(f"Report written to:                 {REPORT_PATH}")


if __name__ == "__main__":
    main()
