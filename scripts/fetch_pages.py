"""用已登录的浏览器配置访问 PlayerCenter 页面并保存 HTML / XHR，用于数据分析。

用法：
    .venv/bin/python scripts/fetch_pages.py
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

PAGES = [
    ("sales", "https://www.pixelstarships.com/PlayerCenter/Sales"),
    ("myship", "https://www.pixelstarships.com/PlayerCenter/MyShip"),
]


def safe_name(url: str) -> str:
    p = urlparse(url)
    name = (p.path or "/").strip("/").replace("/", "_") or "root"
    if p.query:
        q = "".join(c for c in p.query if c.isalnum() or c in "=&_-")[:80]
        name += "__" + q
    return name[:120]


def main() -> None:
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
        log = open(PAGES_DIR / "network.log", "a", encoding="utf-8")
        seen = set()

        def on_response(resp):
            try:
                rtype = resp.request.resource_type
                ct = resp.headers.get("content-type", "")
                if rtype in ("xhr", "fetch") or "json" in ct:
                    log.write(f"{time.strftime('%H:%M:%S')} {resp.status} {rtype} {ct[:40]} {resp.url}\n")
                    log.flush()
                    if resp.url in seen or "json" not in ct:
                        return
                    seen.add(resp.url)
                    body = resp.body()
                    if len(body) <= 2_000_000:
                        (XHR_DIR / f"{len(seen):03d}_{safe_name(resp.url)}.json").write_bytes(body)
            except Exception:
                pass

        page.on("response", on_response)

        for name, url in PAGES:
            page.goto(url, wait_until="domcontentloaded", timeout=45_000)
            final = page.url
            html = page.content()
            (PAGES_DIR / f"{name}.html").write_text(html, encoding="utf-8")
            is_login = "/Account/Login" in final
            print(f"{name}: final={final} login_redirect={is_login} bytes={len(html)} title={page.title()!r}", flush=True)
            time.sleep(1)

        ctx.storage_state(path=str(DATA / "session.json"))
        os.chmod(DATA / "session.json", 0o600)
        log.close()
        ctx.close()


if __name__ == "__main__":
    main()
