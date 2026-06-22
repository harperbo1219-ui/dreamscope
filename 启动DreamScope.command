#!/bin/bash
# 双击运行：自动进入本文件所在目录，读取 config.env，启动服务器
cd "$(dirname "$0")" || exit 1
echo "正在启动 DreamScope ..."
node --env-file=config.env server.js
