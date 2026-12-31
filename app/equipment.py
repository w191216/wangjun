"""装备 / 物品数据与合成（制造）路径计算。

数据来自 scripts/fetch_item_data.py 生成的 data/static/item_designs.json：
- 物品字段：名称、类型/子类型、分类、稀有度、描述、属性加成、配方（ingredients 形如 "103x6|101x5"）、
  矿物/气体消耗、建造时间、图标 sprite 等。
- 合成路径：根据 ingredients 递归展开（材料本身可合成时继续向下展开），并汇总基础材料、总消耗与操作步骤。
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data" / "static"

CATEGORY_ORDER = ["武器", "头部", "身体", "腿部", "饰品", "宠物", "材料", "其他"]

import re as _re

# 月赛 / 活动 / 限定类装备的名称特征（这些通常较难获取，排在后面）
_LIMITED_RE = _re.compile(
    r"(^\s*(19|20)\d{2})|((19|20)\d{2}\s*(Class|Division|Season|Champion))|赛区|赛季|锦标赛|联赛|冠军|Ethereal|以太|皮肤|Skin|奖励箱|圣诞|万圣|春节|活动|限定",
    _re.IGNORECASE,
)


def is_limited_name(name: str | None) -> bool:
    return bool(_LIMITED_RE.search(name or ""))


def obtain_rank(category: str | None, rarity: str | None, craftable: bool, limited: bool) -> int:
    """获取难度排序：数值越小越常见/越容易获取。
    非限定：按品质从低到高（普通 → 传奇）；
    月赛/活动/限定：统一排到后面（+10）。
    """
    star = STAR_BY_RARITY.get(rarity or "", 8)
    return (10 if limited else 0) + star

STAR_BY_RARITY = {
    "Common": 1,
    "Elite": 2,
    "Unique": 3,
    "Epic": 4,
    "Hero": 5,
    "Special": 6,
    "Legendary": 7,
}
RARITY_ORDER = ["Common", "Elite", "Unique", "Epic", "Hero", "Special", "Legendary"]

ENHANCEMENT_LABELS = {
    "Attack": "攻击",
    "Hp": "生命",
    "HP": "生命",
    "Pilot": "导航",
    "Science": "科学",
    "Engineering": "工程",
    "Engine": "引擎",
    "Repair": "维修",
    "Weapon": "武器",
    "FireResistance": "火抗",
    "Stamina": "耐力",
    "Ability": "能力",
    "FreezeAttackSkill": "冰冻攻击",
    "Speed": "速度",
    "None": "无",
}
# 属性筛选展示顺序
ENHANCEMENT_ORDER = ["Weapon", "Ability", "Stamina", "Pilot", "Attack", "Hp", "Science", "Engine", "Repair", "FireResistance", "FreezeAttackSkill"]


def parse_ingredients(raw: str | None) -> list[tuple[int, int]]:
    """'103x6|101x5' -> [(103, 6), (101, 5)]"""
    if not raw:
        return []
    out: list[tuple[int, int]] = []
    for part in re.split(r"[|,;\s]+", raw.strip()):
        m = re.fullmatch(r"(\d+)[xX*](\d+)", part)
        if m:
            out.append((int(m.group(1)), int(m.group(2))))
    return out


class ItemCatalog:
    def __init__(self, data_dir: Path = DATA_DIR) -> None:
        path = data_dir / "item_designs.json"
        self.items: dict[int, dict] = {}
        if path.exists():
            raw = json.loads(path.read_text(encoding="utf-8"))
            for k, v in raw.items():
                self.items[int(v.get("id", k))] = v
        # 配方解析缓存
        self._ings: dict[int, list[tuple[int, int]]] = {i: parse_ingredients(d.get("ingredients")) for i, d in self.items.items()}
        # 被谁用作材料
        self._used_by: dict[int, list[tuple[int, int]]] = {}
        for iid, ings in self._ings.items():
            for cid, qty in ings:
                self._used_by.setdefault(cid, []).append((iid, qty))
        self.equipment_ids = [i for i, d in self.items.items() if d.get("type") == "Equipment"]

    # ---------- 基础 ----------
    def _brief(self, item_id: int, qty: int | None = None) -> dict:
        d = self.items.get(item_id)
        if not d:
            return {"id": item_id, "name": f"#{item_id}", "category": "其他", "rarity": "Unknown"}
        out = {
            "id": item_id,
            "name": d.get("name"),
            "name_en": d.get("name_en"),
            "category": d.get("category"),
            "sub_type": d.get("sub_type"),
            "rarity": d.get("rarity"),
            "star": STAR_BY_RARITY.get(str(d.get("rarity") or "")),
            "enhancement_type": d.get("enhancement_type"),
            "enhancement_value": d.get("enhancement_value"),
            "craftable": bool(self._ings.get(item_id)),
            "limited": is_limited_name(d.get("name")),
        }
        if qty is not None:
            out["qty"] = qty
        return out

    def equipment_list(self) -> dict:
        items = []
        cat_counts: dict[str, int] = {}
        rarity_counts: dict[str, int] = {}
        enh_counts: dict[str, int] = {}
        for iid in self.equipment_ids:
            d = self.items[iid]
            b = self._brief(iid)
            b["type"] = d.get("type")
            b["level"] = d.get("level")
            b["min_ship_level"] = d.get("min_ship_level")
            b["obtain_rank"] = obtain_rank(d.get("category"), d.get("rarity"), b["craftable"], b["limited"])
            items.append(b)
            cat_counts[b["category"]] = cat_counts.get(b["category"], 0) + 1
            rarity_counts[b["rarity"]] = rarity_counts.get(b["rarity"], 0) + 1
            et = b.get("enhancement_type")
            if et and str(et) != "None":
                enh_counts[str(et)] = enh_counts.get(str(et), 0) + 1
        items.sort(key=lambda x: (
            x["obtain_rank"],
            0 if x["craftable"] else 1,
            CATEGORY_ORDER.index(x["category"]) if x["category"] in CATEGORY_ORDER else 99,
            x["name"].lower(),
        ))
        return {
            "items": items,
            "category_counts": cat_counts,
            "rarity_counts": rarity_counts,
            "enhancement_counts": enh_counts,
            "enhancement_order": ENHANCEMENT_ORDER,
            "enhancement_labels": ENHANCEMENT_LABELS,
            "rarity_order": RARITY_ORDER,
            "total": len(items),
        }

    # ---------- 合成路径分析 ----------
    def _analyze(self, item_id: int, times: int, visiting: frozenset[int]) -> dict:
        """递归汇总：基础材料、总消耗、合成步骤（后序，先合材料再合成品）。"""
        d = self.items.get(item_id)
        if not d:
            return {"base": {item_id: times}, "mineral": 0, "gas": 0, "steps": [], "craftable": False}
        ings = self._ings.get(item_id, [])
        craftable = bool(ings) and item_id not in visiting
        mineral = int(d.get("mineral_cost") or 0) * times if craftable else 0
        gas = int(d.get("gas_cost") or 0) * times if craftable else 0
        if not craftable:
            return {"base": {item_id: times}, "mineral": 0, "gas": 0, "steps": [], "craftable": False}

        base: dict[int, int] = {}
        steps: list[dict] = []
        next_visiting = visiting | {item_id}
        for cid, cqty in ings:
            sub = self._analyze(cid, cqty * times, next_visiting)
            mineral += sub["mineral"]
            gas += sub["gas"]
            for bid, bq in sub["base"].items():
                base[bid] = base.get(bid, 0) + bq
            steps.extend(sub["steps"])
        steps.append(
            {
                **self._brief(item_id),
                "times": times,
                "ingredients": [self._brief(cid, cqty * times) for cid, cqty in ings],
                "mineral": int(d.get("mineral_cost") or 0) * times,
                "gas": int(d.get("gas_cost") or 0) * times,
                "build_time": int(d.get("build_time") or 0),
            }
        )
        return {"base": base, "mineral": mineral, "gas": gas, "steps": steps, "craftable": True}

    def _tree(self, item_id: int, qty: int, visiting: frozenset[int], depth: int = 0) -> dict:
        d = self.items.get(item_id)
        ings = self._ings.get(item_id, [])
        craftable = bool(ings) and item_id not in visiting and depth < 8
        node = self._brief(item_id, qty)
        node["mineral_cost"] = int((d or {}).get("mineral_cost") or 0) if craftable else 0
        node["gas_cost"] = int((d or {}).get("gas_cost") or 0) if craftable else 0
        node["children"] = []
        if craftable:
            for cid, cqty in ings:
                node["children"].append(self._tree(cid, cqty * qty, visiting | {item_id}, depth + 1))
        return node

    def item_detail(self, item_id: int) -> dict:
        d = self.items.get(item_id)
        if not d:
            raise KeyError(item_id)
        ings = self._ings.get(item_id, [])
        craftable = bool(ings) and item_id not in ings  # 防止自引用
        detail = {
            **self._brief(item_id),
            "description": d.get("description") or "",
            "level": d.get("level"),
            "min_ship_level": d.get("min_ship_level"),
            "mineral_cost": int(d.get("mineral_cost") or 0),
            "gas_cost": int(d.get("gas_cost") or 0),
            "build_time": int(d.get("build_time") or 0),
            "market_price": int(d.get("market_price") or 0),
            "fair_price": int(d.get("fair_price") or 0),
            "item_space": d.get("item_space"),
        }
        if craftable:
            analysis = self._analyze(item_id, 1, frozenset())
            base_list = []
            for bid, q in analysis["base"].items():
                b = self._brief(bid, q)
                base_list.append(b)
            base_list.sort(key=lambda x: (CATEGORY_ORDER.index(x["category"]) if x["category"] in CATEGORY_ORDER else 99, x["name"].lower()))
            detail.update(
                {
                    "direct_ingredients": [self._brief(cid, cqty) for cid, cqty in ings],
                    "tree": self._tree(item_id, 1, frozenset()),
                    "base_materials": base_list,
                    "steps": analysis["steps"],
                    "total_mineral": analysis["mineral"],
                    "total_gas": analysis["gas"],
                    "total_build_time": sum(s["build_time"] * s["times"] for s in analysis["steps"]),
                }
            )
        else:
            detail.update({"direct_ingredients": [], "tree": None, "base_materials": [], "steps": [], "total_mineral": 0, "total_gas": 0, "total_build_time": 0})

        used_by = []
        for uid, qty in self._used_by.get(item_id, []):
            b = self._brief(uid, qty)
            used_by.append(b)
        used_by.sort(key=lambda x: x["name"].lower())
        detail["used_by"] = used_by
        return detail
