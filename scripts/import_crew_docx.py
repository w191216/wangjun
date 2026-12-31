"""把两个 Word 文档导入为工具用的静态数据：

1. PSS-CRS.docx（船员资料表）
   → data/static/crew_details.json  每个船员的中文名、属性、技能、团队效果
   → data/static/crew_teams.json    34 个团队及成员
2. 萌新10级流派选择.docx（攻略）
   → data/static/level10_guide.json 按顺序排列的文字/图片
   → data/static/guide_images/*.jpg 压缩后的攻略配图

用法：
    .venv/bin/python scripts/import_crew_docx.py
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET

from docx import Document
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "static"
GUIDE_IMG_DIR = OUT / "guide_images"

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
V = "urn:schemas-microsoft-com:vml"

STAT_KEYS = [
    ("hp", "生命值"),
    ("attack", "攻击"),
    ("pilot", "导航"),
    ("science", "科学"),
    ("engineering", "工程"),
    ("repair", "维修"),
    ("weapon", "武器"),
    ("fire_resist", "火抗"),
    ("speed", "速度"),
    ("training_cap", "训练上限"),
    ("equipment", "装备栏"),
]


def clean(s: str) -> str:
    return re.sub(r"[ \t]+", " ", (s or "").replace("\u00a0", " ")).strip()


def parse_skill(raw: str) -> tuple[str, str]:
    raw = clean(raw)
    if not raw:
        return "", ""
    # 文档里常见两种分隔：换行（中文名\n英文名）或 " / "
    lines = [x.strip() for x in re.split(r"\n+", raw) if x.strip()]
    if len(lines) >= 2:
        return lines[0], " ".join(lines[1:])
    parts = re.split(r"\s+/\s+", raw, maxsplit=1)
    if len(parts) == 2:
        return parts[0].strip(), parts[1].strip()
    return raw, ""


def parse_skill_desc(raw: str) -> tuple[str, str]:
    raw = clean(raw).replace("\n", " ")
    if not raw:
        return "", ""
    raw = re.sub(r"^当前[：:]\s*", "", raw)
    m = re.split(r"\s*(?:/\s*)?上限[：:]\s*", raw, maxsplit=1)
    if len(m) == 2:
        return m[0].strip(), m[1].strip()
    return raw.strip(), ""


def import_crew_details() -> None:
    doc = Document(str(ROOT / "PSS-CRS.docx"))
    t0, t1 = doc.tables[0], doc.tables[1]

    details: dict[str, dict] = {}
    for row in t0.rows[1:]:
        c = [clean(x.text) for x in row.cells]
        if not c[0].isdigit():
            continue
        cid = int(c[0])
        skill_cn, skill_en = parse_skill(c[15])
        desc_cn, desc_max = parse_skill_desc(c[17].replace("\n", " "))
        details[str(cid)] = {
            "id": cid,
            "cn_name": c[1],
            "en_name": c[2],
            "star_label": c[3],
            "stats": {k: c[4 + i] for i, (k, _) in enumerate(STAT_KEYS)},
            "skill": {
                "name_cn": skill_cn,
                "name_en": skill_en,
                "strength": c[16],
                "desc": desc_cn,
                "desc_max": desc_max,
            },
            "team_name": None,
            "team": None,
        }

    teams: dict[str, dict] = {}
    team_members: dict[str, list[int]] = defaultdict(list)
    team_records: dict[str, list[dict]] = defaultdict(list)
    for row in t1.rows[1:]:
        c = [clean(x.text) for x in row.cells]
        if not c[0].isdigit():
            continue
        cid = int(c[0])
        tname = c[4]
        if not tname or tname == "无":
            continue
        rec = {
            "size": c[5],
            "effect": c[6],
            "trigger": c[7],
            "mechanics": c[8],
        }
        team_records[tname].append(rec)
        team_members[tname].append(cid)
        if str(cid) in details:
            details[str(cid)]["team_name"] = tname
            details[str(cid)]["team"] = rec

    for tname, recs in team_records.items():
        # 同一团队的公共描述取出现次数最多的一条
        key = Counter((r["size"], r["effect"], r["trigger"], r["mechanics"]) for r in recs).most_common(1)[0][0]
        teams[tname] = {
            "name": tname,
            "size": key[0],
            "effect": key[1],
            "trigger": key[2],
            "mechanics": key[3],
            "members": sorted(set(team_members[tname])),
            "count": len(set(team_members[tname])),
        }

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "crew_details.json").write_text(json.dumps(details, ensure_ascii=False, indent=1), encoding="utf-8")
    (OUT / "crew_teams.json").write_text(
        json.dumps(sorted(teams.values(), key=lambda t: (-t["count"], t["name"])), ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    print(f"crew_details: {len(details)}, teams: {len(teams)}, members: {sum(t['count'] for t in teams.values())}", flush=True)


def import_guide() -> None:
    path = ROOT / "萌新10级流派选择.docx"
    z = zipfile.ZipFile(path)
    doc_xml = z.read("word/document.xml")
    rels_xml = z.read("word/_rels/document.xml.rels")
    rels_root = ET.fromstring(rels_xml)
    rels = {}
    for rel in rels_root:
        rid = rel.attrib.get("Id")
        target = rel.attrib.get("Target")
        if rid and target:
            rels[rid] = target

    root = ET.fromstring(doc_xml)
    body = root.find(f"{{{W}}}body")

    GUIDE_IMG_DIR.mkdir(parents=True, exist_ok=True)
    for old in GUIDE_IMG_DIR.glob("*.jpg"):
        old.unlink()

    sections: list[dict] = []
    img_no = 0
    seen_media: dict[str, str] = {}

    def extract_image(target: str) -> str | None:
        nonlocal img_no
        if target in seen_media:
            return seen_media[target]
        member = "word/" + target.lstrip("/")
        raw = None
        try:
            raw = z.read(member)
        except Exception as e:
            # CRC 校验失败：绕过 CRC，直接解压原始 deflate 数据
            try:
                import struct
                import zlib

                info = z.getinfo(member)
                with open(path, "rb") as fh:
                    fh.seek(info.header_offset)
                    hdr = fh.read(30)
                    fn_len, ex_len = struct.unpack("<HH", hdr[26:30])
                    fh.seek(info.header_offset + 30 + fn_len + ex_len)
                    comp = fh.read(info.compress_size)
                raw = zlib.decompressobj(-15).decompress(comp)
                print(f"  recovered image {member} (CRC mismatch bypassed)", flush=True)
            except Exception as e2:
                print(f"  skip broken image {member}: {type(e).__name__} / recover:{type(e2).__name__}", flush=True)
                return None
        try:
            im = Image.open(io.BytesIO(raw)).convert("RGB")
            im.thumbnail((1400, 1400))
            img_no += 1
            name = f"{img_no:02d}.jpg"
            im.save(GUIDE_IMG_DIR / name, format="JPEG", quality=82, optimize=True)
            seen_media[target] = name
            return name
        except Exception as e:
            print(f"  skip unreadable image {member}: {e}", flush=True)
            return None

    def para_parts(p: ET.Element):
        text_parts = []
        images = []
        for node in p.iter():
            if node.tag == f"{{{W}}}t":
                text_parts.append(node.text or "")
            elif node.tag == f"{{{A}}}blip":
                rid = node.attrib.get(f"{{{R}}}embed")
                if rid and rid in rels:
                    images.append(rels[rid])
            elif node.tag == f"{{{V}}}imagedata":
                rid = node.attrib.get(f"{{{R}}}id")
                if rid and rid in rels:
                    images.append(rels[rid])
        return clean("".join(text_parts)), images

    for child in body:
        if child.tag == f"{{{W}}}p":
            text, imgs = para_parts(child)
            if text:
                kind = "p"
                if sections and sections[-1]["type"] in ("p", "heading"):
                    # 短句且以冒号结尾 → 小标题
                    if len(text) <= 16 and text.endswith((":", "：", "！")) and ("：" in text or ":" in text or text in ("案例:", "人物搭配:")):
                        kind = "heading"
                sections.append({"type": kind, "text": text})
            for tgt in imgs:
                fn = extract_image(tgt)
                if fn:
                    sections.append({"type": "image", "src": f"/guide-images/{fn}"})
        elif child.tag == f"{{{W}}}tbl":
            for p in child.iter(f"{{{W}}}p"):
                text, imgs = para_parts(p)
                if text:
                    sections.append({"type": "p", "text": text})

    # 首页大标题不重复显示
    sections = [s for s in sections if not (s["type"] == "p" and s.get("text") == "萌新10级流派选择")]
    (OUT / "level10_guide.json").write_text(json.dumps(sections, ensure_ascii=False, indent=1), encoding="utf-8")
    print(
        f"guide sections: {len(sections)}, images: {img_no}",
        flush=True,
    )


if __name__ == "__main__":
    import_crew_details()
    import_guide()
