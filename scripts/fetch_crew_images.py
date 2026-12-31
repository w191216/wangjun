"""从官方素材目录下载船员头像并裁剪保存到 data/static/crew_images/{design_id}.png，
同时更新 data/static/character_designs.json（补充 star 星级与 profile_sprite_id）。

用法：
    .venv/bin/python scripts/fetch_crew_images.py

数据来源（国际服公开 API / 官方 S3 素材）：
- CharacterService/ListAllCharacterDesigns2 → profile_sprite_id
- FileService/ListSprites2 → 头像 sprite 在图集中的位置 (image_file_id, x, y, width, height)
- FileService/ListFiles4 → image_file_id 对应的 S3 文件名
- https://pixelstarships.s3.amazonaws.com/{aws_filename} → 原始图集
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
IMG_DIR = OUT_DIR / "crew_images"
SERVER = "api.pixelstarships.com"
S3_BASE = "https://pixelstarships.s3.amazonaws.com/"

# 星级（与社区站 PixyShip 的 rarity_order 一致）
STAR_BY_RARITY = {
    "Common": 1,
    "Elite": 2,
    "Unique": 3,
    "Epic": 4,
    "Hero": 5,
    "Special": 6,
    "Legendary": 7,
}
NON_PRESTIGE_RARITIES = {"Legendary", "Special"}


async def fetch() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    IMG_DIR.mkdir(parents=True, exist_ok=True)

    client = pssapi.PssApiClient(production_server=SERVER)
    designs = await client.character_service.list_all_character_designs()
    sprites = await client.file_service.list_sprites()
    files = await client.file_service.list_files()

    sprite_by_id = {s.id: s for s in sprites}
    file_by_id = {f.id: f for f in files}

    design_map: dict[str, dict] = {}
    for d in designs:
        rarity = str(getattr(d, "rarity", "") or "")
        design_map[str(d.character_design_id)] = {
            "character_design_id": d.character_design_id,
            "character_design_name": d.character_design_name,
            "rarity": rarity,
            "star": STAR_BY_RARITY.get(rarity),
            "special_ability_type": getattr(d, "special_ability_type", None),
            "collection_design_id": getattr(d, "collection_design_id", None),
            "min_ship_level": getattr(d, "min_ship_level", None),
            "profile_sprite_id": getattr(d, "profile_sprite_id", None),
        }

    # 按图集分组，每个图集只下载一次
    jobs: list[tuple[int, int, tuple[int, int, int, int]]] = []
    for d in designs:
        sprite = sprite_by_id.get(getattr(d, "profile_sprite_id", None))
        if not sprite:
            continue
        jobs.append((d.character_design_id, sprite.image_file_id, (sprite.x, sprite.y, sprite.width, sprite.height)))

    file_ids = sorted({j[1] for j in jobs})
    print(f"designs={len(designs)} jobs={len(jobs)} image_files={len(file_ids)}", flush=True)

    sem = asyncio.Semaphore(8)
    images: dict[int, Image.Image] = {}
    failed_files: set[int] = set()

    async with httpx.AsyncClient(timeout=60, headers={"User-Agent": "pss-local-tool/0.1"}) as http:
        async def load_file(fid: int) -> None:
            f = file_by_id.get(fid)
            if not f or not f.aws_filename:
                failed_files.add(fid)
                return
            async with sem:
                try:
                    r = await http.get(S3_BASE + f.aws_filename)
                    if r.status_code != 200:
                        failed_files.add(fid)
                        return
                    img = Image.open(io.BytesIO(r.content)).convert("RGBA")
                    images[fid] = img
                except Exception as e:
                    print("  download failed", fid, f.aws_filename, str(e)[:80], flush=True)
                    failed_files.add(fid)

        await asyncio.gather(*(load_file(fid) for fid in file_ids))

    ok = 0
    for design_id, file_id, (x, y, w, h) in jobs:
        src = images.get(file_id)
        if src is None:
            continue
        try:
            box = (x, y, x + w, y + h)
            crop = src.crop(box)
            crop.save(IMG_DIR / f"{design_id}.png", format="PNG", optimize=True)
            ok += 1
        except Exception as e:
            print("  crop failed", design_id, str(e)[:80], flush=True)

    (OUT_DIR / "character_designs.json").write_text(
        json.dumps(design_map, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    total_bytes = sum(p.stat().st_size for p in IMG_DIR.glob("*.png"))
    print(f"saved images: {ok}/{len(designs)}, failed_files={len(failed_files)}, total={total_bytes/1024:.1f} KB", flush=True)


if __name__ == "__main__":
    asyncio.run(fetch())
