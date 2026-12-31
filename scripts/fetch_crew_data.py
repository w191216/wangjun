"""从国际服公开 API 拉取船员设计数据与合成（Prestige）配方，保存到 data/static/。

用法：
    .venv/bin/python scripts/fetch_crew_data.py

无需登录。输出的两个文件作为船员合成模块的本地基础数据：
- data/static/character_designs.json : 557 个船员设计（名称、稀有度等）
- data/static/prestige_recipes.json  : 去重后的配方列表 [{a, b, to}]（a<=b）
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pssapi

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "static"
SERVER = "api.pixelstarships.com"

# 不能参与合成的稀有度（API 报错：Cannot prestige legendary and special characters.）
NON_PRESTIGE_RARITIES = {"Legendary", "Special"}


async def fetch() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    client = pssapi.PssApiClient(production_server=SERVER)

    designs = await client.character_service.list_all_character_designs()
    design_map = {
        str(d.character_design_id): {
            "character_design_id": d.character_design_id,
            "character_design_name": d.character_design_name,
            "rarity": d.rarity,
            "special_ability_type": getattr(d, "special_ability_type", None),
            "collection_design_id": getattr(d, "collection_design_id", None),
            "min_ship_level": getattr(d, "min_ship_level", None),
        }
        for d in designs
    }
    (OUT_DIR / "character_designs.json").write_text(
        json.dumps(design_map, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    print(f"character designs: {len(design_map)}", flush=True)

    query_ids = [
        int(i) for i, v in design_map.items() if v["rarity"] not in NON_PRESTIGE_RARITIES
    ]
    sem = asyncio.Semaphore(5)
    recipes: dict[tuple[int, int], int] = {}

    async def one(cid: int) -> None:
        async with sem:
            try:
                rows = await client.character_service.prestige_character_from(cid)
            except Exception as e:  # 单个失败不影响整体
                print(f"  prestige {cid} failed: {str(e)[:80]}", flush=True)
                return
            for p in rows:
                a, b = sorted((p.character_design_id_1, p.character_design_id_2))
                recipes[(a, b)] = p.to_character_design_id

    await asyncio.gather(*(one(cid) for cid in query_ids))
    out = [{"a": a, "b": b, "to": t} for (a, b), t in sorted(recipes.items())]
    (OUT_DIR / "prestige_recipes.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    print(f"prestige recipes: {len(out)}", flush=True)


if __name__ == "__main__":
    asyncio.run(fetch())
