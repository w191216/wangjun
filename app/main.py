"""PSS Assistant 本地后端：FastAPI + 静态前端。"""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import pss_auth
from .crew_synthesis import CrewCatalog
from .equipment import ItemCatalog
from .pss_auth import PssAuthError

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "app" / "static"
CREW_IMG_DIR = ROOT / "data" / "static" / "crew_images"
GUIDE_IMG_DIR = ROOT / "data" / "static" / "guide_images"
ITEM_IMG_DIR = ROOT / "data" / "static" / "item_images"

catalog = CrewCatalog()
item_catalog = ItemCatalog()

app = FastAPI(title="PSS Assistant", version="0.1.0")


@app.middleware("http")
async def no_cache_static(request, call_next):
    """本地工具：避免浏览器缓存旧版前端文件，更新后刷新即可生效。"""
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.startswith("/static/") or path.startswith("/crew-images/") or path.startswith("/guide-images/") or path.startswith("/item-images/"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if CREW_IMG_DIR.exists():
    app.mount("/crew-images", StaticFiles(directory=str(CREW_IMG_DIR)), name="crew-images")
if GUIDE_IMG_DIR.exists():
    app.mount("/guide-images", StaticFiles(directory=str(GUIDE_IMG_DIR)), name="guide-images")
if ITEM_IMG_DIR.exists():
    app.mount("/item-images", StaticFiles(directory=str(ITEM_IMG_DIR)), name="item-images")


class InventoryItem(BaseModel):
    design_id: int
    count: int = Field(default=1, ge=0)
    reserved: int = Field(default=0, ge=0)


class SolveRequest(BaseModel):
    inventory: list[InventoryItem] = Field(default_factory=list)
    target_id: int
    want: int = Field(default=1, ge=1)


class MissingRequest(BaseModel):
    inventory: list[InventoryItem] = Field(default_factory=list)
    target_id: int
    want: int = Field(default=1, ge=1)


class BuildRecommendRequest(BaseModel):
    inventory: list[InventoryItem] = Field(default_factory=list)
    build_id: str


class PriorityGoal(BaseModel):
    design_id: int
    count: int = Field(default=1, ge=1, le=20)


class PlanRequest(BaseModel):
    inventory: list[InventoryItem] = Field(default_factory=list)
    build_id: str | None = None
    allow_loss: bool = False
    priority_goals: list[PriorityGoal] = Field(default_factory=list)
    protected_ids: list[int] = Field(default_factory=list)


class RecommendRequest(BaseModel):
    inventory: list[InventoryItem] = Field(default_factory=list)
    limit: int = Field(default=30, ge=1, le=100)


class LoginRequest(BaseModel):
    email: str
    password: str


def _brief(design_id: int) -> dict:
    d = catalog.designs.get(design_id)
    if not d:
        return {"id": design_id, "name": f"#{design_id}", "cn_name": f"#{design_id}", "rarity": "Unknown"}
    return {
        "id": d["id"],
        "name": d["name"],
        "cn_name": d.get("cn_name") or d["name"],
        "ingame_name": d.get("ingame_name"),
        "rarity": d["rarity"],
        "star": d.get("star"),
        "tier": d["tier"],
    }


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "designs": len(catalog.designs),
        "recipes": len(catalog.recipes),
        "producible": len(catalog.producible),
    }


@app.get("/api/crew/designs")
def crew_designs() -> dict:
    designs = catalog.design_list()
    counts: dict[str, int] = {}
    for d in designs:
        counts[d["rarity"]] = counts.get(d["rarity"], 0) + 1
    return {"designs": designs, "rarity_counts": counts}


@app.get("/api/crew/{design_id}/recipes")
def crew_recipes(design_id: int) -> dict:
    if design_id not in catalog.designs:
        raise HTTPException(status_code=404, detail="未知的船员设计 ID")
    out = catalog.recipes_for(design_id)
    out["detail"] = catalog.design_detail(design_id)
    return out


