// ============================================================
//  Edge 神经语音合成（免费、无需 API key）
//  用的是 Edge 浏览器「大声朗读」背后的那个端点，edge-tts 那个库也是走它。
//
//  为什么换掉浏览器自带的 speechSynthesis：
//  macOS 上装的是【紧凑版】音色（Tingting 那一代），机器人感就是从那来的。
//  这里的 zh-CN-XiaoxiaoNeural 官方标签就是 Warm，是神经网络合成，不是一个时代的东西。
//
//  ⚠️ 非官方公开接口。微软理论上可以随时改或关掉，所以：
//     - 失败一律不抛给用户，前端会自动退回浏览器 TTS
//     - 接口层就这一个 synth() 函数，换供应商（如火山引擎）只改这个文件
// ============================================================
import { WebSocket } from "ws";
import { createHash, randomUUID } from "crypto";
import { ProxyAgent } from "undici";
import { fetch as undiciFetch } from "undici";

const TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WSS = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const LIST = "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list";
// ⚠️ 微软对这个版本号有【最低要求】，太旧直接 403。实测：130/131 被拒，135/140 通过。
// 这是这条非官方路线的主要维护负担 —— 哪天又开始 403，先来这里把版本号调高。
const GEC_VERSION = process.env.EDGE_TTS_VERSION || "1-140.0.3485.14";
const EDGE_MAJOR = GEC_VERSION.split("-")[1].split(".")[0];

// 微软在 2024 年加了 Sec-MS-GEC 校验：把当前时间对齐到 5 分钟、转成 Windows 文件时间，
// 和固定 token 拼起来做 SHA256。不带这个参数会 403。
function secMsGec() {
  // 【必须用 BigInt】(unix + 11644473600) * 1e7 ≈ 1.3e17，超过 JS 安全整数上限 9e15，
  // 用 Number 算精度会丢，哈希就对不上，服务端直接 403。
  const sec = BigInt(Math.floor(Date.now() / 1000)) + 11644473600n;   // 转 Windows 纪元
  const ticks = (sec - (sec % 300n)) * 10000000n;                     // 对齐到 5 分钟，再转 100 纳秒单位
  return createHash("sha256").update(ticks.toString() + TOKEN).digest("hex").toUpperCase();
}

const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** 可用音色（缓存 1 小时） */
let voiceCache = { at: 0, list: [] };
export async function listVoices() {
  if (Date.now() - voiceCache.at < 3600e3 && voiceCache.list.length) return voiceCache.list;
  const F = proxy ? ((u, i = {}) => undiciFetch(u, { ...i, dispatcher: new ProxyAgent(proxy) })) : undiciFetch;
  const r = await F(`${LIST}?trustedclienttoken=${TOKEN}`);
  const all = await r.json();
  voiceCache = { at: Date.now(), list: all.map(v => ({ name: v.ShortName, locale: v.Locale, gender: v.Gender })) };
  return voiceCache.list;
}

/**
 * 合成一段语音，返回 mp3 Buffer。
 * @param text 要念的话
 * @param voice 音色，如 zh-CN-XiaoxiaoNeural
 * @param rate  语速，如 "-8%"（这个装置偏慢一点更贴梦的语气）
 * @param pitch 音高，如 "-2Hz"
 */
export function synth(text, { voice = "zh-CN-XiaoxiaoNeural", rate = "-8%", pitch = "+0Hz", timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = `${WSS}?TrustedClientToken=${TOKEN}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=${GEC_VERSION}&ConnectionId=${randomUUID().replace(/-/g, "")}`;
    let ws;
    try {
      ws = new WebSocket(url, {
        headers: {
          "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_MAJOR}.0.0.0 Safari/537.36 Edg/${EDGE_MAJOR}.0.0.0`,
          "Origin": "chrome-extension://jdiccldimpstbhhamlamgkkomifpjmdb",
        },
      });
    } catch (e) { return reject(e); }

    const chunks = [];
    const done = (err, buf) => {
      clearTimeout(timer);
      try { ws.close(); } catch {}
      err ? reject(err) : resolve(buf);
    };
    const timer = setTimeout(() => done(new Error("Edge TTS 超时")), timeoutMs);

    ws.on("open", () => {
      const ts = new Date().toISOString();
      ws.send(`X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({ context: { synthesis: { audio: {
          metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
          outputFormat: "audio-24khz-48kbitrate-mono-mp3" } } } }));
      const lang = /^en/i.test(voice) ? "en-US" : "zh-CN";
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>` +
        `<voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='+0%'>${esc(text)}</prosody></voice></speak>`;
      ws.send(`X-RequestId:${randomUUID().replace(/-/g, "")}\r\nContent-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`);
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        // 二进制帧：前 2 字节是头长度（大端），头里写着 Path:audio，之后才是 mp3 数据
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 2) return;
        const headLen = buf.readUInt16BE(0);
        const head = buf.subarray(2, 2 + headLen).toString("utf8");
        if (head.includes("Path:audio")) chunks.push(buf.subarray(2 + headLen));
      } else {
        const s = data.toString();
        if (s.includes("Path:turn.end")) {
          const out = Buffer.concat(chunks);
          out.length ? done(null, out) : done(new Error("Edge TTS 没有返回音频"));
        }
      }
    });
    ws.on("error", (e) => done(e));
    ws.on("close", (code) => { if (chunks.length === 0) done(new Error("Edge TTS 连接关闭 code=" + code)); });
  });
}
