@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PORT=18765"
set "URL=http://127.0.0.1:%PORT%"

if not exist ".venv\Scripts\python.exe" (
  echo 首次运行：正在安装依赖（需要已安装 uv）...
  where uv >nul 2>nul
  if errorlevel 1 (
    echo [错误] 未找到 uv。请先安装 uv：https://docs.astral.sh/uv/
    echo 安装方法（PowerShell）：powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
    pause
    exit /b 1
  )
  call uv sync --no-dev
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)

curl -s --max-time 1 "%URL%/api/health" >nul 2>nul
if errorlevel 1 (
  echo 正在启动 PSS 助手服务...
  start "PSS Assistant Server" /min cmd /c ".venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port %PORT% > %TEMP%\pss-assistant.log 2>&1"
  timeout /t 3 /nobreak >nul
)

start "" "%URL%"
exit /b 0