@app.get("/api/teams")
def crew_teams() -> dict:
    teams = []
    for t in catalog.teams:
        teams.append(
            {
                "name": t["name"],
                "size": t["size"],
                "effect": t["effect"],
                "trigger": t["trigger"],
                "mechanics": t["mechanics"],
                "count": t["count"],
                "members": [_brief(mid) for mid in t["members"] if mid in catalog.designs],
            }
        )
    return {"teams": teams, "total": len(teams)}


@app.get("/api/guide")
def level10_guide() -> dict:
    return {"title": "萌新10级流派选择", "sections": catalog.guide}


@app.get("/api/builds")
def builds_data() -> dict:
    return catalog.builds


TRAIN_STATS = [
    ("hp", "生命", "hp"),
    ("attack", "攻击", "attack"),
    ("pilot", "导航", "pilot"),
    ("science", "科学", "science"),
    ("engineering", "工程", "engineering"),
    ("repair", "维修", "repair"),
    ("weapon", "武器", "weapon"),
    ("ability", "能力", None),
    ("stamina", "耐力", None),
]


def _pair_nums(v) -> tuple[float | None, float | None]:
    """解析 'a / b' 或单值 → (初始值, 满级值)。"""
    if v is None:
        return None, None
    t = str(v).strip()
    if not t:
        return None, None
    try:
        if "/" in t:
            a, b = t.split("/", 1)
            return float(a.strip()), float(b.strip())
        x = float(t)
        return x, x
    except Exception:
        return None, None


@app.get("/api/training")
async def training_overview() -> dict:
    """读取账号下每名船员的训练上限（TrainingCapacity）与训练进度/效果。"""
    try:
        raw = await pss_auth.fetch_characters()
    except PssAuthError as e:
        raise HTTPException(status_code=400, detail=str(e))
    chars = []
    for x in raw.get("details", []):
        did = int(x["design_id"])
        d = catalog.designs.get(did) or {}
        stats = d.get("stats") or {}
        skill = d.get("skill") or {}
        try:
            cap = int(float(stats.get("training_cap")))
        except Exception:
            cap = 0
        imps = x.get("improvements") or {}
        used = sum(float(v or 0) for v in imps.values())
        used_int = int(used) if float(used).is_integer() else round(used, 1)
        remaining = max(0, cap - used)
        effects = []
        effects_all = []
        for key, label, stat_key in TRAIN_STATS:
            val = float(imps.get(key) or 0)
            base_max = None
            boosted_max = None
            if stat_key:
                _, base_max = _pair_nums(stats.get(stat_key))
            elif key == "ability":
                _, base_max = _pair_nums(skill.get("strength"))
            if base_max is not None:
                boosted_max = round(base_max * (100 + val) / 100, 2)
            entry = {
                "key": key, "label": label, "value": val,
                "base_max": base_max,
                "boosted_max": boosted_max,
            }
            effects_all.append(entry)
            if val > 0:
                effects.append(entry)
        chars.append({
            "character_id": x.get("character_id"),
            "design_id": did,
            "name": x.get("name") or "",
            "cn_name": d.get("cn_name") or d.get("name") or f"#{did}",
            "rarity": d.get("rarity"),
            "star": d.get("star"),
            "level": int(float(x.get("level") or 0)) if x.get("level") else None,
            "training_cap": cap,
            "used": used_int,
            "remaining": remaining,
            "pct": round(min(100.0, (used / cap * 100.0) if cap else 0.0), 1),
            "effects": effects,
            "effects_all": effects_all,
            "in_training": bool(int(float(x.get("training_design_id") or 0))),
            "room_id": x.get("room_id"),
            "owner_ship_id": x.get("owner_ship_id"),
        })
    summary = {
        "count": len(chars),
        "cap_total": sum(c["training_cap"] for c in chars),
        "used_total": sum(c["used"] for c in chars),
        "remaining_total": sum(c["remaining"] for c in chars),
        "full_count": sum(1 for c in chars if c["training_cap"] and c["used"] >= c["training_cap"]),
        "untrained_count": sum(1 for c in chars if not c["used"]),
        "in_training_count": sum(1 for c in chars if c["in_training"]),
    }
    return {"ok": True, "characters": chars, "summary": summary, "username": raw.get("username") or ""}


