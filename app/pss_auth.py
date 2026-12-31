"""可选的账号登录（只读）：邮箱+密码 → 官方 API 三步登录 → 读取账号船员。

安全约定：
- 密码只在本次请求的内存中使用，不写日志、不落盘、不打印。
- 登录成功后只把会话凭据（device_key / refresh_token / access_token）保存到
  data/tokens.json（权限 600），有效期约 52 分钟，过期自动用 refresh_token 续期。
- 只调用只读接口（登录流程 + GetCurrentUser + ListAllUserDataFirst2），
  不发送心跳，不执行任何游戏内写操作。

流程与校验公式参考公开项目 ruuuberth/pss-client 的文档（从官方客户端反汇编验证）。
"""

from __future__ import annotations

import hashlib
import json
import os
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import httpx

ROOT = Path(__file__).resolve().parent.parent
TOKENS_PATH = ROOT / "data" / "tokens.json"
BASE = "https://api.pixelstarships.com"
CHECKSUM_KEY = "5343"
SAVY_CHECKSUM = "Savvy!s0d@"
EMPTY_GUID = "00000000-0000-0000-0000-000000000000"
DEVICE_TYPE = "DeviceTypeAndroid"
TOKEN_MAX_AGE_SECONDS = 40 * 60  # access_token 约 52 分钟过期，提前续期


