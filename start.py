#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""数据字典管理系统 —— 本地启动器（macOS / Windows / Linux 通用）
双击或在命令行运行均可：python start.py
"""
import http.server
import os
import socket
import socketserver
import sys
import threading
import time
import webbrowser

BASE = os.path.dirname(os.path.abspath(__file__))
os.chdir(BASE)

HOST = "127.0.0.1"


def find_free_port(preferred=8471):
    """优先用 8471，被占用则让系统自动分配一个空闲端口。"""
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind((HOST, preferred))
        s.close()
        return preferred
    except OSError:
        s.close()
        s2 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s2.bind((HOST, 0))
        port = s2.getsockname()[1]
        s2.close()
        return port


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    # 强制 UTF-8，避免 Windows 上中文路径/文件名乱码
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".b64": "text/plain; charset=ascii",
        ".pdf": "application/pdf",
    }

    def log_message(self, *args):  # 静默访问日志
        pass


def main():
    port = find_free_port()
    url = f"http://{HOST}:{port}/index.html"
    with socketserver.ThreadingTCPServer((HOST, port), QuietHandler) as httpd:
        httpd.allow_reuse_address = True
        print("=" * 52)
        print("  数据字典管理系统  已启动")
        print(f"  地址:  {url}")
        print("  关闭本窗口即可停止服务")
        print("=" * 52)
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