@app.get("/api/items")
def equipment_items() -> dict:
    return item_catalog.equipment_list()


@app.get("/api/item/{item_id}")
def equipment_item_detail(item_id: int) -> dict:
    try:
        return item_catalog.item_detail(item_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="未知的物品 ID")


def _enrich_crew_payload(raw: dict) -> dict:
    crew = []
    unknown = 0
    for row in raw.get("counts", []):
        did = int(row["design_id"])
        d = catalog.designs.get(did)
        if d is None:
            unknown += 1
        crew.append(
            {
                "design_id": did,
                "count": int(row["count"]),
                "name": d["name"] if d else f"#{did}",
                "cn_name": (d.get("cn_name") or d["name"]) if d else f"#{did}",
                "ingame_name": (d.get("ingame_name") or None) if d else None,
                "rarity": d["rarity"] if d else "Unknown",
                "star": d.get("star") if d else None,
                "known": d is not None,
            }
        )
    crew.sort(key=lambda c: (-(c["star"] or 0), c["name"].lower()))
    return {
        "user_id": raw.get("user_id"),
        "username": raw.get("username") or "",
        "total": raw.get("total", 0),
        "crew": crew,
        "unknown_designs": unknown,
    }


def _sync_ingame_names(raw: dict) -> int:
    names = raw.get("in_game_names") or {}
    return catalog.apply_ingame_names(names)


@app.get("/api/auth/status")
async def auth_status() -> dict:
    return await pss_auth.status()


@app.post("/api/auth/login")
async def auth_login(req: LoginRequest) -> dict:
    try:
        info = await pss_auth.login(req.email, req.password)
        data = await pss_auth.fetch_characters()
    except PssAuthError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"登录失败：{type(e).__name__}")
    names_updated = _sync_ingame_names(data)
    out = _enrich_crew_payload(data)
    out["names_updated"] = names_updated
    out["user_id"] = info.get("user_id", out.get("user_id"))
    out["username"] = info.get("username") or out.get("username") or ""
    return out


@app.post("/api/auth/logout")
def auth_logout() -> dict:
    return pss_auth.logout()


@app.post("/api/crew/import")
async def crew_import() -> dict:
    """已登录状态下重新读取账号船员（只读）。"""
    try:
        data = await pss_auth.fetch_characters()
    except PssAuthError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"读取船员失败：{type(e).__name__}")
    names_updated = _sync_ingame_names(data)
    out = _enrich_crew_payload(data)
    out["names_updated"] = names_updated
    return out


@app.post("/api/synthesis/missing")
def missing_materials(req: MissingRequest) -> dict:
    inv = [row.model_dump() for row in req.inventory]
    res = catalog.missing(inv, req.target_id, req.want)
    if not res.get("ok"):
        return {"ok": False, "reason": res.get("reason")}
    return {
        "ok": True,
        "target": _brief(req.target_id),
        "want": req.want,
        "total_missing": res["total_missing"],
        "missing": [{**_brief(m["id"]), "short": m["short"], "owned": m["owned"]} for m in res["missing"]],
        "steps": [{"a": _brief(s["a"]), "b": _brief(s["b"]), "to": _brief(s["to"])} for s in res["steps"]],
    }


