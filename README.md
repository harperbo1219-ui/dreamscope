# DreamScope

把「梦境」变成 AI 图，再展开成万花筒；支持语音输入、图生图编辑、画廊系列、ESP32 实体互动、圆屏投影。
（功能/操作详见 [使用指南.md](使用指南.md)。）

## 本地运行（开发者）

需要 **Node.js ≥ 20.6**（用到 `--env-file`）。

```bash
# 1. 装依赖
npm install

# 2. 配置 key：复制模板，填入你的 key
cp config.env.example config.env
#   编辑 config.env，填 OPENAI_API_KEY / IMAGE_API_KEY 等（见模板注释）

# 3. 启动
npm start
#   看到 "DreamScope 运行中 → http://localhost:3000"

# 4. 用 Chrome 打开 http://localhost:3000
```

> `config.env` 含密钥，已被 `.gitignore` 忽略、不会上传。每人填自己的。

## 架构一览

| 文件 | 作用 |
|------|------|
| `server.js` | 后端：出图(`/generate`) / 图生图编辑(`/revise`) / 打标签(`/tag`) + WebSocket 中枢 |
| `kaleidoscope.html` | 主操作页（生成/语音/万花筒/画廊/系列/延续）|
| `output.html` | 圆屏全屏输出页（畸变校正，与操作页 WS 实时同步）|
| `kaleido.js` | **共享**的万花筒着色器 + 舞台（两个页面共用，改这里两边都生效）|
| `arduino/dreamscope_sensor/` | ESP32 固件（抖动→重生成、旋钮→转万花筒、两按钮→说话/收藏）|

## 供应商（可插拔）

- **文字** 用 `OPENAI_*`（OpenAI 兼容的聊天，默认 aiberm 的 gpt-4o-mini）。
- **出图/编辑** 用 `IMAGE_*`（OpenAI 兼容的出图，默认 火山方舟 Seedream）。
- 换供应商只改 `config.env` 里几行 `IMAGE_BASE_URL / IMAGE_MODEL / IMAGE_API_KEY`，代码不用动。

## 注意

- 浏览器**语音识别**用 Chrome 自带（连 Google），中国大陆需开 VPN；其余直连。
- 画廊目前存在浏览器 `localStorage`（每台机器各自的）。
