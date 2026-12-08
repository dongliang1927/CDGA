#!/bin/bash
# 停止后台运行的数据字典管理系统
cd "$(dirname "$0")"
if [ -f .dds_port ]; then
  PORT=$(cat .dds_port)
  PID=$(lsof -ti :"$PORT" 2>/dev/null)
  if [ -n "$PID" ]; then
    kill "$PID" && echo "已停止（端口 $PORT，进程 $PID）"
  else
    echo "没有找到运行中的服务（端口 $PORT）"
  fi
  rm -f .dds_port
else
  # 兜底：直接按默认端口找
  PID=$(lsof -ti :8471 2>/dev/null)
  if [ -n "$PID" ]; then kill "$PID" && echo "已停止（端口 8471）"; else echo "服务未在运行"; fi
fi
read -r -p "按回车退出..."
