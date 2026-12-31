"""从国际服公开 API 拉取装备/物品数据与图标，保存到 data/static/。

用法：
    .venv/bin/python scripts/fetch_item_data.py

输出：
- data/static/item_designs.json   全部物品设计（重点为 Equipment 类型：装备、材料等）
- data/static/item_images/{id}.png 物品图标（本地裁剪缓存）
"""

from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path

import httpx
import pssapi
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "static"
IMG_DIR = OUT_DIR / "item_images"
SERVER = "api.pixelstarships.com"
S3_BASE = "https://pixelstarships.s3.amazonaws.com/"


def classify(item_type: str, sub_type: str | None) -> str:
    """把物品归到界面筛选类别。"""
    sub = sub_type or ""
    if sub == "EquipmentWeapon":
        return "武器"
    if sub == "EquipmentHead":
        return "头部"
    if sub == "EquipmentBody":
        return "身体"
    if sub == "EquipmentLeg":
        return "腿部"
    if sub == "EquipmentAccessory":
        return "饰品"
    if sub == "EquipmentPet":
        return "宠物"
    if sub in ("Artifact",):
        return "材料"
    if item_type == "Equipment":
        return "其他"
    if item_type == "Craft":
        return "战机"
    if item_type == "Missile":
        return "导弹"
    if item_type == "Android":
        return "机器人"
    return item_type or "其他"


async def fetch() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    IMG_DIR.mkdir(parents=True, exist_ok=True)

    # 使用简体中文本地化：拉取中文物品名称与描述
    client = pssapi.PssApiClient(production_server=SERVER, language_key="zh-Hans")
    designs = await client.item_service.list_item_designs()
    sprites = await client.file_service.list_sprites()
    files = await client.file_service.list_files()
    sprite_by_id = {s.id: s for s in sprites}
    file_by_id = {f.id: f for f in files}

    out: dict[str, dict] = {}
    jobs: list[tuple[int, int, tuple[int, int, int, int]]] = []
    for d in designs:
        item_type = str(getattr(d, "item_type", "") or "")
        sub_type = getattr(d, "item_sub_type", None)
        sub_type = str(sub_type) if sub_type is not None else None
        rec = {
            "id": d.item_design_id,
            "name": d.item_design_name,
            "name_en": getattr(d, "item_design_name_en", None) or d.item_design_name,
            "type": item_type,
            "sub_type": sub_type,
            "category": classify(item_type, sub_type),
            "rarity": getattr(d, "rarity", None),
            "description": getattr(d, "item_design_description", None) or "",
            "level": getattr(d, "level", None),
            "min_ship_level": getattr(d, "min_ship_level", None),
            "enhancement_type": getattr(d, "enhancement_type", None),
            "enhancement_value": getattr(d, "enhancement_value", None),
            "ingredients": (getattr(d, "ingredients", None) or "").strip() or None,
            "mineral_cost": getattr(d, "mineral_cost", 0) or 0,
            "gas_cost": getattr(d, "gas_cost", 0) or 0,
            "manufacture_cost": getattr(d, "manufacture_cost", None),
            "build_time": getattr(d, "build_time", 0) or 0,
            "image_sprite_id": getattr(d, "image_sprite_id", 0) or 0,
            "logo_sprite_id": getattr(d, "logo_sprite_id", 0) or 0,
            "market_price": getattr(d, "market_price", 0) or 0,
            "fair_price": getattr(d, "fair_price", 0) or 0,
            "item_space": getattr(d, "item_space", 0) or 0,
            "max_count": getattr(d, "max_count", 0) or 0,
        }
        out[str(d.item_design_id)] = rec

        if item_type == "Equipment":
            sp = sprite_by_id.get(rec["image_sprite_id"]) or sprite_by_id.get(rec["logo_sprite_id"])
            if sp:
                jobs.append((d.item_design_id, sp.image_file_id, (sp.x, sp.y, sp.width, sp.height)))

    (OUT_DIR / "item_designs.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"item designs: {len(out)}", flush=True)

    file_ids = sorted({j[1] for j in jobs})
    print(f"icon jobs: {len(jobs)}, image files: {len(file_ids)}", flush=True)
    sem = asyncio.Semaphore(8)
    images: dict[int, Image.Image] = {}
    failed: set[int] = set()

    async with httpx.AsyncClient(timeout=60, headers={"User-Agent": "pss-local-tool/0.1"}) as http:
        async def load_file(fid: int) -> None:
            f = file_by_id.get(fid)
            if not f or not f.aws_filename:
                failed.add(fid)
                return
            async with sem:
                try:
                    r = await http.get(S3_BASE + f.aws_filename)
                    if r.status_code != 200:
                        failed.add(fid)
                        return
                    images[fid] = Image.open(io.BytesIO(r.content)).convert("RGBA")
                except Exception as e:
                    failed.add(fid)
                    print("  download failed", fid, str(e)[:60], flush=True)

        await asyncio.gather(*(load_file(fid) for fid in file_ids))

    ok = 0
    for item_id, file_id, (x, y, w, h) in jobs:
        src = images.get(file_id)
        if src is None:
            continue
        try:
            src.crop((x, y, x + w, y + h)).save(IMG_DIR / f"{item_id}.png", format="PNG", optimize=True)
            ok += 1
        except Exception as e:
            print("  crop failed", item_id, str(e)[:60], flush=True)

    total_bytes = sum(p.stat().st_size for p in IMG_DIR.glob("*.png"))
    print(f"icons saved: {ok}/{len(jobs)}, failed_files={len(failed)}, total={total_bytes/1024:.1f} KB", flush=True)


if __name__ == "__main__":
    asyncio.run(fetch())
