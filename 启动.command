#!/bin/bash
# 数据字典管理系统 —— macOS / Linux 双击启动（内部调用统一的 start.py）
cd "$(dirname "$0")"
PY=$(command -v python3 || command -v python)
if [ -z "$PY" ]; then
  echo "[提示] 未检测到 Python，请先安装: https://www.python.org/downloads/"
  read -r -p "按回车退出..."
  exit 1
fi
exec "$PY" start.py