@app.post("/api/synthesis/plan")
def synthesis_plan(req: PlanRequest) -> dict:
    inv = [row.model_dump() for row in req.inventory]
    res = catalog.plan(inv, req.build_id or None, allow_loss=req.allow_loss, priority_goals=[g.model_dump() for g in req.priority_goals], protected_ids=req.protected_ids)
    if not res.get("ok"):
        return {"ok": False, "reason": res.get("reason")}

    counts: dict[int, int] = {}
    reserved: dict[int, int] = {}
    for row in req.inventory:
        counts[row.design_id] = counts.get(row.design_id, 0) + row.count
        reserved[row.design_id] = reserved.get(row.design_id, 0) + row.reserved

    def goal_out(g: dict) -> dict:
        d = catalog.designs.get(g["id"], {})
        return {
            "id": g["id"], "name": d.get("name") or g["name"], "cn_name": d.get("cn_name") or g["name"],
            "rarity": d.get("rarity") or g.get("rarity"), "star": d.get("star"), "tier": d.get("tier"),
            "cap": g["cap"], "planned": g["planned"], **({"short": g["short"]} if "short" in g else {}),
        }

    return {
        "ok": True,
        "mode": res.get("mode"),
        "build": res.get("build"),
        "notes": res.get("notes"),
        "goals": [goal_out(g) for g in res.get("goals", [])],
        "unmet": [goal_out(g) for g in res.get("unmet", [])],
        "total_steps": res.get("total_steps", 0),
        "allow_loss": res.get("allow_loss", False),
        "fit_considered": res.get("fit_considered", False),
        "steps": [{"a": _brief(s["a"]), "b": _brief(s["b"]), "to": _brief(s["to"])} for s in res.get("steps", [])],
        "goal_paths": [
            {"target": _brief(gp["id"]), "steps": [{"a": _brief(s["a"]), "b": _brief(s["b"]), "to": _brief(s["to"])} for s in gp.get("steps", [])]}
            for gp in res.get("goal_paths", [])
        ],
        "lost_designs": [_brief(d) for d in res.get("lost_designs", [])],
        "final_changes": [
            {**_brief(d), "before": counts.get(d, 0), "after": after, "reserved": reserved.get(d, 0)}
            for d, after in sorted(res.get("final_changes", {}).items(), key=lambda kv: ((catalog.designs.get(kv[0], {}).get("tier") or 99), kv[0]))
        ],
    }


