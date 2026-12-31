#!/bin/bash
# 一键启动 PSS 助手：检查本地服务是否已运行，没有就启动，然后打开浏览器。
set -e
cd "$(dirname "$0")"

PORT=18765
URL="http://127.0.0.1:${PORT}"

if [ ! -x ".venv/bin/python" ]; then
  echo "未找到虚拟环境，正在用 uv 安装依赖…"
  uv sync
fi

if ! curl -s --max-time 1 "${URL}/api/health" >/dev/null 2>&1; then
  echo "正在启动服务…"
  nohup .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT}" >/tmp/pss-assistant.log 2>&1 &
  for _ in $(seq 1 40); do
    curl -s --max-time 1 "${URL}/api/health" >/dev/null 2>&1 && break
    sleep 0.25
  done
fi

open "${URL}"
