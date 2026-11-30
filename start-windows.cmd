@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 20 或更新版本：https://nodejs.org/
  pause
  exit /b 1
)
if not exist "agent\node_modules\bonjour-service\package.json" (
  echo 首次从源码运行，请先执行：npm --prefix agent ci
  echo 也可直接使用随附的 Windows 安装器，无需安装 Node.js。
  pause
  exit /b 1
)
node agent\server.mjs
pause