@app.post("/api/synthesis/build_recommend")
def build_recommend(req: BuildRecommendRequest) -> dict:
    """流派联动：根据当前库存，分析所选流派还缺哪些船员、哪些现在就能合成。"""
    builds = (catalog.builds or {}).get("builds", [])
    build = next((b for b in builds if b["id"] == req.build_id), None)
    if build is None:
        raise HTTPException(status_code=404, detail="未知的流派")

    inv = [row.model_dump() for row in req.inventory]
    owned: dict[int, int] = {}
    for row in req.inventory:
        owned[row.design_id] = owned.get(row.design_id, 0) + row.count
    # 流派默认拥有「船长」（设计 ID 40），不算缺失
    DEFAULT_OWNED_DESIGN_IDS = {40}

    needs: dict[int, int] = {}
    for g in build.get("requirements", []):
        for it in g.get("items", []):
            did = it.get("design_id")
            if did is None:
                continue
            qty = int(it.get("count", 0) or 0)
            if qty > 0:
                needs[int(did)] = needs.get(int(did), 0) + qty

    # 工作库存：每确认一条“现在可合成”的方案，就扣除它消耗的船员，
    # 保证多条缺口方案不会重复使用同一份船员（例如只有一个神秘球时只能用在一个方案里）
    work: dict[int, int] = {}
    work_reserved: dict[int, int] = {}
    for row in req.inventory:
        work[row.design_id] = work.get(row.design_id, 0) + row.count
        work_reserved[row.design_id] = work_reserved.get(row.design_id, 0) + row.reserved

    def work_inventory_rows() -> list[dict]:
        return [{"design_id": d, "count": c, "reserved": work_reserved.get(d, 0)} for d, c in work.items() if c > 0]

    pending = []
    for did, need in needs.items():
        if did in DEFAULT_OWNED_DESIGN_IDS:
            continue  # 默认拥有，不算缺失
        have = owned.get(did, 0)
        short = need - have
        if short > 0 and did in catalog.designs:
            pending.append((did, need, have, short))
    # 先按星级高到低评估，让高价值缺口优先占用有限材料
    pending.sort(key=lambda x: (-(catalog.designs[x[0]].get("tier") or 0), catalog.designs[x[0]]["name"].lower()))

    deficits = []
    for did, need, have, short in pending:
        info = {
            **_brief(did),
            "need": need,
            "owned": have,
            "deficit": short,
            "producible": did in catalog.producible,
            "synthesizable": False,
            "steps_count": 0,
            "lost": [],
            "first_step": None,
        }
        if info["producible"]:
            res = catalog.solve(work_inventory_rows(), did, 1, time_limit_s=5.0)
            if res.feasible:
                info["synthesizable"] = True
                info["steps_count"] = len(res.steps)
                info["lost"] = [_brief(x) for x in res.lost_designs]
                if res.steps:
                    last = res.steps[-1]
                    info["first_step"] = {"a": _brief(last.a), "b": _brief(last.b), "to": _brief(last.to)}
                    for st in res.steps:
                        work[st.a] = work.get(st.a, 0) - 1
                        work[st.b] = work.get(st.b, 0) - 1
                        work[st.to] = work.get(st.to, 0) + 1
        deficits.append(info)

    deficits.sort(key=lambda x: (0 if x["synthesizable"] else 1, -(catalog.designs[x["id"]]["tier"] or 0), x["name"].lower()))
    return {
        "build": {"id": build["id"], "name": build["name"], "tag": build.get("tag"), "stage": build.get("stage")},
        "has_requirements": bool(needs),
        "total_deficit": sum(x["deficit"] for x in deficits),
        "synthesizable_count": sum(1 for x in deficits if x["synthesizable"]),
        "deficits": deficits,
    }


@app.post("/api/synthesis/recommend")
def recommend(req: RecommendRequest) -> dict:
    inv = [row.model_dump() for row in req.inventory]
    rows = catalog.recommend(inv, req.limit)
    out = []
    for c in rows:
        out.append(
            {
                "target": _brief(c["target"]),
                "a": _brief(c["a"]),
                "b": _brief(c["b"]),
                "duplicates_only": c["duplicates_only"],
                "singletons": [_brief(d) for d in c["singletons"]],
                "target_owned": c["target_owned"],
            }
        )
    return {"recommendations": out, "count": len(out)}


@app.post("/api/synthesis/solve")
def solve(req: SolveRequest) -> dict:
    inv = [row.model_dump() for row in req.inventory]
    result = catalog.solve(inv, req.target_id, req.want)

    counts: dict[int, int] = {}
    reserved: dict[int, int] = {}
    for row in req.inventory:
        counts[row.design_id] = counts.get(row.design_id, 0) + row.count
        reserved[row.design_id] = reserved.get(row.design_id, 0) + row.reserved

    resp: dict = {
        "feasible": result.feasible,
        "reason": result.reason,
        "target": _brief(req.target_id),
        "want": req.want,
        "total_steps": len(result.steps),
        "steps": [
            {"index": i + 1, "a": _brief(s.a), "b": _brief(s.b), "to": _brief(s.to)}
            for i, s in enumerate(result.steps)
        ],
        "lost_designs": [_brief(d) for d in result.lost_designs],
        "final_changes": [
            {
                **_brief(d),
                "before": counts.get(d, 0),
                "after": after,
                "reserved": reserved.get(d, 0),
            }
            for d, after in sorted(
                result.final_counts.items(),
                key=lambda kv: (catalog.designs.get(kv[0], {}).get("tier") or 99, kv[0]),
            )
        ],
    }
    return resp
