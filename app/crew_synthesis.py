"""船员合成（Prestige）求解器。

规则（来自国际服公开 API，见 scripts/fetch_crew_data.py）：
- 配方是精确的「A + B → C」，A、B 必须同稀有度，C 为高一档稀有度。
- 档位：Common(1) → Elite(2) → Unique(3) → Epic(4) → Hero(5) → Legendary(6/7?见下)
  实际稀有度名：Common, Elite, Unique, Epic, Hero, Legendary；Special 独立档，不参与合成。
- 数据文件：data/static/character_designs.json、data/static/prestige_recipes.json
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from ortools.sat.python import cp_model

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data" / "static"

# 稀有度 → 档位（数字越大越高级；Special 不参与合成）
RARITY_TIER = {
    "Common": 1,
    "Elite": 2,
    "Unique": 3,
    "Epic": 4,
    "Hero": 5,
    "Legendary": 7,
    "Special": 6,
}
# 可参与合成的稀有度链条
PRESTIGE_CHAIN = ["Common", "Elite", "Unique", "Epic", "Hero", "Legendary"]
CHAIN_INDEX = {r: i + 1 for i, r in enumerate(PRESTIGE_CHAIN)}  # 1..6
# 星级（与社区站 PixyShip 的 rarity_order 一致：Special=6★，Legendary=7★）
STAR_BY_RARITY = {
    "Common": 1,
    "Elite": 2,
    "Unique": 3,
    "Epic": 4,
    "Hero": 5,
    "Special": 6,
    "Legendary": 7,
}


@dataclass
class Recipe:
    idx: int
    a: int
    b: int
    to: int
    tier: int  # 材料档位（输出档位 = tier + 1）

    def as_dict(self) -> dict:
        return {"a": self.a, "b": self.b, "to": self.to}


@dataclass
class Step:
    a: int
    b: int
    to: int


@dataclass
class SolveResult:
    feasible: bool
    reason: str | None = None
    steps: list[Step] = field(default_factory=list)
    consumed: dict[int, int] = field(default_factory=dict)
    final_counts: dict[int, int] = field(default_factory=dict)
    lost_designs: list[int] = field(default_factory=list)


class CrewCatalog:
    """本地静态数据：船员设计与合成配方。"""

    def __init__(self, data_dir: Path = DATA_DIR) -> None:
        designs_raw = json.loads((data_dir / "character_designs.json").read_text(encoding="utf-8"))
        recipes_raw = json.loads((data_dir / "prestige_recipes.json").read_text(encoding="utf-8"))

        self.designs: dict[int, dict] = {}
        for k, v in designs_raw.items():
            cid = int(v.get("character_design_id", k))
            rarity = v.get("rarity") or "Unknown"
            self.designs[cid] = {
                "id": cid,
                "name": v.get("character_design_name") or f"#{cid}",
                "rarity": rarity,
                "star": v.get("star") or STAR_BY_RARITY.get(rarity),
                "tier": CHAIN_INDEX.get(rarity),  # 不可合成的为 None
                "special_ability_type": v.get("special_ability_type"),
                "collection_design_id": v.get("collection_design_id"),
                "min_ship_level": v.get("min_ship_level"),
            }

        # 中文资料（来自 PSS-CRS.docx 导入的 crew_details.json）：中文名、属性、技能、团队效果
        details_path = data_dir / "crew_details.json"
        self.details: dict[str, dict] = {}
        if details_path.exists():
            self.details = json.loads(details_path.read_text(encoding="utf-8"))
        for cid, d in self.designs.items():
            det = self.details.get(str(cid)) or {}
            d["cn_name"] = det.get("cn_name") or d["name"]
            d["en_name"] = det.get("en_name") or d["name"]
            d["skill"] = det.get("skill")
            d["stats"] = det.get("stats")
            d["team_name"] = det.get("team_name")
            d["team"] = det.get("team")
            d["ingame_name"] = None

        # 从登录账号拉到过的游戏内船员名称（用于库存/导入显示，游戏内改名也以游戏内为准）
        self.name_overrides_path = data_dir / "name_overrides.json"
        self.name_overrides: dict[str, str] = {}
        if self.name_overrides_path.exists():
            try:
                self.name_overrides = json.loads(self.name_overrides_path.read_text(encoding="utf-8"))
                for k, v in self.name_overrides.items():
                    if int(k) in self.designs and v:
                        self.designs[int(k)]["ingame_name"] = v
            except Exception:
                self.name_overrides = {}

        teams_path = data_dir / "crew_teams.json"
        self.teams: list[dict] = []
        if teams_path.exists():
            self.teams = json.loads(teams_path.read_text(encoding="utf-8"))
        self.team_by_name: dict[str, dict] = {t["name"]: t for t in self.teams}

        self.guide: list[dict] = []
        guide_path = data_dir / "level10_guide.json"
        if guide_path.exists():
            self.guide = json.loads(guide_path.read_text(encoding="utf-8"))

        self.builds: dict = {}
        builds_path = data_dir / "builds.json"
        if builds_path.exists():
            self.builds = json.loads(builds_path.read_text(encoding="utf-8"))

        self.recipes: list[Recipe] = []
        self.producers: dict[int, list[Recipe]] = {}
        self.ingredient_of: dict[int, list[Recipe]] = {}
        for i, r in enumerate(recipes_raw):
            a, b, to = int(r["a"]), int(r["b"]), int(r["to"])
            da, dto = self.designs.get(a), self.designs.get(to)
            if not da or not dto or da["tier"] is None or dto["tier"] is None:
                continue
            rec = Recipe(idx=i, a=a, b=b, to=to, tier=da["tier"])
            self.recipes.append(rec)
            self.producers.setdefault(to, []).append(rec)
            self.ingredient_of.setdefault(a, []).append(rec)
            if b != a:
                self.ingredient_of.setdefault(b, []).append(rec)

        self.producible: set[int] = set(self.producers.keys())

        # 每种设计可用于合成时的配方索引（便于前端查询）
        self._by_to: dict[int, list[dict]] = {}
        for to, rs in self.producers.items():
            self._by_to[to] = [r.as_dict() for r in rs]
        self._by_ing: dict[int, list[dict]] = {}
        for d, rs in self.ingredient_of.items():
            self._by_ing[d] = [r.as_dict() for r in rs]

    # ---------- 查询 ----------

    def apply_ingame_names(self, names: dict) -> int:
        """把从登录账号读取到的游戏内船员名称写入并持久化，返回新增/变化的数量。"""
        changed = 0
        for k, v in (names or {}).items():
            try:
                did = int(k)
            except Exception:
                continue
            name = str(v or "").strip()
            if not name or did not in self.designs:
                continue
            old = self.designs[did].get("ingame_name")
            if old != name:
                changed += 1
            self.designs[did]["ingame_name"] = name
            self.name_overrides[str(did)] = name
        if changed:
            try:
                self.name_overrides_path.write_text(json.dumps(self.name_overrides, ensure_ascii=False, indent=1), encoding="utf-8")
            except Exception:
                pass
        return changed

    def design_list(self) -> list[dict]:
        out = []
        for d in self.designs.values():
            item = {
                "id": d["id"],
                "name": d["name"],
                "cn_name": d["cn_name"],
                "en_name": d["en_name"],
                "ingame_name": d.get("ingame_name"),
                "rarity": d["rarity"],
                "star": d["star"],
                "tier": d["tier"],
                "special_ability_type": d["special_ability_type"],
                "min_ship_level": d["min_ship_level"],
                "team_name": d["team_name"],
                "skill_name_cn": (d["skill"] or {}).get("name_cn") or "",
                "skill_name_en": (d["skill"] or {}).get("name_en") or "",
                "producible": d["id"] in self.producible,
            }
            out.append(item)
        out.sort(key=lambda x: ((x["tier"] or 99), (x["cn_name"] or x["name"]).lower()))
        return out

    def design_detail(self, design_id: int) -> dict:
        d = self.designs[design_id]
        team = d.get("team")
        team_members = []
        if d.get("team_name") and d["team_name"] in self.team_by_name:
            for mid in self.team_by_name[d["team_name"]]["members"]:
                md = self.designs.get(mid)
                if md:
                    team_members.append({"id": mid, "cn_name": md["cn_name"], "name": md["name"], "rarity": md["rarity"], "star": md["star"]})
        return {
            "id": design_id,
            "cn_name": d["cn_name"],
            "en_name": d["en_name"],
            "rarity": d["rarity"],
            "star": d["star"],
            "tier": d["tier"],
            "producible": design_id in self.producible,
            "stats": d.get("stats"),
            "skill": d.get("skill"),
            "team_name": d.get("team_name"),
            "team": team,
            "team_members": team_members,
        }

    def recipes_for(self, design_id: int) -> dict:
        """返回该设计的：作为产物可用的配方（produce）、作为材料参与的配方（use）。"""
        return {
            "produce": self._by_to.get(design_id, []),
            "use": self._by_ing.get(design_id, []),
        }

    # ---------- 流派契合度（属性 + 技能） ----------

    # 流派各定位看重的属性与技能（按游戏内实际技能与分工）
    # skills: 技能名（中/英）→ 权重（1.0 = 最优，数值越低越次要）
    ROLE_DEFS = {
        "跑修": {
            "stats": {"repair": 1.0, "speed": 1.0},
            "skills": {
                "血之渴望": 1.0, "bloodlust": 1.0,
                "紧急修复": 0.6, "urgent repair": 0.6,
                "紧急自救": 0.4, "first aid": 0.4,
                "天降甘霖": 0.3, "healing rain": 0.3,
            },
            "skill_weight": 0.35,
        },
        "导航": {
            "stats": {"pilot": 1.0},
            "skills": {
                "紧急加速": 1.0, "rush": 1.0,
                "静滞护盾": 1.0, "stasis shield": 1.0,
            },
            "skill_weight": 0.35,
        },
        "武器": {
            "stats": {"weapon": 1.0},
            "skills": {
                "紧急加速": 1.0, "rush": 1.0,
                "冰冻冲击": 0.7, "freeze": 0.7,
                "静滞护盾": 0.7, "stasis shield": 0.7,
            },
            "skill_weight": 0.35,
        },
        "科技": {
            "stats": {"science": 1.0},
            "skills": {
                "静滞护盾": 1.0, "stasis shield": 1.0,
                "冰冻冲击": 1.0, "freeze": 1.0,
            },
            "skill_weight": 0.35,
        },
        "引擎": {
            "stats": {"engineering": 1.0},
            "skills": {"紧急加速": 1.0, "rush": 1.0, "相位闪现": 0.5, "phase shift": 0.5},
            "skill_weight": 0.25,
        },
        "传": {
            "stats": {"hp": 0.5, "attack": 0.5},
            "skills": {
                "超级拆迁": 1.0, "ultra dismantle": 1.0,
                "纵火": 0.9, "arson": 0.9,
                "自爆": 0.9, "self destruct": 0.9,
                "毒爆": 0.8, "poison blast": 0.8,
                "致命一击": 0.7, "critical strike": 0.7,
                "血之渴望": 0.7, "bloodlust": 0.7,
                "相位闪现": 0.6, "phase shift": 0.6,
                "lethal gas": 0.5,
                "系统骇入": 0.4, "system hack": 0.4,
            },
            "skill_weight": 0.4,
            "skill_strength": True,
        },
    }

    @staticmethod
    def _stat_num(v) -> float:
        if v is None:
            return 0.0
        t = str(v).strip()
        if not t:
            return 0.0
        try:
            if "/" in t:
                return float(t.split("/")[-1].strip())
            return float(t)
        except Exception:
            return 0.0

    def build_fit_scores(self, build: dict | None) -> dict[int, int]:
        """计算每名船员对某流派的契合度（0-100）。

        按流派各定位的真实分工评估：
        - 跑修：维修 + 速度；导航人：导航；武器人：武器；科技人：科学；
        - 引擎人：工程（引擎）；传的人：血量 + 攻击 + 技能（技能强度与技能类型）。
        技能符合该定位关键词时额外加分。
        """
        if not build:
            return {}
        role_weights: dict[str, float] = {}
        for g in build.get("requirements", []):
            role = str(g.get("role") or "")
            total = max(1, int(g.get("total") or 0))
            for key in self.ROLE_DEFS:
                if key in role:
                    role_weights[key] = role_weights.get(key, 0.0) + total
                    break
        rw_sum = sum(role_weights.values()) or 1.0
        role_weights = {k: v / rw_sum for k, v in role_weights.items()}

        # 全局最大值归一化（各属性、技能强度）
        max_stat: dict[str, float] = {}
        max_skill_power = 0.0
        for d in self.designs.values():
            st = d.get("stats") or {}
            for k in ("repair", "speed", "pilot", "weapon", "science", "engineering", "hp", "attack"):
                max_stat[k] = max(max_stat.get(k, 0.0), self._stat_num(st.get(k)))
            sk = d.get("skill") or {}
            max_skill_power = max(max_skill_power, self._stat_num(sk.get("strength")))

        scores: dict[int, int] = {}
        for did, d in self.designs.items():
            stats = d.get("stats") or {}
            sk = d.get("skill") or {}
            skill_text = " ".join(
                str(x) for x in [sk.get("name_cn"), sk.get("name_en"), sk.get("desc"), sk.get("desc_max")] if x
            ).lower()
            skill_power = self._stat_num(sk.get("strength")) if sk else 0.0
            skill_power_norm = (skill_power / max_skill_power) if max_skill_power > 0 else 0.0

            max_w = max(role_weights.values()) if role_weights else 1.0
            best = 0.0
            for role, w in role_weights.items():
                rd = self.ROLE_DEFS[role]
                sw = rd["stats"]
                sw_sum = sum(sw.values()) or 1.0
                stat_score = 0.0
                for stat, cw in sw.items():
                    mx = max_stat.get(stat, 0.0)
                    if mx > 0:
                        stat_score += (cw / sw_sum) * (self._stat_num(stats.get(stat)) / mx)
                # 技能匹配：取该定位下命中的最高权重技能（中/英文名）
                skill_match = 0.0
                for kw, kw_w in rd.get("skills", {}).items():
                    if kw.lower() in skill_text:
                        skill_match = max(skill_match, float(kw_w))
                if rd.get("skill_strength"):
                    # 传的人：技能强度 + 技能类型/效果
                    skill_score = 0.5 * skill_power_norm + 0.5 * skill_match
                else:
                    skill_score = skill_match
                skill_w = rd.get("skill_weight", 0.2)
                role_score = (1 - skill_w) * stat_score + skill_w * skill_score
                # 以流派需求人数为权重：某定位需要的人越多，该定位的契合度权重越高；
                # 每名船员按自己最适合（加权后最高）的定位计分，避免“多面手”重复叠加多份加成。
                best = max(best, (w / max_w) * role_score)
            scores[did] = max(0, min(100, int(round(best * 100))))
        return scores

    # ---------- 合成计划（多目标整体规划） ----------

    def plan(self, inventory: list[dict], build_id: str | None = None, allow_loss: bool = False, priority_goals: list[dict] | None = None, protected_ids: list[int] | None = None, time_limit_s: float = 15.0) -> dict:
        """根据现有船员合理规划一组合成操作。

        - 指定流派：目标 = 该流派还缺的船员（已匹配图鉴、排除默认拥有的船长），
          在现有库存下尽量多地合成出缺的船员，并尽量不耗光任何一种船员、步数最少。
        - 未指定流派（通用）：目标 = 尚未拥有的可合成船员（3★/4★/5★/7★），
          优先用多余重复的船员合成新船员，星级高的优先。
        """
        counts: dict[int, int] = {}
        reserved: dict[int, int] = {}
        for row in inventory:
            try:
                d = int(row["design_id"])
                c = max(0, int(row.get("count", 0)))
                res = max(0, int(row.get("reserved", 0) or 0))
            except Exception:
                continue
            if d not in self.designs:
                continue
            counts[d] = counts.get(d, 0) + c
            reserved[d] = reserved.get(d, 0) + res
        avail = {d: max(0, c - min(reserved.get(d, 0), c)) for d, c in counts.items() if self.designs[d]["tier"] is not None}

        build_info = None
        goal_caps: dict[int, int] = {}
        goal_deficits: dict[int, int] = {}
        DEFAULT_OWNED = {40}
        notes_out = None
        mode = "generic"

        build_obj = None
        if build_id:
            builds = (self.builds or {}).get("builds", [])
            found = next((b for b in builds if b["id"] == build_id), None)
            if found is not None:
                build_obj = found
                build_info = {"id": found["id"], "name": found["name"], "tag": found.get("tag"), "stage": found.get("stage")}

        # 1) 玩家指定的优先合成目标（如：金刚×2、魅魔×1）优先于流派缺口
        priority_caps: dict[int, int] = {}
        bad_priority: list[str] = []
        for row in priority_goals or []:
            try:
                did = int(row.get("design_id", 0))
                q = int(row.get("count", 0) or 0)
            except Exception:
                continue
            if q <= 0:
                continue
            if did in self.producible:
                priority_caps[did] = priority_caps.get(did, 0) + q
            else:
                bad_priority.append(self.designs.get(did, {}).get("name") or f"#{did}")

        if priority_caps:
            mode = "custom"
            goal_caps = dict(priority_caps)
            goal_deficits = dict(priority_caps)
            max_tier = max(self.designs[d]["tier"] for d in goal_caps)
            if bad_priority:
                notes_out = "以下指定目标不可通过合成获得，已忽略：" + "、".join(bad_priority)
        elif build_id and build_info is not None:
            builds = (self.builds or {}).get("builds", [])
            build = next(b for b in builds if b["id"] == build_id)
            mode = "build"
            needs: dict[int, int] = {}
            for g in build.get("requirements", []):
                for it in g.get("items", []):
                    did = it.get("design_id")
                    if did is None or int(did) in DEFAULT_OWNED:
                        continue
                    q = int(it.get("count", 0) or 0)
                    if q > 0:
                        needs[int(did)] = needs.get(int(did), 0) + q
            for did, need in needs.items():
                short = need - counts.get(did, 0)
                if short > 0 and did in self.producible:
                    goal_caps[did] = short
                    goal_deficits[did] = short
            if not goal_caps:
                return {"ok": True, "build": build_info, "mode": "build", "goals": [], "steps": [], "final_changes": [], "lost_designs": [], "unmet": [], "total_steps": 0, "notes": "该流派没有可用合成补齐的缺口（可能已全部满足或缺口不可合成）。"}
            max_tier = max(self.designs[d]["tier"] for d in goal_caps)
        elif build_id and build_info is None:
            return {"ok": False, "reason": "未知的流派"}
        else:
            mode = "generic"
            max_tier = 6
            for d in self.producible:
                dd = self.designs[d]
                if dd.get("star") in (3, 4, 5, 7) and counts.get(d, 0) == 0:
                    goal_caps[d] = 1

        # 禁止作为耗材的船员：任何消耗它们的配方都不参与规划
        protected_set = set()
        for x in protected_ids or []:
            try:
                protected_set.add(int(x))
            except Exception:
                continue
        protected_set.discard(0)
        active_recipes = [
            r for r in self.recipes
            if r.tier < max_tier and r.a not in protected_set and r.b not in protected_set
        ]
        total_avail = sum(avail.values())
        ub = total_avail + sum(goal_caps.values()) * (2 ** max_tier) + 16

        model = cp_model.CpModel()
        x = {r.idx: model.NewIntVar(0, ub, f"p_{r.idx}") for r in active_recipes}
        scope: set[int] = set(goal_caps.keys())
        for r in active_recipes:
            scope.update((r.a, r.b, r.to))
        scope.update(d for d in avail if self.designs[d]["tier"] is not None)

        cons: dict[int, list] = {d: [] for d in scope}
        prod: dict[int, list] = {d: [] for d in scope}
        for r in active_recipes:
            var = x[r.idx]
            cons[r.a].append(var)
            if r.b == r.a:
                cons[r.a].append(var)
            else:
                cons[r.b].append(var)
            prod[r.to].append(var)

        max_bal = total_avail + ub
        big_m = max_bal + 1
        bal_vars: dict[int, cp_model.IntVar] = {}
        loss_terms = []
        goal_terms = []
        goal_vars: dict[int, cp_model.IntVar] = {}
        for d in scope:
            tier = self.designs[d]["tier"]
            if tier is None:
                continue
            a = avail.get(d, 0)
            c_sum = sum(cons[d]) if cons[d] else 0
            p_sum = sum(prod[d]) if prod[d] else 0
            bal = model.NewIntVar(0, max_bal, f"pbal_{d}")
            model.Add(bal == a - c_sum + p_sum)
            bal_vars[d] = bal
            if d in goal_caps:
                q = model.NewIntVar(0, goal_caps[d], f"q_{d}")
                # 净新增至少 q 份
                model.Add(bal >= a + q)
                goal_vars[d] = q
                goal_terms.append(q * (tier))
            if a > 0 and tier < max_tier:
                if allow_loss:
                    y = model.NewBoolVar(f"plost_{d}")
                    model.Add(bal >= 1 - big_m * y)
                    loss_terms.append(y)
                else:
                    # 保守模式：不允许把任何一种原有船员的可用份数用光
                    model.Add(bal >= 1)

        # 结合流派需求（属性 + 技能契合度）：
        # 1) 优先消耗对当前流派帮助较小的现有船员（契合度低的）；
        # 2) 合成的中间/过渡船员也尽量选择更符合流派属性与技能的路径（同等步数下优先高契合度的产物）。
        fit_terms = []
        fit_scores = self.build_fit_scores(build_obj) if build_obj else {}
        if fit_scores:
            for r in active_recipes:
                cost = 0
                if avail.get(r.a, 0) > 0:
                    cost += fit_scores.get(r.a, 0)
                if r.b == r.a:
                    if avail.get(r.a, 0) > 0:
                        cost += fit_scores.get(r.a, 0)
                elif avail.get(r.b, 0) > 0:
                    cost += fit_scores.get(r.b, 0)
                if cost:
                    fit_terms.append(x[r.idx] * (2 * cost))
                if r.to not in goal_caps:
                    out_fit = fit_scores.get(r.to, 0)
                    if out_fit > 0:
                        fit_terms.append(x[r.idx] * (-out_fit))

        A, B = 10_000_000, 20_000
        STEPS_W = 200
        steps_expr = sum(x.values()) if active_recipes else 0
        model.Minimize(
            -A * (sum(goal_terms) if goal_terms else 0)
            + B * (sum(loss_terms) if loss_terms else 0)
            + (sum(fit_terms) if fit_terms else 0)
            + STEPS_W * steps_expr
        )

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = min(time_limit_s, 5.0)
        solver.parameters.num_search_workers = 8
        status = solver.Solve(model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return {"ok": False, "reason": "规划求解失败或超时，请稍后重试"}

        chosen: list[Recipe] = []
        for r in active_recipes:
            n = solver.Value(x[r.idx])
            if n > 0:
                chosen.extend([r] * n)
        chosen.sort(key=lambda r: (r.tier, r.to, r.a, r.b))
        steps = [{"a": r.a, "b": r.b, "to": r.to} for r in chosen]

        # 模拟库存变化（含保留部分）
        state_counts = dict(counts)
        for st in steps:
            state_counts[st["a"]] = state_counts.get(st["a"], 0) - 1
            state_counts[st["b"]] = state_counts.get(st["b"], 0) - 1
            state_counts[st["to"]] = state_counts.get(st["to"], 0) + 1

        goals = []
        unmet = []
        for d, cap in goal_caps.items():
            made = solver.Value(goal_vars[d])
            dd = self.designs[d]
            g = {"id": d, "name": dd["name"], "rarity": dd["rarity"], "star": dd.get("star"), "cap": cap, "planned": made}
            goals.append(g)
            if made < cap:
                unmet.append({**g, "short": cap - made})
        goals.sort(key=lambda g: (-(g["planned"] > 0), -(self.designs[g["id"]]["tier"] or 0), g["name"].lower()))
        if mode == "generic":
            goals = [g for g in goals if g["planned"] > 0]
            unmet = []

        lost: list[int] = []
        for d, a in avail.items():
            if a > 0 and state_counts.get(d, 0) <= reserved.get(d, 0):
                lost.append(d)

        final_changes = {d: state_counts.get(d, 0) for d in set(counts) | {st["to"] for st in steps} if state_counts.get(d, 0) != counts.get(d, 0)}

        # 把整体步骤按目标拆分：每个目标各自的最优合成路径（共享中间产物时按目标依次分配）
        pool: dict[int, int] = {}
        for r in active_recipes:
            n = solver.Value(x[r.idx])
            if n > 0:
                pool[r.idx] = n
        goal_paths = []
        ordered_goals = sorted([g for g in goals if g["planned"] > 0], key=lambda g: (-(self.designs[g["id"]]["tier"] or 0), g["name"].lower()))
        for g in ordered_goals:
            need: dict[int, int] = {g["id"]: g["planned"]}
            gsteps: list[Recipe] = []
            guard = 0
            while guard < 500:
                guard += 1
                pending = [d for d, q in need.items() if q > 0]
                if not pending:
                    break
                d = max(pending, key=lambda k: self.designs[k]["tier"] or 0)
                rec = None
                for r in self.producers.get(d, []):
                    if pool.get(r.idx, 0) > 0:
                        rec = r
                        break
                if rec is None:
                    break
                pool[rec.idx] -= 1
                gsteps.append(rec)
                need[d] = need.get(d, 0) - 1
                need[rec.a] = need.get(rec.a, 0) + 1
                need[rec.b] = need.get(rec.b, 0) + 1
            gsteps.sort(key=lambda r: (r.tier, r.to, r.a, r.b))
            goal_paths.append({"id": g["id"], "steps": [{"a": r.a, "b": r.b, "to": r.to} for r in gsteps]})

        return {
            "ok": True,
            "mode": mode,
            "build": build_info,
            "notes": notes_out,
            "goals": goals,
            "steps": steps,
            "final_changes": final_changes,
            "lost_designs": lost,
            "unmet": unmet,
            "goal_paths": goal_paths,
            "total_steps": len(steps),
            "allow_loss": allow_loss,
            "fit_considered": bool(fit_scores),
        }

    # ---------- 缺失材料查询 ----------

    def missing(self, inventory: list[dict], target_id: int, want: int = 1, time_limit_s: float = 10.0) -> dict:
        """目标无法合成时，计算还缺哪些船员材料（尽量把缺口算在最接近目标的档位，便于理解）。"""
        if want < 1:
            return {"ok": False, "reason": "合成数量至少为 1"}
        target = self.designs.get(target_id)
        if target is None:
            return {"ok": False, "reason": f"未知的船员设计 ID: {target_id}"}
        if target["tier"] is None or target_id not in self.producible:
            return {"ok": False, "reason": f"「{target['name']}」不能通过合成获得"}
        target_tier = target["tier"]
        active_recipes = [r for r in self.recipes if r.tier < target_tier]

        counts: dict[int, int] = {}
        reserved: dict[int, int] = {}
        for row in inventory:
            try:
                d = int(row["design_id"])
                c = max(0, int(row.get("count", 0)))
                res = max(0, int(row.get("reserved", 0) or 0))
            except Exception:
                continue
            if d not in self.designs:
                continue
            counts[d] = counts.get(d, 0) + c
            reserved[d] = reserved.get(d, 0) + res
        avail = {d: max(0, c - min(reserved.get(d, 0), c)) for d, c in counts.items() if self.designs[d]["tier"] is not None}

        total_avail = sum(avail.values())
        ub = total_avail + want * (2 ** target_tier) + 16
        model = cp_model.CpModel()
        x = {r.idx: model.NewIntVar(0, ub, f"m_{r.idx}") for r in active_recipes}

        scope: set[int] = {target_id}
        for r in active_recipes:
            scope.update((r.a, r.b, r.to))
        scope.update(d for d in avail if d in self.designs)

        cons: dict[int, list] = {d: [] for d in scope}
        prod: dict[int, list] = {d: [] for d in scope}
        for r in active_recipes:
            var = x[r.idx]
            cons[r.a].append(var)
            if r.b == r.a:
                cons[r.a].append(var)
            else:
                cons[r.b].append(var)
            prod[r.to].append(var)

        shortage_vars: dict[int, cp_model.IntVar] = {}
        objective = []
        for d in scope:
            tier = self.designs[d]["tier"]
            if tier is None:
                continue
            a = avail.get(d, 0)
            c_sum = sum(cons[d]) if cons[d] else 0
            p_sum = sum(prod[d]) if prod[d] else 0
            bal = model.NewIntVar(-ub, ub + a, f"bal_{d}")
            model.Add(bal == a - c_sum + p_sum)
            s = model.NewIntVar(0, ub + want, f"short_{d}")
            if d == target_id:
                model.Add(bal + s >= want)  # 新合成 want 份，允许缺少
            else:
                model.Add(bal + s >= 0)
            shortage_vars[d] = s
            # 缺在越接近目标的档位越好（成本越低），其次缺口数量越少
            objective.append(s * (tier * 100 + 1))
        objective.append(sum(x.values()) if active_recipes else 0)
        model.Minimize(sum(objective))

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = time_limit_s
        solver.parameters.num_search_workers = 1
        status = solver.Solve(model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return {"ok": False, "reason": "求解失败"}

        missing = []
        for d, s in shortage_vars.items():
            n = solver.Value(s)
            if n > 0:
                dd = self.designs[d]
                missing.append({
                    "id": d, "name": dd["name"], "rarity": dd["rarity"], "star": dd.get("star"),
                    "tier": dd["tier"], "short": n, "owned": counts.get(d, 0),
                })
        missing.sort(key=lambda m: (-(m["tier"] or 0), m["name"].lower()))

        chosen: list[Recipe] = []
        for r in active_recipes:
            n = solver.Value(x[r.idx])
            if n > 0:
                chosen.extend([r] * n)
        chosen.sort(key=lambda r: (r.tier, r.to, r.a, r.b))
        steps = [{"a": r.a, "b": r.b, "to": r.to} for r in chosen]
        return {"ok": True, "missing": missing, "total_missing": sum(m["short"] for m in missing), "steps": steps}

    # ---------- 推荐 ----------

    def recommend(self, inventory: list[dict], limit: int = 30) -> list[dict]:
        """根据玩家现有船员，推荐能够立即合成的目标（1 步）。

        - 推荐卡片之间互不冲突：按优先级依次占用库存，同一份船员不会在两条推荐里重复使用；
        - 优先：未拥有的新船员 > 星级高 > 只用多余重复（合成后每种仍至少剩 1 份）> 消耗唯一份少。
        """
        counts: dict[int, int] = {}
        reserved: dict[int, int] = {}
        for row in inventory:
            try:
                d = int(row["design_id"])
                c = max(0, int(row.get("count", 0)))
                res = max(0, int(row.get("reserved", 0) or 0))
            except Exception:
                continue
            if d not in self.designs:
                continue
            counts[d] = counts.get(d, 0) + c
            reserved[d] = reserved.get(d, 0) + res
        avail = {d: max(0, c - min(reserved.get(d, 0), c)) for d, c in counts.items() if self.designs[d]["tier"] is not None}
        remaining = dict(avail)

        allowed_output_stars = {3, 4, 5, 7}
        candidates: list[dict] = []
        for r in self.recipes:
            if r.tier >= 6:
                continue
            out = self.designs[r.to]
            if out.get("star") not in allowed_output_stars:
                continue
            need: dict[int, int] = {r.a: 1}
            need[r.b] = need.get(r.b, 0) + 1
            if any(avail.get(d, 0) < q for d, q in need.items()):
                continue
            singletons = [d for d, q in need.items() if avail[d] - q < 1]
            candidates.append({
                "target": r.to, "a": r.a, "b": r.b, "_need": need,
                "duplicates_only": len(singletons) == 0,
                "singletons": singletons,
                "target_owned": counts.get(r.to, 0),
                "output_tier": out.get("tier") or 0,
            })
        candidates.sort(key=lambda x: (
            -int(x["target_owned"] == 0),
            -x["output_tier"],
            -int(x["duplicates_only"]),
            len(x["singletons"]),
            self.designs[x["target"]]["name"].lower(),
            x["a"], x["b"],
        ))
        chosen: list[dict] = []
        used_targets: set[int] = set()
        for cand in candidates:
            if len(chosen) >= limit:
                break
            if cand["target"] in used_targets:
                continue
            need = cand["_need"]
            if any(remaining.get(d, 0) < q for d, q in need.items()):
                continue  # 前面已选推荐占用了这些船员，不能重复使用
            for d, q in need.items():
                remaining[d] -= q
            used_targets.add(cand["target"])
            chosen.append(cand)
        return chosen

    # ---------- 求解 ----------

    def solve(
        self,
        inventory: list[dict],
        target_id: int,
        want: int = 1,
        time_limit_s: float = 15.0,
    ) -> SolveResult:
        """求解合成路径。

        inventory: [{"design_id": int, "count": int, "reserved": int(可选，保留不消耗的数量)}]
        target_id: 目标船员设计 ID
        want: 希望新合成出的目标数量（≥1）
        """
        if want < 1:
            return SolveResult(False, "合成数量至少为 1")

        target = self.designs.get(target_id)
        if target is None:
            return SolveResult(False, f"未知的船员设计 ID: {target_id}")
        if target["tier"] is None:
            return SolveResult(False, f"「{target['name']}」属于 {target['rarity']} 稀有度，不能通过合成获得")
        if target_id not in self.producible:
            return SolveResult(False, f"「{target['name']}」没有可用的合成配方（不可合成）")

        target_tier = target["tier"]
        # 只考虑输出档位 ≤ 目标档位的配方（即材料档位 < target_tier）
        active_recipes = [r for r in self.recipes if r.tier < target_tier]
        if not active_recipes:
            return SolveResult(False, "没有可用配方")

        # 整理库存
        counts: dict[int, int] = {}
        reserved: dict[int, int] = {}
        for row in inventory:
            try:
                d = int(row["design_id"])
                c = max(0, int(row.get("count", 0)))
                res = max(0, int(row.get("reserved", 0) or 0))
            except Exception:
                continue
            if d not in self.designs:
                continue
            counts[d] = counts.get(d, 0) + c
            reserved[d] = reserved.get(d, 0) + res
        avail: dict[int, int] = {}
        for d, c in counts.items():
            design = self.designs[d]
            if design["tier"] is None:
                continue  # Special 不能作为材料
            avail[d] = max(0, c - min(reserved.get(d, 0), c))

        total_avail = sum(avail.values())
        if total_avail < 2 and target_id not in avail:
            # 连两个可合成材料都没有（且没有别的途径）；仍交给模型判定，这里只做快速失败提示
            pass

        model = cp_model.CpModel()

        # 变量：每条配方执行次数
        # 上界：按"材料份数"估算（每执行一次至少消耗 2 份库存或产出，简单取总和上界）
        ub = total_avail + want * (2 ** target_tier) + 16
        x: dict[int, cp_model.IntVar] = {}
        for r in active_recipes:
            x[r.idx] = model.NewIntVar(0, ub, f"x_{r.idx}")

        # 按设计汇总消耗/产出表达式
        designs_in_scope: set[int] = set()
        for r in active_recipes:
            designs_in_scope.update((r.a, r.b, r.to))
        designs_in_scope.update(d for d in avail.keys() if self.designs[d]["tier"] is not None and self.designs[d]["tier"] < target_tier)
        designs_in_scope.add(target_id)

        consumed_expr: dict[int, object] = {}
        produced_expr: dict[int, object] = {}
        for d in designs_in_scope:
            consumed_expr[d] = []
            produced_expr[d] = []
        for r in active_recipes:
            var = x[r.idx]
            consumed_expr[r.a].append(var)
            if r.b == r.a:
                consumed_expr[r.a].append(var)  # 同一种消耗 2 份
            else:
                consumed_expr[r.b].append(var)
            produced_expr[r.to].append(var)

        final_vars: dict[int, cp_model.IntVar] = {}
        loss_terms: list[cp_model.IntVar] = []

        max_total = total_avail + want * (2 ** target_tier) + 32
        big_m = max_total + 1

        for d in designs_in_scope:
            design = self.designs[d]
            if design["tier"] is None:
                continue
            cons = sum(consumed_expr[d]) if consumed_expr[d] else 0
            prod = sum(produced_expr[d]) if produced_expr[d] else 0
            a = avail.get(d, 0)
            final = model.NewIntVar(0, max_total, f"final_{d}")
            model.Add(final == a - cons + prod)
            final_vars[d] = final

            if d == target_id:
                # 必须新合成出 want 份（扣除可能的消耗；目标档位不会再被消耗）
                model.Add(final >= a + want)
            else:
                # 对于原本有库存的设计，尽量保留至少 1 份
                if a > 0 and design["tier"] < target_tier:
                    y = model.NewBoolVar(f"lost_{d}")
                    # y = 1 → final == 0 被允许；y = 0 → final >= 1
                    model.Add(final >= 1 - big_m * y)
                    # 若 final == 0，则 y 必须为 1（否则上面约束会要求 final>=1）
                    loss_terms.append(y)

        steps_expr = sum(x[r.idx] for r in active_recipes) if active_recipes else 0
        # 目标：先尽量不把任何一种原有船员耗光，再最少操作步数
        big_weight = max_total + 10
        model.Minimize(big_weight * (sum(loss_terms) if loss_terms else 0) + steps_expr)

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = time_limit_s
        solver.parameters.num_search_workers = 1
        status = solver.Solve(model)

        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            if status == cp_model.INFEASIBLE:
                return SolveResult(False, "库存不足：现有船员无法合成出目标船员")
            return SolveResult(False, "求解超时，请减少库存或稍后重试")

        # 还原步骤，按材料档位从低到高排序
        chosen: list[Recipe] = []
        for r in active_recipes:
            n = solver.Value(x[r.idx])
            if n > 0:
                chosen.extend([r] * n)
        chosen.sort(key=lambda r: (r.tier, r.to, r.a, r.b))

        steps = [Step(a=r.a, b=r.b, to=r.to) for r in chosen]

        # 模拟库存变化
        state = dict(counts)
        consumed_count: dict[int, int] = {}
        for s in steps:
            state[s.a] = state.get(s.a, 0) - 1
            state[s.b] = state.get(s.b, 0) - 1
            state[s.to] = state.get(s.to, 0) + 1
            consumed_count[s.a] = consumed_count.get(s.a, 0) + 1
            consumed_count[s.b] = consumed_count.get(s.b, 0) + 1

        # 找出被 "用光可用份数" 的设计
        lost: list[int] = []
        for d, a in avail.items():
            if a > 0 and state.get(d, 0) <= reserved.get(d, 0):
                lost.append(d)

        final_counts = {d: state.get(d, 0) for d in set(counts) | {s.to for s in steps} if state.get(d, 0) != counts.get(d, 0)}

        return SolveResult(True, None, steps, consumed_count, final_counts, lost)