class PssAuthError(Exception):
    """对用户可见的登录/读取错误。"""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _ts(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def _md5(s: str) -> str:
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def _find(root: ET.Element, tag: str) -> ET.Element | None:
    if root.tag == tag:
        return root
    return root.find(f".//{tag}")


def _parse(resp: httpx.Response) -> ET.Element:
    try:
        return ET.fromstring(resp.text)
    except Exception:
        raise PssAuthError(f"服务器返回了无法解析的响应（HTTP {resp.status_code}）")


def _load_tokens() -> dict | None:
    try:
        return json.loads(TOKENS_PATH.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def _save_tokens(data: dict) -> None:
    TOKENS_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(TOKENS_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
    os.chmod(TOKENS_PATH, 0o600)


async def _device_login(http: httpx.AsyncClient, device_key: str, refresh_token: str = "") -> ET.Element:
    now = _now()
    cdt = _ts(now)
    checksum = _md5(f"{device_key}{cdt}{DEVICE_TYPE}{CHECKSUM_KEY}{SAVY_CHECKSUM}")
    body = {
        "AccessToken": EMPTY_GUID,
        "AdvertisingKey": "",
        "Checksum": checksum,
        "ClientDateTime": cdt,
        "DeviceKey": device_key,
        "DeviceType": DEVICE_TYPE,
        "IsJailBroken": "false",
        "LanguageKey": "en",
        "RefreshToken": refresh_token,
        "Signal": "false",
        "UserDeviceInfo": {
            "OsVersion": "AD12",
            "OSBuild": "0",
            "DeviceName": "AD123",
            "Locale": "en",
            "ClientBuild": "17180",
            "ClientVersion": "0.999.43",
        },
    }
    params = {
        "AccessToken": EMPTY_GUID,
        "AdvertisingKey": "",
        "Checksum": checksum,
        "ClientDateTime": cdt,
        "DeviceKey": device_key,
        "DeviceType": DEVICE_TYPE,
        "IsJailBroken": "false",
        "LanguageKey": "en",
        "RefreshToken": refresh_token,
        "Signal": "false",
    }
    r = await http.post(f"{BASE}/UserService/DeviceLogin17", params=params, json=body)
    root = _parse(r)
    node = _find(root, "UserLogin")
    if node is None:
        raise PssAuthError(root.attrib.get("errorMessage") or "设备登录失败")
    return node


async def login(email: str, password: str) -> dict:
    """三步登录；成功后保存会话凭据并返回 {"user_id", "username"}。"""
    email = (email or "").strip()
    if not email or not password:
        raise PssAuthError("请输入邮箱和密码")

    async with httpx.AsyncClient(timeout=30, headers={"User-Agent": "pss-local-tool/0.1"}) as http:
        # 第 1 步：DeviceLogin17（deviceKey 由邮箱确定性生成）
        device_key = str(uuid5(NAMESPACE_URL, f"pss-local-tool:{email}"))
        step1 = None
        for attempt in range(2):
            node = await _device_login(http, device_key)
            at1 = node.attrib.get("accessToken") or ""
            if at1:
                step1 = node
                break
            msg = (node.attrib.get("errorMessage") or "").lower()
            if ("linked" in msg or node.attrib.get("errorCode") == "400") and attempt == 0:
                device_key = str(uuid5(NAMESPACE_URL, f"pss-local-tool:{email}#1"))
                continue
            break
        if step1 is None or not step1.attrib.get("accessToken"):
            raise PssAuthError(step1.attrib.get("errorMessage") if step1 is not None else "设备登录失败")
        at1 = step1.attrib["accessToken"]

        # 第 2 步：UserEmailPasswordAuthorize4
        cdt = _ts(_now())
        checksum2 = _md5(f"{device_key}{email}{cdt}{at1}{CHECKSUM_KEY}{SAVY_CHECKSUM}")
        params2 = {
            "clientDateTime": cdt,
            "checksum": checksum2,
            "deviceKey": device_key,
            "email": email,
            "password": password,
            "accessToken": at1,
            "languageKey": "en",
            "isWeb": "True",
        }
        r2 = await http.post(f"{BASE}/UserService/UserEmailPasswordAuthorize4", params=params2)
        root2 = _parse(r2)
        node2 = _find(root2, "UserEmailPasswordAuthorize")
        if node2 is None:
            raise PssAuthError(root2.attrib.get("errorMessage") or "登录失败")
        refresh = node2.attrib.get("refreshToken") or ""
        user_id = int(node2.attrib.get("UserId", "0") or 0)
        err = node2.attrib.get("errorMessage") or ""
        if not user_id or not refresh:
            if "Email or password" in err:
                raise PssAuthError("邮箱或密码不正确")
            raise PssAuthError(err or "登录被拒绝（仅 Steam 账号可能不支持此登录方式）")

        # 第 3 步：带 refreshToken 的 DeviceLogin17 换 owner access_token
        step3 = await _device_login(http, device_key, refresh_token=refresh)
        at3 = step3.attrib.get("accessToken") or ""
        uid3 = int(step3.attrib.get("UserId", "0") or 0)
        if not at3:
            raise PssAuthError(step3.attrib.get("errorMessage") or "获取会话令牌失败")
        if uid3 and uid3 != user_id:
            user_id = uid3

        tokens = {
            "device_key": device_key,
            "refresh_token": refresh,
            "user_id": user_id,
            "access_token": at3,
            "saved_at": _ts(_now()),
            "email": email,
            "username": "",
        }
        _save_tokens(tokens)

        # 顺便取用户名（只读）
        try:
            name = await _fetch_username(http, at3)
            if name:
                tokens["username"] = name
                _save_tokens(tokens)
        except Exception:
            pass
        return {"user_id": user_id, "username": tokens.get("username", "")}


async def _fetch_username(http: httpx.AsyncClient, access_token: str) -> str:
    r = await http.get(
        f"{BASE}/UserService/GetCurrentUser",
        params={"accessToken": access_token, "clientDateTime": _ts(_now())},
    )
    node = _find(_parse(r), "User")
    return (node.attrib.get("Name") or "") if node is not None else ""


def _token_age_seconds(tokens: dict) -> float:
    try:
        saved = datetime.strptime(tokens.get("saved_at", ""), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
        return (_now() - saved).total_seconds()
    except Exception:
        return 1e9


async def _ensure_access_token(http: httpx.AsyncClient, force_refresh: bool = False) -> tuple[str, int]:
    tokens = _load_tokens()
    if not tokens or not tokens.get("refresh_token") or not tokens.get("device_key"):
        raise PssAuthError("尚未登录")
    if not force_refresh and tokens.get("access_token") and _token_age_seconds(tokens) < TOKEN_MAX_AGE_SECONDS:
        return tokens["access_token"], int(tokens["user_id"])

    node = await _device_login(http, tokens["device_key"], refresh_token=tokens["refresh_token"])
    at = node.attrib.get("accessToken") or ""
    uid = int(node.attrib.get("UserId", "0") or tokens.get("user_id") or 0)
    if not at:
        raise PssAuthError("登录已过期，请重新登录")
    tokens["access_token"] = at
    tokens["saved_at"] = _ts(_now())
    if uid:
        tokens["user_id"] = uid
    _save_tokens(tokens)
    return at, int(tokens["user_id"])


async def status() -> dict:
    tokens = _load_tokens()
    if not tokens or not tokens.get("refresh_token"):
        return {"logged_in": False}
    return {
        "logged_in": True,
        "user_id": tokens.get("user_id"),
        "username": tokens.get("username") or "",
        "email": tokens.get("email") or "",
    }


def logout() -> dict:
    try:
        TOKENS_PATH.unlink()
    except FileNotFoundError:
        pass
    return {"ok": True}


async def fetch_characters() -> dict:
    """只读获取当前登录账号的船员列表，按设计 ID 汇总。"""
    async with httpx.AsyncClient(timeout=60, headers={"User-Agent": "pss-local-tool/0.1"}) as http:
        access_token, user_id = await _ensure_access_token(http)
        for attempt in range(2):
            r = await http.get(
                f"{BASE}/UserService/ListAllUserDataFirst2",
                params={"accessToken": access_token, "userId": user_id},
            )
            root = _parse(r)
            err = root.attrib.get("errorMessage") or ""
            if err and attempt == 0 and ("token" in err.lower() or "invalid" in err.lower() or "idle" in err.lower()):
                # access_token 失效 → 用 refresh_token 续期后重试一次
                access_token, user_id = await _ensure_access_token(http, force_refresh=True)
                continue
            break
        if err:
            raise PssAuthError(err)
        chars = root.findall(".//Characters/Character") or root.findall(".//Character")
        details = []
        counts: dict[int, int] = {}
        for c in chars:
            a = c.attrib
            try:
                design_id = int(a.get("CharacterDesignId") or 0)
            except ValueError:
                continue
            if not design_id:
                continue
            room_id = int(a.get("RoomId") or 0) if a.get("RoomId", "").lstrip("-").isdigit() else None
            def _num(key: str) -> float:
                try:
                    return float(a.get(key) or 0)
                except Exception:
                    return 0.0

            improvements = {
                "hp": _num("HpImprovement"),
                "attack": _num("AttackImprovement"),
                "pilot": _num("PilotImprovement"),
                "science": _num("ScienceImprovement"),
                "engineering": _num("EngineImprovement"),
                "repair": _num("RepairImprovement"),
                "weapon": _num("WeaponImprovement"),
                "ability": _num("AbilityImprovement"),
                "stamina": _num("StaminaImprovement"),
            }
            details.append(
                {
                    "character_id": a.get("CharacterId"),
                    "design_id": design_id,
                    "name": a.get("CharacterName") or "",
                    "level": a.get("Level"),
                    "xp": a.get("Xp"),
                    "room_id": room_id,
                    "owner_ship_id": a.get("OwnerShipId"),
                    "ship_id": a.get("ShipId"),
                    "improvements": improvements,
                    "boost_level": a.get("BoostLevel"),
                    "training_design_id": a.get("TrainingDesignId"),
                    "training_end_date": a.get("TrainingEndDate"),
                    "fatigue": a.get("Fatigue"),
                    "stamina": a.get("Stamina"),
                }
            )
            counts[design_id] = counts.get(design_id, 0) + 1

        # 更新用户名缓存
        tokens = _load_tokens() or {}
        if not tokens.get("username"):
            try:
                name = await _fetch_username(http, access_token)
                if name:
                    tokens["username"] = name
                    _save_tokens(tokens)
            except Exception:
                pass

        # 游戏内船员名称（CharacterName，随账号语言显示；可能包含玩家自定义名称）
        in_game_names: dict[str, str] = {}
        for x in details:
            nm = (x.get("name") or "").strip()
            did = x.get("design_id")
            if nm and did and str(did) not in in_game_names:
                in_game_names[str(did)] = nm

        return {
            "user_id": user_id,
            "username": tokens.get("username") or "",
            "total": len(details),
            "counts": [{"design_id": d, "count": n} for d, n in sorted(counts.items())],
            "details": details,
            "in_game_names": in_game_names,
        }
