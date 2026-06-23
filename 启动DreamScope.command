#!/bin/bash
# 双击运行：自动进入本文件所在目录，读取 config.env，启动服务器
cd "$(dirname "$0")" || exit 1
# aiberm 直连，清掉系统残留的代理变量，避免服务器误走 Veee
unset https_proxy http_proxy HTTPS_PROXY HTTP_PROXY ALL_PROXY
echo "正在启动 DreamScope ..."
node --env-file=config.env server.js
