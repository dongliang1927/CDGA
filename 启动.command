#!/bin/bash
# 数据字典管理系统 —— macOS / Linux 双击启动（后台运行，关窗仍可用）
cd "$(dirname "$0")"
PY=$(command -v python3 || command -v python)
if [ -z "$PY" ]; then
  echo "[提示] 未检测到 Python，请先安装: https://www.python.org/downloads/"
  read -r -p "按回车退出..."
  exit 1
fi
"$PY" start.py --daemon
echo "已在后台启动，可直接关闭本窗口。"
sleep 2
