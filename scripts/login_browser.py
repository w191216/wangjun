"""打开真实浏览器窗口登录像素星舰官网，保存本地会话并抓取关键页面用于分析。

用法：
    .venv/bin/python scripts/login_browser.py

说明：
- 浏览器窗口直接打开官网登录页，账号密码由用户自己在窗口里输入，脚本不接触密码。
- 登录成功后立刻在同一会话内抓取 PlayerCenter 页面，并把包含会话 Cookie 的 storage_state
  保存到 data/session.json（权限 600），供后续 httpx / Playwright 复用。
"""

from __future__ import annotations

import os
import time
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
PROFILE_DIR = DATA / "browser_profile"
PAGES_DIR = DATA / "pages"
XHR_DIR = PAGES_DIR / "xhr"

LOGIN_START = "https://www.pixelstarships.com/Account/Login?ReturnUrl=%2FPlayerCenter%2FSales"
VISIT_AFTER_LOGIN = [
    ("sales", "https://www.pixelstarships.com/PlayerCenter/Sales"),
    ("myship", "https://www.pixelstarships.com/PlayerCenter/MyShip"),
]
WAIT_SECONDS = 900


def safe_name(url: str) -> str:
    p = urlparse(url)
    name = (p.path or "/").strip("/").replace("/", "_") or "root"
    if p.query:
        q = "".join(c for c in p.query if c.isalnum() or c in "=&_-")[:80]
        name += "__" + q
    return name[:120]


def has_auth_cookie(ctx) -> bool:
    try:
        return any(c["name"] == ".ASPXAUTH" for c in ctx.cookies())
    except Exception:
        return False


def main() -> int:
    PAGES_DIR.mkdir(parents=True, exist_ok=True)
    XHR_DIR.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as pw:
        ctx = pw.chromium.launch_persistent_context(
            user_data_dir=str(PROFILE_DIR),
            channel="chrome",
            headless=False,
            viewport={"width": 1400, "height": 900},
            args=["--no-first-run", "--no-default-browser-check"],
        )
        page = ctx.pages[0] if ctx.pages else ctx.new_page()

        network_log = open(PAGES_DIR / "network.log", "a", encoding="utf-8")
        saved = set()

        def on_response(resp):
            try:
                rtype = resp.request.resource_type
                ct = resp.headers.get("content-type", "")
                if rtype in ("xhr", "fetch", "document") and (
                    "json" in ct or resp.url.endswith("/api") or ".asmx" in resp.url.lower()
                ):
                    network_log.write(f"{time.strftime('%H:%M:%S')} {resp.status} {rtype} {ct[:40]} {resp.url}\n")
                    network_log.flush()
                if "json" in ct and resp.url not in saved and "pixelstarships.com" in resp.url:
                    body = resp.body()
                    if len(body) <= 3_000_000:
                        saved.add(resp.url)
                        (XHR_DIR / f"{len(saved):03d}_{safe_name(resp.url)}.json").write_bytes(body)
            except Exception:
                pass

        page.on("response", on_response)

        page.goto(LOGIN_START, wait_until="domcontentloaded", timeout=60_000)
        print(f"[login] 当前页面: {page.url}", flush=True)
        print("[login] 请在打开的浏览器窗口里登录（脚本不会读取你的密码）。", flush=True)

        deadline = time.time() + WAIT_SECONDS
        logged_in = False
        while time.time() < deadline:
            if has_auth_cookie(ctx):
                logged_in = True
                break
            time.sleep(1.5)

        if not logged_in:
            print("[login] 未检测到登录成功（超时或窗口被关闭）。", flush=True)
            try:
                ctx.close()
            except Exception:
                pass
            return 2

        print("[login] 检测到登录 Cookie，等待页面跳转完成…", flush=True)
        time.sleep(4)

        # 用当前登录会话依次访问关键页面
        for name, url in VISIT_AFTER_LOGIN:
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=45_000)
                time.sleep(4)  # 等页面内 JS 请求完成
                html = page.content()
                (PAGES_DIR / f"{name}.html").write_text(html, encoding="utf-8")
                print(f"[login] 已保存 {name}: final={page.url} ({len(html)} bytes)", flush=True)
            except Exception as e:
                print(f"[login] 抓取 {name} 失败: {e}", flush=True)

        # 导出带会话 Cookie 的 storage_state（仅本机，权限 600）
        state_path = DATA / "session.json"
        ctx.storage_state(path=str(state_path))
        os.chmod(state_path, 0o600)
        print(f"[login] 会话已保存到 {state_path}", flush=True)

        network_log.close()
        ctx.close()
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
