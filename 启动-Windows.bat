@echo off
REM 数据字典管理系统 —— Windows 双击启动（后台运行，关窗仍可用）
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (
  start "" /min pythonw start.py
  exit /b
)
where py >nul 2>nul
if %errorlevel%==0 (
  start "" /min pyw start.py
  exit /b
)
echo [提示] 未检测到 Python，请先安装: https://www.python.org/downloads/
echo （安装时勾选 "Add Python to PATH"）
pause
