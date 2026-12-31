"""验证邮箱密码登录（3 步 companion 流程）并读取玩家船员数据。

用法（密码只从环境变量读取，不写入文件）：
    PSS_EMAIL='you@example.com' PSS_PASSWORD='***' .venv/bin/python scripts/probe_login.py

流程参考公开项目 ruuuberth/pss-client 的文档：
1. UserService/DeviceLogin17（deviceKey 由邮箱确定性生成）→ 临时 accessToken
2. UserService/UserEmailPasswordAuthorize4 → refreshToken + 真实 UserId
3. UserService/DeviceLogin17（带 refreshToken）→ owner accessToken
之后只调用只读接口（GetCurrentUser / ListAllUserDataFirst2），不发送心跳、不执行游戏动作。
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import httpx

ROOT = Path(__file__).resolve().parent.parent
SERVER = "api.pixelstarships.com"
BASE = f"https://{SERVER}"
CHECKSUM_KEY = "5343"
SAVY_CHECKSUM = "Savvy!s0d@"
EMPTY_GUID = "00000000-0000-0000-0000-000000000000"
TOKENS_PATH = ROOT / "data" / "tokens.json"


def now_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")


def md5(s: str) -> str:
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def parse_xml(resp: httpx.Response) -> ET.Element:
    root = ET.fromstring(resp.text)
    return root


def find_node(root: ET.Element, tag: str) -> ET.Element | None:
    if root.tag == tag:
        return root
    return root.find(f".//{tag}")


def _device_login(http: httpx.Client, device_key: str, refresh_token: str = "") -> ET.Element:
    cdt = now_str()
    checksum = md5(f"{device_key}{cdt}DeviceTypeAndroid{CHECKSUM_KEY}{SAVY_CHECKSUM}")
    body = {
        "AccessToken": EMPTY_GUID,
        "AdvertisingKey": "",
        "Checksum": checksum,
        "ClientDateTime": cdt,
        "DeviceKey": device_key,
        "DeviceType": "DeviceTypeAndroid",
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
        "DeviceType": "DeviceTypeAndroid",
        "IsJailBroken": "false",
        "LanguageKey": "en",
        "RefreshToken": refresh_token,
        "Signal": "false",
    }
    r = http.post(f"{BASE}/UserService/DeviceLogin17", params=params, json=body, timeout=30)
    root = parse_xml(r)
    node = find_node(root, "UserLogin")
    if node is None:
        raise RuntimeError(f"DeviceLogin17: no <UserLogin>; root={root.tag} msg={root.attrib.get('errorMessage')}")
    return node


def login(http: httpx.Client, email: str, password: str) -> dict:
    device_key = str(uuid5(NAMESPACE_URL, f"pss-local-tool:{email}"))
    step1 = None
    for attempt in range(2):
        try:
            step1 = _device_login(http, device_key)
            if step1.attrib.get("accessToken"):
                break
        except Exception as e:
            print("step1 attempt", attempt, "error:", str(e)[:120])
        msg = (step1.attrib.get("errorMessage") if step1 is not None else "") or ""
        if "linked" in msg.lower() or (step1 is not None and step1.attrib.get("errorCode") == "400"):
            device_key = str(uuid5(NAMESPACE_URL, f"pss-local-tool:{email}#1"))
            continue
        break
    if step1 is None or not step1.attrib.get("accessToken"):
        raise RuntimeError(f"step1 failed: {dict(step1.attrib) if step1 is not None else 'no node'}")
    at1 = step1.attrib["accessToken"]
    print("step1 ok, temp user:", step1.attrib.get("UserId"))

    cdt = now_str()
    checksum2 = md5(f"{device_key}{email}{cdt}{at1}{CHECKSUM_KEY}{SAVY_CHECKSUM}")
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
    r2 = http.post(f"{BASE}/UserService/UserEmailPasswordAuthorize4", params=params2, timeout=30)
    node2 = find_node(parse_xml(r2), "UserEmailPasswordAuthorize")
    if node2 is None:
        raise RuntimeError(f"step2: unexpected response: {r2.text[:200]}")
    refresh = node2.attrib.get("refreshToken") or ""
    user_id = int(node2.attrib.get("UserId", "0") or 0)
    if not user_id or not (refresh or node2.attrib.get("accessToken")):
        raise RuntimeError(f"step2 rejected: {node2.attrib.get('errorMessage') or dict(node2.attrib)}")
    print("step2 ok, real UserId:", user_id, "refresh:", bool(refresh))

    step3 = _device_login(http, device_key, refresh_token=refresh)
    at3 = step3.attrib.get("accessToken") or ""
    uid3 = int(step3.attrib.get("UserId", "0") or 0)
    if not at3:
        raise RuntimeError(f"step3 failed: {step3.attrib.get('errorMessage')}")
    print("step3 ok, UserId:", uid3)

    tokens = {
        "device_key": device_key,
        "refresh_token": refresh,
        "user_id": user_id,
        "access_token": at3,
        "saved_at": now_str(),
    }
    TOKENS_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(TOKENS_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(tokens, f, indent=1)
    os.chmod(TOKENS_PATH, 0o600)
    print("tokens saved to", TOKENS_PATH)
    return tokens


def main() -> int:
    import getpass

    email = input("PSS 账号邮箱: ").strip()
    # 密码只做隐藏输入，不落盘、不打印、不进 shell 历史
    password = getpass.getpass("PSS 账号密码（输入时不显示）: ")
    if not email or not password:
        print("email/password required")
        return 1
    with httpx.Client(headers={"User-Agent": "pss-local-tool-probe"}) as http:
        tokens = login(http, email, password)
        at, uid = tokens["access_token"], tokens["user_id"]
        cdt = now_str()
        # 只读：当前用户
        r = http.get(f"{BASE}/UserService/GetCurrentUser", params={"accessToken": at, "clientDateTime": cdt}, timeout=30)
        node = find_node(parse_xml(r), "User")
        print("GetCurrentUser:", {k: node.attrib.get(k) for k in ("Id", "Name", "Email", "Trophy")} if node is not None else r.text[:200])

        # 只读：全部用户数据（含 Characters/Items/Rooms）
        r = http.get(f"{BASE}/UserService/ListAllUserDataFirst2", params={"accessToken": at, "userId": uid}, timeout=60)
        root = parse_xml(r)
        chars = root.findall(".//Character")
        items = root.findall(".//Item")
        rooms = root.findall(".//Room")
        print(f"ListAllUserDataFirst2: {len(chars)} characters, {len(items)} items, {len(rooms)} rooms, msg={root.attrib.get('errorMessage')}")
        if chars:
            print("sample character attrs:", {k: chars[0].attrib.get(k) for k in list(chars[0].attrib)[:30]})
            # 保存原始响应供分析（本地，600 权限）
            out = ROOT / "data" / "raw_user_data.xml"
            out.write_text(r.text, encoding="utf-8")
            os.chmod(out, 0o600)
            print("raw saved:", out, len(r.text), "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
