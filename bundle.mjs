// 把整个项目打成一份可阅读的 Markdown（给人/给另一个模型看）。
//   node bundle.mjs            -> 全部源码.md
// 【安全】任何看起来像密钥的字符串一律脱敏；config.env（真钥匙）永不收录，只收 .example。
import { readFileSync, writeFileSync, existsSync, statSync } from "fs";

const FILES = [
  ["server.js", "js", "后端总入口：所有 AI 调用、路由、WebSocket 中继、埋点与延迟仪表"],
  ["dream-form.js", "js", "梦境结构化提取 + 唯一做分支决策的纯函数 routeDream（所有阈值只在这里）"],
  ["kaleidoscope.html", "html", "操作页：输入、草图、风格锁定、噩梦对话、修订、摇一摇、画廊、埋点"],
  ["kaleido.js", "js", "共享万花筒着色器 + 摇动包络（操作页与圆屏投影共用）"],
  ["output.html", "html", "圆屏投影页：只显示操作页广播过来的图，跟着一起摇"],
  ["index.html", "html", "跳转到 kaleidoscope.html"],
  ["package.json", "json", "依赖"],
  ["config.env.example", "bash", "配置模板（真 config.env 不收录）"],
  ["evals/dreams.js", "js", "【冻结】15 个梦的固定评测集 + 两张写死的草图"],
  ["evals/run.mjs", "js", "一条命令跑完评测集：结构化表 + 与上次 diff + 联系表 PNG"],
  ["evals/imglib.mjs", "js", "零依赖图像工具：PNG 编码 / BMP 解码 / 5x7 点阵字（本机无 ImageMagick）"],
  ["test-dream-form.mjs", "js", "extractDream / routeDream 的断言测试"],
  ["shadow.mjs", "js", "影子模式：新旧判定并跑对比"],
  ["grid33.mjs", "js", "风格 × 暗度 3×3 视觉网格"],
  ["compare-darken.mjs", "js", "隔离变量：同场景同 seed，只差压暗"],
  ["arduino/dreamscope_sensor/dreamscope_sensor.ino", "cpp", "ESP32 固件：MPU6050 摇动(带力度峰值) / 编码器 / 两个实体按钮"],
];

// 脱敏：sk-、长十六进制、形如 xxx.yyy 的智谱 key、ghp_ 等
function redact(s) {
  return s
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})/g, "sk-***REDACTED***")
    .replace(/\bghp_[A-Za-z0-9]{20,}/g, "ghp_***REDACTED***")
    .replace(/\b[0-9a-f]{32}\.[A-Za-z0-9]{16,}\b/g, "***REDACTED***")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "***REDACTED-UUID***")
    .replace(/(API_KEY\s*=\s*)\S+/g, "$1***REDACTED***");
}

let out = `# DreamScope · 全部源码

> 由 \`node bundle.mjs\` 自动生成于 ${new Date().toISOString().slice(0, 16).replace("T", " ")}
> 密钥已脱敏；\`config.env\`（含真钥匙）不在此文件内。

## 这是什么

一个互动装置：观众说/写/画下一个梦 → AI 判读并生成一张抽象底图 → 底图展开成 WebGL 万花筒
→ 投到圆屏上。ESP32 上的摇动、旋钮和两个实体按钮通过 WebSocket 参与交互。

## 关键结构（读代码前先看这个）

- **不是 LangChain**，是手写管线。agent 特性集中在几个点上：
  一个纯函数路由器（\`routeDream\`）、一次自检重画（\`critiqueImage\`）、
  一个有目标/有工具/有上限的对话循环（\`/nightmare-chat\`）、一个记忆召回（\`recallEcho\`）。
- **dials 与 gates 分开**：\`darkness\`/\`warmth\` 是连续量，进 prompt；
  \`useNightmareStyle\`/\`offerChatGuide\` 是布尔，决定"什么存在"。
- **所有阈值只写一处**：\`dream-form.js\` 的 \`routeDream\`、\`server.js\` 的
  \`darknessLevel\`/\`resolveWarmth\`、\`kaleido.js\` 的 \`SHAKE_CUT\`。
- **已测出的供应商限制**（doubao-seedream-5-0）：\`seed\` 收下但忽略；
  \`negative_prompt\` 收下但无效；**没有 strength/denoise 参数**——
  未知参数被静默吞掉，只有 \`guidance_scale\`/\`watermark\`/\`negative_prompt\` 会按名校验。
  因此"力度"只能用 prompt 措辞表达。

## 存储现状（下一步要动的地方）

- 收藏的梦存在**浏览器 localStorage**，键 \`dreamGallery_v2\`（见 kaleidoscope.html）。
- 草图快照是 128px 的 **JPEG data URL**，塞在同一个 JSON 数组里。
- 服务端只往四个 jsonl 追加行：\`metrics\` / \`latency\` / \`shadow-extract\` / \`edit-verify\`，
  **都不含梦境原文**。
- **没有数据库、没有 schema、没有 \`dreams\` 表。**

## 已测得的延迟基线（走代理通道，中位/最慢）

| 路径 | 观众感知 t_visitor |
|---|---|
| 新梦 → 出图 | 59.5s / 90.8s |
| revise 改图 | 30.0s / 37.8s |
| 摇一摇（img2img） | 30–44s |
| WS 中继 | 0ms / 1ms |

其中出图本身占 42s（供应商侧），自检 6s，33% 的概率触发 +35s 的重画。
**这 59 秒里屏幕上没有任何反馈**——只有一句静态文案。

---

`;

for (const [path, lang, desc] of FILES) {
  if (!existsSync(path)) { out += `\n## ${path}\n\n_（文件不存在，跳过）_\n`; continue; }
  const src = redact(readFileSync(path, "utf8"));
  const lines = src.split("\n").length;
  out += `\n---\n\n## \`${path}\`\n\n${desc}  ·  ${lines} 行\n\n\`\`\`${lang}\n${src}\n\`\`\`\n`;
}

writeFileSync("全部源码.md", out);
const kb = Math.round(statSync("全部源码.md").size / 1024);
console.log(`已生成 全部源码.md（${kb}KB，${FILES.length} 个文件）`);

// 自检：确认没有漏网的真密钥
const body = readFileSync("全部源码.md", "utf8");
const leaks = [/sk-[A-Za-z0-9]{20,}/, /ghp_[A-Za-z0-9]{20,}/, /[0-9a-f]{32}\.[A-Za-z0-9]{16,}/];
const hit = leaks.filter(re => re.test(body));
console.log(hit.length ? `⚠️ 可能仍有密钥泄漏：${hit}` : "✅ 密钥自检通过");
