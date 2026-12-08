#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""数据字典管理系统 —— 本地启动器（macOS / Windows / Linux 通用）
双击或在命令行运行均可：python start.py
默认前台运行（关窗即停）；加 --daemon 参数则后台运行（关窗仍可用）。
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
PORT_FILE = os.path.join(BASE, ".dds_port")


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


def is_running():
    """已有实例在跑（端口文件记录的端口可访问）则直接复用。"""
    try:
        if os.path.exists(PORT_FILE):
            port = int(open(PORT_FILE).read().strip())
            import urllib.request
            urllib.request.urlopen(f"http://{HOST}:{port}/index.html", timeout=1)
            return port
    except Exception:
        pass
    return None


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


def serve(port, open_browser=True):
    url = f"http://{HOST}:{port}/index.html"
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer((HOST, port), QuietHandler) as httpd:
        with open(PORT_FILE, "w") as f:
            f.write(str(port))
        if open_browser:
            threading.Timer(0.8, lambda: webbrowser.open(url)).start()
        print("=" * 52)
        print("  数据字典管理系统  已启动")
        print(f"  地址:  {url}")
        print("  关闭本窗口即可停止服务（后台模式除外）")
        print("=" * 52, flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            try: os.remove(PORT_FILE)
            except OSError: pass


def main():
    daemon = "--daemon" in sys.argv

    # 已有实例在跑：直接开页面，不再起第二个
    existing = is_running()
    if existing:
        print(f"已在运行: http://{HOST}:{existing}/index.html", flush=True)
        webbrowser.open(f"http://{HOST}:{existing}/index.html")
        return

    if daemon and os.name == "posix":
        # 用 setsid 派生一个脱离终端的后台进程，关窗后服务仍在
        import subprocess
        log = open(os.path.join(BASE, ".dds.log"), "ab")
        subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "--serve-only"],
            stdout=log, stderr=log, stdin=subprocess.DEVNULL,
            start_new_session=True, close_fds=True,
        )
        # 等服务起来再开浏览器
        for _ in range(50):
            time.sleep(0.1)
            p = is_running()
            if p:
                webbrowser.open(f"http://{HOST}:{p}/index.html")
                return
        return

    if "--serve-only" in sys.argv:
        serve(find_free_port(), open_browser=False)
        return

    # Windows 或前台模式
    serve(find_free_port(), open_browser=True)


if __name__ == "__main__":
    main()

