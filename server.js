import express from "express";
import { appendFileSync } from "fs";
import { Readable } from "stream";
import OpenAI from "openai";
import { initDreamForm, extractDream, extractScenes, routeDream, routeResolve, routeScenes } from "./dream-form.js";
// 图片格式嗅探独立成模块：storage.js 也要用，放这里会循环依赖
import { sniffImage, dataURL } from "./imgtype.js";
import { synth } from "./edge-tts.js";
import { updateProfile, getProfile, saveReflection, reflectionStale } from "./profile.js";
const RESOLVE_ROUTE = process.env.RESOLVE_ROUTE || "shadow";   // off | shadow（on 等数据够了再说）
import { openDB, ensureUser, insertDream, getDream, listSaved, markSaved, ownsDream,
         readImage, deleteDream, deleteUser, purgeUnsaved } from "./storage.js";
export { sniffImage, dataURL };   // 转出去，测试与既有引用不受影响
import { WebSocketServer } from "ws";
import { fetch as undiciFetch, setGlobalDispatcher, ProxyAgent } from "undici";

// ---------- 代理（国内本地代理环境用）----------
// 在 config.env 里设置 https_proxy=http://127.0.0.1:端口 即可。
// 用全局 dispatcher 走代理：对 JSON 和文件上传(语音转写)都兼容。
const proxyUrl =
  process.env.https_proxy || process.env.HTTPS_PROXY ||
  process.env.http_proxy || process.env.HTTP_PROXY || process.env.ALL_PROXY;
if (proxyUrl) {
  setGlobalDispatcher(new ProxyAgent(proxyUrl));
  console.log("已启用代理:", proxyUrl);
}

// ---------- 延迟测量（纯仪表：只计时、只记录，不改任何判定与顺序）----------
// 服务端只看得见自己那段；前端把它那段用同一个 sessionId 送来，两边才加得起来。
// 通道很重要：直连和走代理差两个数量级，不标通道的数字全是噪声。
const CHANNEL = process.env.LAT_CHANNEL || (process.env.https_proxy || process.env.HTTPS_PROXY ? "proxy" : "direct");
const bytesOf = (s) => (typeof s === "string" && s ? Math.round((s.length - (s.indexOf(",") + 1)) * 0.75) : 0);
// 把一次 await 包起来计时。返回值原样透传，异常原样抛出——不改变任何行为。
async function timed(seg, name, fn) {
  const t = Date.now();
  try { return await fn(); } finally { seg[name] = Date.now() - t; }
}
function logLatency(kind, sid, seg, extra = {}) {
  try {
    appendFileSync("latency.jsonl", JSON.stringify({
      at: new Date().toISOString(), side: "server", kind, sid: sid || null, channel: CHANNEL, ...seg, ...extra,
    }) + "\n");
  } catch (e) { console.error("latency 写入失败:", e.message); }
}

// ---------- OpenAI ----------
const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error("缺少环境变量 OPENAI_API_KEY，请先 export 后再启动。");
  process.exit(1);
}
const client = new OpenAI({ apiKey, baseURL: process.env.OPENAI_BASE_URL || undefined });
initDreamForm(client);   // 结构化梦境提取用同一个文字客户端
// DREAM_EXTRACT：off=只跑 classifyDream（默认）｜ shadow=两个都跑、classify 驱动管线、都记日志 ｜ on=extractDream 驱动
const DREAM_EXTRACT = process.env.DREAM_EXTRACT || "off";

// 影子模式：把两边结果记进 shadow-extract.jsonl（本地私有），供攒够数据后定阈值
function logShadow(dream, isNM, form, route) {
  try {
    appendFileSync("shadow-extract.jsonl", JSON.stringify({
      at: new Date().toISOString(), dream: String(dream).slice(0, 120),
      classify_isNightmare: isNM,
      valence: form.valence, intensity: form.intensity, mood: form.mood,
      confidence: form.confidence, setting: form.setting, entities: form.entities.length,
      useNightmareStyle: route.useNightmareStyle, offerChatGuide: route.offerChatGuide,
      agree_style: isNM === route.useNightmareStyle,
    }) + "\n");
    console.log(`[shadow] classify=${isNM} style=${route.useNightmareStyle} chat=${route.offerChatGuide} | v=${form.valence} i=${form.intensity} conf=${form.confidence} | ${String(dream).slice(0, 22)}`);
  } catch (e) { console.error("shadow 写入失败:", e.message); }
}

// 分镜影子日志：只记录，【不驱动任何东西】。出图路径一个字没改，仍然是一个梦一张图。
// 攒真实数据回答三个问题，再决定这套机器值不值得建：
//   一、多画面的梦占多少？  二、平均几幕？  三、"只有一幕是噩梦"的占多少？
// 成本：extract 那次调用多返回一个字段，零额外调用、零额外延迟。
function logScenes(dream, form, route, scenes) {
  try {
    const r = routeScenes({ ...form, scenes });
    appendFileSync("scene-shadow.jsonl", JSON.stringify({
      at: new Date().toISOString(), dream: String(dream).slice(0, 160),
      confidence: form.confidence, language: form.language,
      whole: { valence: form.valence, intensity: form.intensity, nightmare: route.useNightmareStyle },
      proposed: r.proposed, drawn: r.drawn, multi: r.multi, reason: r.reason,
      nightmareScenes: r.nightmareScenes,
      // 【只有一幕是噩梦】的情形单独标出来 —— 它直接决定 per-scene darkness 值不值得做
      mixedMood: r.multi && r.nightmareScenes > 0 && r.nightmareScenes < r.drawn,
      scenes: r.scenes.map(s => ({ setting: s.setting, valence: s.valence, intensity: s.intensity, gist: s.gist.slice(0, 60) })),
    }) + "\n");
    if (r.multi) console.log(`[分镜影子] ${r.proposed} 幕提议 → ${r.drawn} 幕可画 | 其中噩梦 ${r.nightmareScenes} 幕 | ${String(dream).slice(0, 24)}`);
  } catch (e) { console.error("分镜影子写入失败:", e.message); }
}

// 步骤1：按模式产出 { isNightmare }（下游只读这个）；shadow 模式额外跑 extract 并记录，但仍由 classify 驱动
async function step1Classify(dream, galleryCount) {
  if (DREAM_EXTRACT === "on") {
    // 【并发】分镜是独立一次调用，和主提取同时发 —— 墙钟不变（两条都是 ~2.5 秒）
    const [form, scenes] = await Promise.all([extractDream(dream), extractScenes(dream)]);
    const route = routeDream(form, { galleryCount });
    logScenes(dream, form, route, scenes);   // 影子：只写日志，不改下面返回的任何东西
    return { isNightmare: route.useNightmareStyle, form, route };
  }
  if (DREAM_EXTRACT === "shadow") {
    const [isNM, form, scenes] = await Promise.all([classifyDream(dream), extractDream(dream), extractScenes(dream)]);
    const rd = routeDream(form, { galleryCount });
    logShadow(dream, isNM, form, rd);
    logScenes(dream, form, rd, scenes);
    return { isNightmare: isNM };   // classify 驱动管线，extract 只观察
  }
  return classifyDream(dream);
}
// 出图单独一个客户端：可走自己的代理（官方 OpenAI 出图需 Veee），文字客户端则直连 aiberm
const imageProxy = process.env.IMAGE_PROXY;
const imageDispatcher = imageProxy ? new ProxyAgent(imageProxy) : undefined;
const imageClient = new OpenAI({
  apiKey: process.env.IMAGE_API_KEY || apiKey,
  baseURL: process.env.IMAGE_BASE_URL || undefined,
  fetch: imageDispatcher ? ((url, init = {}) => undiciFetch(url, { ...init, dispatcher: imageDispatcher })) : undefined,
});
// 图生图/编辑直接 POST（绕过 SDK，确保 image 参数被传）
const imageFetch = imageDispatcher ? ((url, init = {}) => undiciFetch(url, { ...init, dispatcher: imageDispatcher })) : ((url, init) => fetch(url, init));
const IMAGE_API_BASE = (process.env.IMAGE_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
const IMAGE_KEY = process.env.IMAGE_API_KEY || apiKey;

// 出图模型：如遇 "must be verified" 之类报错，把下面改成 "dall-e-3" 即可
const MODEL = process.env.IMAGE_MODEL || "gpt-image-2";  // 出图模型（StepFun: step-1x-medium）

// ---------- 三种风格抽签（每种被抽到的概率均为 1/3）----------
// 三段为你提供的「Style 部分」原文（各自的 Avoid / Strictly no 都保留）；
// 「转化」（POV + 噩梦→温柔 + 抽象无脸）统一在出图前由 interpretDream 完成，三种风格共用。
export const STYLES = {
  // 只描述「怎么画」：笔触、质感、边缘、形态如何生成。
  // 不含调色板（归 PALETTE，由 darkness×style 决定）、不含构图（归草图/场景）、不含具体物件（那是内容）。
  // 判据：对每个名词问「这东西可能出现在某人的梦里吗？」——会 → 是内容，拿掉。
  // 1. 几何海报：拼贴、几何/像素、硬边
  geometric:
    `Style: bold abstract geometric poster, playful and design-forward. Translate the dream into symbolic graphic forms rather than a literal scene. Build everything from flat irregular polygons, pixel-like stair-step shapes, grid tiles, checker patterns, stripe textures, translucent overlays, and textured fills such as halftone, grid, checker, stripes, light grain and print-like noise. Crisp hard edges, poster-like collage, minimal shading, no realistic depth. Avoid painterly gradients, detailed illustration, photorealism, or 3D rendering. Strictly no text, logos, borders, faces, facial features, monsters, eyes, dark figures, black silhouettes, chase scenes, looming shapes, horror mood, heavy shadows, or threatening scale contrast.`,
  // 2. 铅笔淡彩绘本：软铅笔线 + 极淡的水彩，一个简单主体 + 周围飘散的小笔触
  // 【媒介是铅笔不是钢笔】用户给的参考全是石墨铅笔的软线，硬黑墨线是另一种东西。
  // 【留白要有东西飘】"元素太少"是用户的原话：主体之外必须有叶子、星芒、水滴、小花这类
  //   小笔触把空间填住 —— 但是【飘散】不是【塞满】，参考里白纸仍然大量透出来。
  // 【淡彩是允许的】早先我写死了 "no wash, no gradient"，参考里恰恰有柔和的天空晕染；
  //   真正要禁的是点阵和颗粒纹理（用户说点很奇怪），不是水彩本身。
  // 线的松紧归 LINE 那张表按暗度分档，这里只定媒介、构成与色调。
  doodle:
    `Style: a soft pencil-and-watercolour storybook doodle, gentle and childlike. Draw everything with a delicate light GRAPHITE PENCIL line — thin, slightly soft and grainy, a little sketchy and unsure, sometimes doubled where the hand went over it again; never a hard black ink outline, never a crisp uniform vector edge. Compose one simple central subject — the few things the dream is really about, drawn as rounded, simplified, childlike forms. EVERY person, animal and creature in the picture is drawn the same single way, in every mood without exception: a small chubby rounded cartoon body with a large simple round head, short stubby arms and legs, soft plump outlines and no facial features at all — like a picture-book mascot or a soft toy. Never a realistic or detailed figure, never a tall gaunt elongated body, never a shadow or a dark silhouette of a person. Then let the space around and behind the subject be populated with many SMALL DRIFTING MARKS. Each drifting mark is a tiny, simplified, repeated drawing of something that already belongs to this particular dream — the specific things to use are listed further down. They float free of gravity across the whole square at varied sizes and angles, denser near the subject and thinning out toward the corners, so that no large region of the page is left completely bare. Use only the listed things; invent no decorative filler of your own. The picture is carried by PENCIL LINE, not by colour: draw generously in line — contour lines, a second pass around a shape, short hatching to suggest a fold or a shadow, small repeated strokes for grass, fur, ripples, steam — so the page reads as a drawing that has been lightly tinted, never as a painting. Colour is soft transparent watercolour, and the rule is WHERE it goes: tint MOST OF THE DRAWN SHAPES — the subject, the objects around it, many of the small drifting marks — so the picture clearly reads as coloured, each tint gentle and see-through but definitely there, never chalky-faint and never flat opaque. THE BACKGROUND STAYS BARE WHITE PAPER: no full-page wash, no filled-in sky, no coloured ground, nothing washed behind the drawing. Colour belongs inside the drawing, not behind it. Keep the whole picture HIGH-KEY and airy, and let the darkest thing anywhere on the page be a mid-grey pencil line. Quiet, tender, hand-made, like a page from a children's picture book. Avoid hard black ink outlines, thick uniform strokes, bold or saturated colour, flat opaque fills, heavy shading, realistic rendering, digital polish, clean vector graphics, crayon or marker texture, dot grid, polka dots, ruled or graph paper lines, speckled or mottled paper grain, sparse empty compositions with only a handful of marks, and generic decorative filler — no sparkles, stars, hearts, bubbles, petals, leaves or flowers unless the listed drifting marks actually call for them. Strictly no text, letters, numbers, logos, borders, faces, facial features, monsters, eyes, dark figures, black silhouettes, chase scenes, looming shapes, horror mood, heavy shadows or large dark colors or threatening scale contrast.`,
  // 3. 柔焦渐变：奶雾、无界渐变、羽化边缘（本来就只写画法，只拿掉了调色板那句）
  softfocus:
    `Style: dreamy soft-focus airbrushed poster illustration; abstract editorial graphic design with a gentle children's-book feeling. Use a milky background, subtle seamless gradients, translucent mist-like blending, feathered edges, powdery grain, and soft symbolic forms. Tones blend smoothly with almost no visible boundaries. Use large, soft, bulky abstract forms and rounded silhouette-like color masses. Forms should feel like simplified poster shapes, softly blurred and overlapping, rather than small detailed icons or literal objects. Strictly no text, logos, borders, faces, facial features, monsters, eyes, dark figures, black silhouettes, chase scenes, looming shapes, horror mood, heavy shadows, or threatening scale contrast.`,
};

// ---------- 调色板层：由 darkness × style 决定（硬编码九格，可测可复现）----------
// 「暗」在每种风格里不是同一件事：柔焦的暗是冷雾，海报的暗是深色而非黑色，线稿的暗是笔触密度。
// 一句通用的「避免大面积纯黑」会误伤本来就正常的风格，所以分风格写。
export const PALETTE = {
  geometric: {
    warm: "Palette: bright, saturated color fields; high-key and lively.",
    mild: "Palette: desaturated and cooled color fields, with a few deeper blocks; muted rather than bright.",
    dark: "Palette: deep indigo, dark wine, ink green and similar DEEP BUT STILL COLOURED fields; explicitly not pure black, and never a large flat black mass.",
  },
  // 【这三格只许讲颜色】旧版 dark 格写的是 "darkness comes from LINE DENSITY —
  // strokes multiply, overlap and press harder" —— 那是运笔技法，不是调色板。
  // 扩散模型不执行技法，只对外观名词有反应，它把「密度」理解成「到处涂满」。
  // 线的松紧已搬到 LINE，这里回归本职：什么颜色、多亮。
  // 【中间档】走过两个极端：v6 整页蓝水彩（太重），v7 几乎无色（太淡）。
  // 分界不在浓淡，在【上在哪】—— 画出来的东西要有颜色，纸底不许上色。
  doodle: {
    warm: "Palette: soft leaf green, sky blue, cream, butter yellow and warm peach — gentle and translucent but clearly visible, filling most of the drawn shapes while the paper behind them stays white.",
    mild: "Palette: the same tints cool and grey a little — dusty blue, sage, pale lilac, muted clay — still clearly present on the shapes, just quieter and less varied.",
    dark: "Palette: colour drains toward cool grey-blue and pale slate on the shapes, and the pencil line darkens toward graphite grey. Still no black fills, no large dark masses, and still no wash on the background.",
  },
  softfocus: {
    warm: "Palette: bright, luminous, translucent tones.",
    mild: "Palette: the mist cools and dims slightly; tones stay soft.",
    dark: "Palette: deep, cool gradient layers and darkened mist; the darkness is GRADIENT, never a hard block.",
  },
};

// ---------- 线的质感层：由 darkness 决定（目前只有 doodle 有意义）----------
// 为什么单独一张表，不塞进 PALETTE：这是【第三根轴】，和颜色无关。
// 线描的「暗」本来就不是颜色暗，是线乱 —— 乱线确实很适合表达糟糕的心境，这一档要保留。
// 【但必须有上限】eval-05（舞台焦虑, darkness=0.7）整张糊成不可读的线球，
// 因为旧措辞只说「加倍、重叠、下笔更重」，从没说停在哪。所以 dark 档里写死两条边界：
//   一、乱的是【细线】，不是涂实涂黑的块；二、总得留几个还认得出来的小图。
// 没有条目的风格返回空串（几何/柔焦没有「线」这一维，不要硬给它一个）。
export const LINE = {
  doodle: {
    warm: "Line quality: the pencil is calm and unhurried — one soft settled stroke per form, shapes rounded and open, the small drifting marks spaced lightly.",
    mild: "Line quality: the pencil is more restless — forms are gone over two or three times and wobble, and the small marks gather closer and start to overlap; each shape is still clearly readable on its own.",
    dark: "Line quality: the pencil loses its calm — lines are scribbled over, retraced and tangled into knots, and the small marks swarm and overlap until the paper between them nearly closes up. Even so, keep every line THIN and grey: this is tangled pencil line, NOT filled, blacked-in or solidly shaded areas, and a few shapes must stay clearly readable.",
  },
};
export function lineBlock(level, styleKey) {
  return (LINE[styleKey] && LINE[styleKey][level]) || "";
}

// ---------- 彩色画笔：固定几支，不用取色器 ----------
// 为什么不用取色器：扩散模型对 #4A7C59 这种精确色值反应不可靠，对「deep green」这类
// 名字反应好得多。固定笔可以在定义时就把名字写好，不必从 hex 反推。
// 这张表是唯一来源——前端通过 GET /pens 取，不在别处复制一份 hex。
// name 为空 = 这支笔【不表达颜色意见】（默认黑与橡皮）。
export const PEN_DEFAULT = "#15171f";
export const PEN_ERASER = "#e9e7df";
export const PENS = [
  { hex: "#15171f", name: "", label: "墨黑" },              // 默认：不表达颜色意见
  { hex: "#3b6ea5", name: "deep blue", label: "深蓝" },
  { hex: "#2e9c9c", name: "teal", label: "青绿" },          // 补蓝与绿之间的空档
  { hex: "#4a7c59", name: "deep green", label: "深松绿" },
  { hex: "#e8a33d", name: "amber", label: "琥珀" },
  { hex: "#c25b4e", name: "brick red", label: "砖红" },
  { hex: "#8c6bb1", name: "muted purple", label: "灰紫" },
  { hex: "#d9a6b0", name: "dusty pink", label: "藕粉" },
  { hex: "#e9e7df", name: "", label: "橡皮" },              // 与纸底同色
];
const PEN_BY_HEX = new Map(PENS.map(p => [p.hex.toLowerCase(), p]));

// ---------- 从笔迹算调色板（不数像素，直接从 strokes 算）----------
// 每种颜色的占比 = 该色所有笔画的（长度 × 笔宽）之和 / 全部墨迹之和。
// 【分母包含黑色】——这是「扔掉占比<5%」那条规则能起作用的前提：
// 若分母只算彩色，一整张黑图里手滑点的一个绿点会变成 100% green。
// 黑色只参与分母（它是弃权），不会被列进 palette（它没有名字）。
// 橡皮不是墨迹，完全不算。
const PALETTE_MIN_SHARE = 0.05;   // 低于此比例视作手滑，丢弃
const PALETTE_MAX = 3;            // 最多取三种
export function sketchPalette(sketchJson) {
  const strokes = Array.isArray(sketchJson?.strokes) ? sketchJson.strokes : [];
  const ink = new Map();
  let total = 0;
  for (const s of strokes) {
    const hex = String(s?.c || "").toLowerCase();
    if (!hex || hex === PEN_ERASER) continue;          // 橡皮不是墨迹
    const w = Number(s?.w) || 1;
    const pts = Array.isArray(s?.p) ? s.p : [];
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      const dx = (pts[i][0] - pts[i - 1][0]), dy = (pts[i][1] - pts[i - 1][1]);
      len += Math.hypot(dx, dy);
    }
    if (pts.length && len === 0) len = w;               // 单点：按一个笔头算，不当成 0
    const amount = len * w;
    if (!(amount > 0)) continue;
    ink.set(hex, (ink.get(hex) || 0) + amount);
    total += amount;
  }
  if (!total) return { palette: [], hasColour: false };
  const palette = [...ink.entries()]
    .filter(([hex]) => (PEN_BY_HEX.get(hex)?.name || "") !== "")   // 无名 = 弃权，不进调色板
    .map(([hex, amount]) => ({ hex, name: PEN_BY_HEX.get(hex).name, share: amount / total }))
    .filter(p => p.share >= PALETTE_MIN_SHARE)
    .sort((a, b) => b.share - a.share)
    .slice(0, PALETTE_MAX)
    .map(p => ({ ...p, share: Number(p.share.toFixed(2)) }));
  // hasColour 以「算出来还剩东西」为准，而不是「画过一笔非黑的」——
  // 否则手滑一下也会切走整条色相通道。
  return { palette, hasColour: palette.length > 0 };
}

// 均匀随机：三个 key 概率各 1/3
export function drawStyle() {
  const keys = Object.keys(STYLES);
  const key = keys[Math.floor(Math.random() * keys.length)];
  return { key, text: STYLES[key] };
}

function buildPrompt(dream, styleText, layout) {
  // 草图只供构图，画风仍由 styleText 决定 —— 末句是防止它把「照着草图摆」误解成「画成草图」
  const composition = layout
    ? `Composition: arrange the scene like this — ${layout} Follow this spatial arrangement, but render it fully in the STYLE described above; never draw outlines, sketch strokes or a diagram.\n`
    : "";
  return `Create a new 1:1 square DreamScope image. Do not use or edit any previous image.
${styleText}
${composition}Keep the palette soft and luminous; avoid large masses of dark, black or blood red (small accents only).
This is a 1:1 square that will later be processed by a kaleidoscope shader, so do not apply any mirror, radial symmetry or kaleidoscope effect yourself.
Dream: ${dream}`;
}

// ---------- 出图前理解梦境：POV 转换 + 噩梦转化 ----------
// 用 gpt-4o-mini 把第一人称梦境改写成「梦里那双眼睛看到的场景」，
// 若是噩梦则把恐怖元素转化成温柔明亮的版本，输出一句可直接画的英文场景。
// 受控词表：标签只能来自这个固定列表 -> 相近概念落到同一个词 -> 「共享1个标签」即可聚类
const TAG_VOCAB = "water, ocean, sky, star, space, light, nature, forest, mountain, plant, flower, animal, bird, fish, insect, city, building, home, road, vehicle, food, music, people, family, abstract, geometric, magic, warm, calm, playful, scary, lonely";
const VOCAB_SET = new Set(TAG_VOCAB.split(",").map(s => s.trim()));
function stemTag(s){ s = String(s).toLowerCase().trim(); if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1); return s; }
// 归一后只保留词表内的词，最多 6 个
export function normTags(arr){ return Array.isArray(arr) ? [...new Set(arr.map(stemTag).filter(t => VOCAB_SET.has(t)))].slice(0, 6) : []; }

// ---------- Prompt 1：只判定，不转译 ----------
async function classifyDream(dream) {
  const system = `判断这段梦境是否属于噩梦/令人不安的梦。出现追逐、怪物、黑暗中的威胁、危险、坠落、被困、失去、分离、恐慌、暴力、死亡等恐惧或痛苦体验，即算噩梦。只判定，不解释。严格返回 JSON：{"isNightmare": true 或 false}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [ { role: "system", content: system }, { role: "user", content: dream } ],
      response_format: { type: "json_object" },
      temperature: 0,
    });
    return { isNightmare: !!JSON.parse(r.choices[0].message.content).isNightmare };
  } catch (e) {
    console.error("判定失败，按美梦处理:", e.message);
    return { isNightmare: false };
  }
}

// ---------- 噩梦分支：忠实呈现，不美化 ----------
// 「被看见」本身是直面的第一步。恐惧用剪影、暗影、压迫感表达——梦境式的怕，不是血腥的怕。
// 顺便让它写好对话的开场白：一句接住情绪 + 一个引导性的问题（意象排练疗法的路子）。
async function interpretNightmare(dream) {
  const system = `You prepare dreams for DreamScope. This dream is frightening — depict it HONESTLY. Do NOT soften, replace or reassure.

Output ONE vivid visual scene following ALL rules:
1. POINT OF VIEW: only what the dreamer sees through their own eyes; never the dreamer's own body or face.
2. Depict the frightening presence faithfully — as dark silhouettes, looming shapes, shadows, oppressive scale — keeping it abstract and dreamlike. Fear through shape, colour and atmosphere. NEVER gore, blood, wounds, or graphic violence. No faces or facial features on anything.
3. Keep the dream's real imagery: if a monster chases, show the chase's tension (a looming dark form, a narrow path, a small bright figure of light in the distance is allowed only if the dream has one).
4. Scene in English, concrete and visual, 1-3 sentences. No text in the scene.

Also choose 2-5 tags from ONLY this list: ${TAG_VOCAB}.

Also write "opener": the FIRST line (Chinese, 1-2 short sentences) of a gentle conversation with the dreamer: briefly acknowledge how the dream feels, then ask ONE guiding question that invites them to imagine facing it with more power or company (e.g. 「被追着跑真的很吓人。如果有朋友和你在一起，是不是就能一起面对了？」). Warm, specific to THIS dream, never clinical.

Strict JSON only: {"scene":"...","tags":["..."],"opener":"..."}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [ { role: "system", content: system }, { role: "user", content: dream } ],
      response_format: { type: "json_object" },
      temperature: 0.7,
    });
    const out = JSON.parse(r.choices[0].message.content);
    return { scene: out.scene || dream, tags: normTags(out.tags), opener: out.opener || "这个梦听起来不轻松。想聊聊吗——如果多一点力量或陪伴，它会不会不一样？" };
  } catch (e) {
    console.error("噩梦解读失败，回退原文:", e.message);
    return { scene: dream, tags: ["scary"], opener: "这个梦听起来不轻松。想聊聊吗——如果多一点力量或陪伴，它会不会不一样？" };
  }
}

// 噩梦用的风格变体：保留画风本身，解除「不许画怪物/暗影/恐怖氛围」的禁令
// （三套 STYLES 的禁令都写在以 "Strictly no text" 开头的那句里，整句替换）
// 只精确移除「恐惧相关」的禁止词，其余禁止项（防大面积黑、防写实/照片感等）一律保留。
// 旧写法 /Strictly no text[^.]*\./ 会把整句连同这些护栏一起替换掉——正好在最需要它们的噩梦分支。
export const FEAR_TERMS = [
  "monsters", "eyes", "dark figures", "black silhouettes", "chase scenes",
  "looming shapes", "horror mood", "heavy shadows", "threatening scale contrast",
];
// 【「可怕的东西长什么样」也是分风格的】和 PALETTE、LINE 同一个道理：
// 几何和柔焦本来就抽象，"剪影/压迫的形状"在那里是对的措辞；
// 但 doodle 是圆滚滚的绘本人物，同一句话会让它画出一个瘦长的无脸人 —— 用户原话
// 「one is faceless man that is actually scary」。噩梦档不该换一套人物画法，
// 只该让同一个圆人物变大、变近、笔触变躁。
export const FEAR_LOOK = {
  doodle: " Frightening presences keep exactly the same rounded cartoon body as everything else in the picture — they are only larger, closer, or drawn with a more agitated pencil. Never a gaunt, elongated, realistic or shadowy human figure.",
};
const FEAR_LOOK_DEFAULT = " Frightening presences may appear as abstract dark silhouettes or looming shapes, never gory or graphic.";
export function nightmareStyle(text, styleKey) {
  let out = text;
  for (const t of FEAR_TERMS) {
    out = out.replace(new RegExp(`,\\s*${t}\\b`, "gi"), "")   // 逗号分隔项
             .replace(new RegExp(`\\s+or\\s+${t}\\b`, "gi"), "");  // 「or xxx」收尾项
  }
  return out.replace(/\s{2,}/g, " ").replace(/\s+([.,])/g, "$1")
    + (FEAR_LOOK[styleKey] || FEAR_LOOK_DEFAULT);
}

function buildNightmarePrompt(dream, styleText, layout) {
  const composition = layout
    ? `Composition: arrange the scene like this — ${layout} Follow this spatial arrangement, but render it fully in the STYLE described above; never draw outlines, sketch strokes or a diagram.\n`
    : "";
  return `Create a new 1:1 square DreamScope image. Do not use or edit any previous image.
${styleText}
${composition}The mood may be uneasy and shadowed — darker tones and oppressive shapes are allowed. Keep it dreamlike and abstract, never gory.
This is a 1:1 square that will later be processed by a kaleidoscope shader, so do not apply any mirror, radial symmetry or kaleidoscope effect yourself.
Dream: ${dream}`;
}

// ---------- Memory recall：画廊 → 回声。让画廊从「存储」变「会回忆」 ----------
// 边界（写死进 prompt）：只提意象的重现，不做心理分析、不下结论、不问现实；呼应不够就返回空串。
// 宁可沉默，不可硬凑——硬凑的「洞察」比没有更毁体验。server 无状态，摘要由前端随请求捎来。
async function recallEcho(dream, form, digest) {
  if (!Array.isArray(digest) || digest.length < 2) return ""; // 旧梦太少，不值得回声
  // 锚点改用 temperature 0 提取的 setting/entities（tags 出自 0.7~0.8 的创作调用，同一个梦两次不同，记忆不能建在这上面）
  const names = a => (Array.isArray(a) ? a.map(e => (e && e.name) || e).filter(Boolean).join("、") : "");
  const past = digest.slice(0, 40)
    .map(g => `- ${g.date || ""} 地点[${g.setting || ""}] 意象[${names(g.entities) || (g.tags || []).join("、")}] ${String(g.dream || "").slice(0, 50)}`)
    .join("\n");
  const system = `你在看一个人的梦境日记。规则：
- 锚点是【刚出现的新梦】。只有当新梦里的某个意象（水、追逐、飞翔、某种动物、某个场所…）也在过去出现过，才算呼应。
- 新梦里【没有】的元素，哪怕过去反复出现，也一律忽略、返回空串。绝不描述过去梦与梦之间的呼应。
- 命中就用一句温柔的话点出「这个意象又出现了」以及它这次的变化，如「水已经是第三次出现了。上次你在下沉，这次你浮着。」
- 绝不做心理分析、不下结论、不询问现实生活、不安慰说教。
- 呼应不够明显（新梦的意象在过去只出现过一次或压根没出现，或只是泛泛相似）就返回空字符串——宁可沉默。
严格 JSON：{"echo":"一句中文，或空字符串"}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: `过去的梦：\n${past}\n\n刚出现的新梦：地点[${(form && form.setting) || ""}] 意象[${names(form && form.entities)}] ${dream}` },
      ],
      response_format: { type: "json_object" },
      temperature: 0.5,
    });
    return String(JSON.parse(r.choices[0].message.content).echo || "").trim();
  } catch (e) {
    console.error("回声失败，静默:", e.message);
    return "";
  }
}

async function interpretDream(dream) {
  const system = `You prepare dreams for DreamScope, an app that turns dreams into gentle, colorful, emotionally soothing images.

You receive a dream (often fragmented; Chinese or English). Reinterpret it and output ONE vivid VISUAL SCENE to be drawn, following ALL rules:

1. POINT OF VIEW: Show only what the dreamer would see through their own eyes. Never include the dreamer's own body, face or hands, and never a figure standing in for the narrator. Other people, animals or creatures may appear only as soft, faceless forms.

2. IF the dream is frightening or distressing (a chasing presence, monster, darkness, danger, loss, separation, panic, violence, death): do NOT depict the frightening thing literally. Replace it completely with a harmless, soft, glowing companion — a warm mist, a gentle cloud, a lantern-like glow, a flower-shadow, or a protective pastel shape. The feeling should be reassurance, guidance, and being led back toward warmth.

3. IF the dream is already happy or neutral: stay faithful to its own imagery and mood. Do NOT add a companion, mist or glow it does not contain; only make it gentle and dreamlike.

4. Keep the scene abstract and dreamlike — suggest things through simple shapes, silhouettes, colour and atmosphere rather than literal detail. No faces or facial features; any person or creature is only a soft, faceless presence.

5. Capture the dream's core imagery and feeling. Write the scene in English, concrete and visual, 1-3 sentences. Never mention dreams, nightmares, fear, reinterpretation, or that you changed anything. No text or letters in the scene.

Also choose 2-5 tags that best fit the dream, using ONLY words from this fixed list: ${TAG_VOCAB}. Respond with strict JSON only: {"isNightmare": true or false, "scene": "the visual scene to draw", "tags": ["tag","tag"]}.`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: dream },
      ],
      response_format: { type: "json_object" },
      temperature: 0.8,
    });
    const out = JSON.parse(r.choices[0].message.content);
    return { isNightmare: !!out.isNightmare, scene: out.scene || dream, tags: normTags(out.tags) };
  } catch (e) {
    console.error("理解梦境失败，回退原文:", e.message);
    return { isNightmare: false, scene: dream, tags: [] };
  }
}

// 暗度分档：数字只出现在这里。两个 prompt 各自根据档位选自己的措辞——
// 否则下次调暗度会改一处忘一处，然后同时对 Seedream 说「允许压迫暗影」和「保持明亮通透」，
// 它不会报错，只会静静给你一个每次都不一样的中间态。
export function darknessLevel(darkness) {
  if (darkness <= 0) return "warm";
  if (darkness <= 0.5) return "mild";
  return "dark";
}

// ---------- 摇一摇的力度分档 ----------
// 【实测】doubao-seedream-5-0 的 img2img 没有 strength / denoise 这类参数：
// 未知参数会被静默吞掉（塞 __nonsense_param__ 也返回 200），只有 guidance_scale /
// watermark / negative_prompt 会被按名字校验。所以力度只能用措辞表达——粗糙，
// 但 RESOLVE_PROMPT 那三档已经证明措辞分档确实出得来效果。
// 三档就够，不做连续插值（和 darkness 同一个理由：中间态无法验证也无法复现）。
export const SHAKE_PROMPT = [
  // 轻晃：涟漪一下，构图颜色都保留
  "像有人轻轻晃了一下这张画：主体、构图、配色全部保持不变，只让画面像水面被碰了一下那样泛起细小的涟漪——边缘轻微流动，纹理略微错位，光斑轻轻晃了晃。改动要很小，一眼还是同一张画。",
  // 中等：认得出是同一个梦，细节重排
  "像有人摇动了这张画：主体和整体氛围保持不变，但画面里的元素被摇散又重新落定——位置和疏密重新安排，次要的细节换了模样，颜色略有偏移。要能一眼认出还是同一个梦，但确实被摇过了。",
  // 用力：只留主体和情绪，其余重来
  "像有人用力摇散了这张画：只保留画面的主体和情绪基调，其余全部重新落定——构图打散重排，背景、纹理、次要元素统统换过，配色明显改变。仍是同一个梦的另一种样子，不是另一个梦。",
];
export function shakePrompt(tier) {
  const t = Math.max(0, Math.min(2, Number(tier) || 0));
  return SHAKE_PROMPT[t];
}

// ---------- resolve 的暖化分级 ----------
// 一次性跳到温暖 = 「不问就美化」从管线另一头冒出来。暖化必须由用户的投入挣得：
// 聊了几轮 + 这是第几次改图。梦越重(intensity)越不容易一步到暖 —— 重梦需要更多投入才走到同一档。
// 分级之后三次 img2img 才有意义：每次再走远一点，读起来是「逐渐化解」，不是「换了张画」。
// 所有 resolve 相关阈值只在这里出现。
export function resolveWarmth(turnsUsed, imgRound, intensity) {
  const t = Math.min(Math.max(Number(turnsUsed) || 0, 0), 5) / 5;          // 0..1 对话投入
  const r = (Math.min(Math.max(Number(imgRound) || 1, 1), 3) - 1) / 2;     // 0..1 改图投入
  const i = Number.isFinite(intensity) ? Math.min(Math.max(intensity, 0), 1) : 0.5;
  return Math.max(0, Math.min(1, 0.5 * t + 0.5 * r - 0.3 * i));           // 重梦要多投入才够
}
export function resolveLevel(w) {
  if (w < 0.25) return "loosen";    // 只松动：仍是暗的
  if (w < 0.6) return "lighten";    // 明显透气：天将亮
  return "warm";                    // 明显温暖：乌云散开
}
// 【三档共有的硬规则】
// 目标收敛过一次：不再要求"把那个可怕的东西移除"——实测 img2img 做不到，
// 它会加东西、会改颜色，但不会移除源图里的主导形状（火照烧、怪兽照在）。
// 现在只要求一件能做到、也足够的事：【形状可以留着，但不许还是黑的】。
// 恐怖感的来源是大块暗色和刺目的红，不是轮廓本身。
const RESOLVE_COMMON = `
【最重要的一条：整幅画不许有大面积的暗色或刺目的红】
1. 画面里原来那些【大块的黑、近黑的深色】必须被重新上色 —— 不是删掉那个形状，是让它不再是黑的。
   保留它的轮廓和位置，但把它画成【明亮柔和的颜色】：奶白、浅金、蜜色、藕粉、浅薄荷、雾蓝、浅灰紫。
   一团黑影可以变成一团被光照亮的浅色云雾；一个黑色的身形可以变成浅金或雾蓝的身形。
2. 【不允许出现鲜红、血红、警示红、橙红的火光】。红色只能是很淡的暖桃、藕粉这种方向。
3. 整幅画的基调必须是【温馨、明亮、通透】的：像清晨的光照满房间，像午后隔着纱帘的日光。
   最深的颜色也只能是中等明度的彩色，不能有接近黑的区域。

【其次】
4. 用户说到的那些化解的东西，用它们自己的颜色画：水是蓝与青、光是金与奶白、同伴是明亮柔和的暖色。绝不要画成黑色剪影。
5. 保持画风、笔触和画面的基本结构，让人认得出这是刚才那个梦。
6. 【如果原图是线描】原来那些缠绕、打结、反复涂抹的乱线，要重新整理成流畅、清晰、一笔画成的细线：
   同样的东西还在同样的位置，但线条平静下来了，图与图之间重新透出空白的纸。
   绝不要把乱线涂实、涂黑或加重——化解是线条松开，不是线条变重。
`;
// 三档只区分【改动幅度】，不区分冷暖 —— 任何一档都必须是温馨明亮的。
export const RESOLVE_PROMPT = {
  loosen: RESOLVE_COMMON + "在此基础上，改动【克制】一些：保留原来的构图和元素位置，主要是把暗部整体重新上色、让光铺满。具体变化：",
  lighten: RESOLVE_COMMON + "在此基础上，改动【明显】一些：允许重新安排画面里的元素，让化解的过程占据更大篇幅，但仍能看出是原来那个场景。具体变化：",
  warm:   RESOLVE_COMMON + "在此基础上，改动【彻底】一些：允许把这个场景重新想象成危险过去之后的样子，构图可以大幅改变，只保留画风与主要角色。具体变化：",
};

// ---------- 飘散元素：只能来自这个梦，不能是通用装饰 ----------
// 【为什么要有这个函数】飘散的小元素本来是硬编码在 doodle 画风里的（"叶子、星芒、
// 水滴、小花"），于是每个梦都长出同一间花店。这违反了 STYLES 自己写的规矩：
// 「对每个名词问『这东西可能出现在某人的梦里吗？』——会 → 是内容，拿掉」。
// 现在由 buildScene 按梦产出，这里只做校验，因为模型仍然会偷懒回答 sparkles：
//   一、黑名单直接丢掉通用装饰；二、丢光了就从 entities 兜底；
//   三、还是没有就返回空数组，让 prompt 改口说「从场景里自己挑」，绝不塞回硬编码的花。
// 只有 doodle 有这一层（几何/柔焦没有「飘散的小记号」这个概念，不要硬给）。
export const USES_MOTIFS = new Set(["doodle"]);
const GENERIC_MOTIFS = /^(sparkles?|stars?|starbursts?|twinkles?|glitter|flowers?|blossoms?|petals?|leaf|leaves|hearts?|bubbles?|dots?|specks?|swirls?|squiggles?|shapes?|lights?|orbs?|clouds?|patterns?|decorations?)$/i;
export function cleanMotifs(raw, form) {
  const out = [];
  const take = (s) => {
    if (out.length >= 6) return;
    // 必须先卡类型：String(42) = "42"、String({}) = "[object Object]"，
    // 两个都过得了长度和黑名单，会被当成正经的飘散元素塞进 prompt。
    if (typeof s !== "string") return;
    const t = s.trim().toLowerCase().replace(/[.。,，;；]+$/, "");
    if (!t || t.length > 28) return;
    const head = t.replace(/^(a|an|the)\s+/, "").replace(/^(small|tiny|little)\s+/, "");
    if (!head || head.split(/\s+/).length > 3) return;   // 三个词以上就不是「一个小记号」了
    if (GENERIC_MOTIFS.test(head)) return;               // 通用装饰：正是用户说的「out of nowhere」
    if (out.includes(head)) return;
    out.push(head);
  };
  (Array.isArray(raw) ? raw : []).forEach(take);
  if (out.length < 2 && form) (form.entities || []).forEach(e => take(e && e.name));
  return out;
}

// 【口述的梦有一千字，这里原来只喂前 200 个】
// 实测就是这一刀造成了两个毛病，而且是同一个原因：
//   一个 1009 字的森林梦，切到 200 字之后模型只看到"很美的森林，我感觉很好"，
//   后面 809 字（看不清的那个点、焦虑、跃出森林）它一个字没见过。
//   于是 —— 5/5 次凭空多出一条狗和一个朋友，0/5 次画到梦真正讲的事。
//   放到 1200 字之后：0/5 凭空添人添狗，3/5 抓到核心。
// 200 这个数大概是当年按"一句话的梦"定的；语音输入进来之后就不成立了。
// 上限仍然要有（防超长输入把 prompt 撑爆），但要够装下一个正常口述的梦 ——
// 4000 字约等于连说十分钟，比 gpt-4o-mini 的上下文便宜得多，不值得为省这点钱冒切掉内容的险。
const DREAM_FOR_SCENE = 4000;

// ---------- 合并版：吃 DreamForm，一次调用产出场景+标签+开场白 ----------
// 取代 interpretDream / interpretNightmare 两个"各读一遍原文"的函数：这里不再重新判断梦，
// 直接用已提取的 setting/entities/mood，并用 darkness(0..1) 这个连续 dial 决定"多暗"——
// 于是二元(噩梦/非噩梦)变成了平滑刻度：焦虑梦(darkness≈0.5)得到"微暗"，恐惧梦(≈0.9)才"忠实压暗"。
async function buildScene(form, route, dreamText) {
  const darkness = route.darkness;
  const lang = form.language === "en" ? "English" : "Chinese";
  const entityList = (form.entities && form.entities.length)
    ? form.entities.map(e => `${e.name} (${e.kind}${e.look ? ", " + e.look : ""}${e.count > 1 ? ", x" + e.count : ""})`).join("; ")
    : "none named";
  const level = darknessLevel(darkness);
  const darkGuide = level === "warm"
    ? "This dream is warm or neutral — keep the scene luminous and gentle."
    : level === "mild"
      ? "This dream carries MILD unease — render it a touch muted and cool, with soft shadows; uneasy but not frightening, never dark or gory."
      // 【只说处境和感受，不说怎么画】原文写的是"画成黑剪影、压迫的形状、浓重的阴影"，
      // 那是渲染指令 —— 它会穿过 scene 文本，把画风层的规定顶掉（doodle 于是画出瘦长无脸人）。
      // 暗到什么程度由 darkness → PALETTE / LINE 决定，这里不许插手。
      : "This dream is FRIGHTENING — be faithful to what is happening and how trapped or pursued the dreamer feels; keep it abstract and dreamlike, never gory, no blood. Do NOT describe how it should be drawn, shaded or coloured — only what is there and what is happening.";
  const system = `You compose ONE vivid visual scene for DreamScope to paint, from a structured reading of a dream that has ALREADY been analyzed — do not re-judge its mood.

Reading:
- setting: ${form.setting}
- entities: ${entityList}
- mood: ${form.mood}; emotional darkness: ${darkness.toFixed(2)} on 0 (warm) … 1 (terrifying)
- original words (for nuance only, do not re-judge): ${String(dreamText || "").slice(0, DREAM_FOR_SCENE)}

Rules:
1. Build the scene around the given setting and entities — use them; do not invent major new objects or drop the named ones.
2. ${darkGuide}
3. First-person view — only what the dreamer sees, never their own body or face. People, animals and creatures appear without facial features. Refer to whatever is actually there in plain words; never describe it as a shadow, a silhouette, a dark shape or a presence — how it is drawn is decided elsewhere. No text or letters in the scene.
3b. NEVER add a person, an animal or a creature that the dream does not mention. If the dream names none, the scene has none — paint the place, the light and the feeling instead. An empty, quiet scene is correct; inventing company to fill it is not.
4. Scene in English, concrete and paintable, 1-3 sentences.

Also choose 2-5 tags using ONLY words from this fixed list: ${TAG_VOCAB}.

Also write "motifs": 3-6 SMALL things belonging to THIS dream, each drawable as one tiny simplified mark that can be scattered across the background. Take them from the setting, the named entities, or what the dream describes — a dream at sea gives "small waves, shells, drops of spray"; a family dinner gives "curls of steam, chopsticks, grains of rice"; a chase down a corridor gives "footprints, door handles, torn paper". Each 1-3 English words, concrete and tiny.
NEVER answer with generic decoration — no "sparkles", "stars", "flowers", "leaves", "hearts" or "bubbles" unless that thing genuinely appears in this dream. If the dream names almost nothing, take the marks from its setting instead of inventing prettiness.
${darkness > 0
  ? `Also write "opener": ONE short line in ${lang} that gently acknowledges how the dream feels and asks ONE question inviting the dreamer to imagine it with more warmth, power or company. Warm and specific, never clinical.`
  : `Set "opener" to an empty string "".`}

Strict JSON only: {"scene":"...","tags":["..."],"motifs":["..."],"opener":"..."}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "system", content: system }, { role: "user", content: "Compose the scene." }],
      response_format: { type: "json_object" },
      temperature: 0.7,
    });
    const out = JSON.parse(r.choices[0].message.content);
    return {
      scene: out.scene || String(dreamText || ""), tags: normTags(out.tags),
      motifs: cleanMotifs(out.motifs, form), opener: (out.opener || "").trim(),
    };
  } catch (e) {
    console.error("buildScene 失败，回退原文:", e.message);
    return { scene: String(dreamText || ""), tags: [], motifs: cleanMotifs(null, form), opener: "" };
  }
}

// 统一出图 prompt：darkness 连续控制氛围，取代美梦/噩梦两套模板
// 分层：全局规则 / 风格(怎么画) / 调色板(darkness×style) / 构图(有草图才说) / 场景(梦的内容)
// ---------- 色相的唯一归属地 ----------
// 三档规则写死在这里，别处不许再冒出关于颜色的话：
//   有草图 + 有彩色 → 布局用草图，色相用用户的笔，明暗仍归 darkness
//   有草图 + 只有黑 → 布局用草图，颜色全归九宫格（现状不变）
//   没有草图       → 布局不说话，颜色全归九宫格（现状不变）
// 用户给了色相时，九宫格那句必须【让出色相、只留明暗】——
// 否则一张图里同时收到两套颜色指令，模型不会报错，只会给一个乱七八糟的中间态。
// 这就是 geometric×0.8 变纯黑的同一类问题。
const DARKNESS_ONLY = {
  warm: "Keep these hues light, luminous and airy.",
  mild: "Keep these hues muted and slightly cooled, with soft shadows.",
  dark: "Render these hues DEEP AND LOW-KEY — darkened versions of the same colours, never pure black and never a large flat black mass.",
};
function colourBlock(level, styleKey, userPalette) {
  if (!userPalette || !userPalette.length) {
    return (PALETTE[styleKey] && PALETTE[styleKey][level]) || "";   // 现状：颜色全归九宫格
  }
  const lead = userPalette[0];
  const rest = userPalette.slice(1);
  const named = `${lead.name} (${lead.hex})` +
    (rest.length ? `, supported by ${rest.map(p => `${p.name} (${p.hex})`).join(" and ")}` : "");
  // 色相来自用户的笔；明暗仍由 darkness 决定 —— 画了薄荷绿的噩梦是【暗的薄荷绿】，
  // 不是黑的，也不是明亮的。
  return `Palette: build the image around ${named}. These are the hues chosen by the dreamer — use them as the dominant colours. ${DARKNESS_ONLY[level]}`;
}

export function buildScenePrompt(scene, styleText, darkness, layout, styleKey, userPalette, motifs) {
  const level = darknessLevel(darkness);
  const palette = colourBlock(level, styleKey, userPalette);
  // 线的松紧和颜色是两根独立的轴：用户画了彩笔只夺走色相，管不到线乱不乱。
  const line = lineBlock(level, styleKey);
  // 飘散的小记号：画风只说「有小记号在飘」，飘的是什么由这个梦决定。
  // 一个都没挑出来时【绝不回落到硬编码的花】，改口让它从场景里自己挑。
  const marks = !USES_MOTIFS.has(styleKey) ? ""
    : (motifs && motifs.length)
      ? `Drifting marks: ${motifs.join(", ")}. These and ONLY these are the small marks scattered around the subject — repeat them as tiny simplified drawings at many different sizes and angles.\n`
      : "Drifting marks: take them from the scene itself — pick a few of the small things named in the Scene below and repeat them as tiny simplified drawings scattered at many sizes. Add no decoration that is not in the scene.\n";
  // 没草图就什么都不说，让场景自己决定构图——这样草图通道才真正起作用
  const composition = layout
    ? `Composition: arrange the scene like this — ${layout} Follow this spatial arrangement exactly; the style must not override it. Never draw outlines, sketch strokes or a diagram.\n`
    : "";
  const mood = level === "warm" ? ""
    : level === "mild" ? "The mood is a touch uneasy; keep it dreamlike, never gory.\n"
      : "The mood is uneasy and shadowed; keep it dreamlike and abstract, never gory.\n";
  return `Create a new 1:1 square DreamScope image. Do not use or edit any previous image.
${styleText}
${line}
${palette}
${marks}${mood}${composition}This is a 1:1 square that will later be processed by a kaleidoscope shader, so do not apply any mirror, radial symmetry or kaleidoscope effect yourself.
Scene: ${scene}`;
}

// ---------- 读简笔画：只取构图，不解读含义 ----------
// 语言天生说不清空间（谁在哪、多大、谁压着谁），几笔草图能。让视觉模型只把这一维读出来；
// 含义仍由用户说的梦负责 —— 两条通道分工，互不抢戏。读不懂就返回空串，等于草图不存在。
async function describeSketch(sketch) {
  const system = `You are reading a rough hand sketch that a dreamer drew to show the SPATIAL LAYOUT of their dream.

Describe ONLY the arrangement: which simple forms appear, WHERE each sits (upper-left, centre, lower-right, along an edge...), their RELATIVE SIZE (dominant, medium, small), and their SPATIAL RELATIONS (above, below, overlapping, enclosing, connected by a line, pointing toward).

COMPLETELY IGNORE COLOUR. Never name, describe or hint at any colour, hue, shade or brightness you see — not even "dark", "pale" or "colourful". Colour is decided by a separate channel; if you mention it here the image prompt would carry two different colour instructions at once. Describe only shape, position, size and relation.

Never interpret meaning, never name emotions, never guess what the dream is about, and never mention that this is a sketch or drawing. If the canvas is nearly empty or an unreadable scribble, return an empty string.

1-2 sentences, English, purely about arrangement. Strict JSON only: {"layout": "the arrangement"}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: [
          { type: "text", text: "Read the spatial layout of this sketch." },
          { type: "image_url", image_url: { url: sketch } },
        ]},
      ],
      response_format: { type: "json_object" },
      temperature: 0.3, // 要如实转述，不要发挥
    });
    const out = JSON.parse(r.choices[0].message.content);
    return String(out.layout || "").trim();
  } catch (e) {
    console.error("读简笔画失败，忽略草图:", e.message);
    return "";
  }
}

// ---------- Reflection 自评：出图后回头看一眼，明显失败才打回 ----------
// 判定从宽是设计而非偷懒：审美归人（门控），机器只兜底事故（核心意象完全缺失/出现人脸文字）。
// 误杀一次 = 多等20秒 + 多花一张图的钱，所以宁可放过不可错杀。REFLECT=off 可整体关闭（A/B 用）。
async function critiqueImage(image, scene, isNightmare, entities) {
  // 有实体清单时，让它对着指名道姓的东西检查（而非笼统的"核心意象"）。判定标准照旧宽松：
  // 只在两类明显事故上打回。误杀一次 = 多等20秒 + 多花一张图，所以宁可放过不可错杀。
  const named = (entities && entities.length)
    ? entities.map(e => `${e.name} (${e.kind}${e.look ? ", " + e.look : ""})`).join("; ")
    : "";
  const namedBlock = named
    ? `\nThe dream named these: ${named}\nFAIL rule 1 only if NONE of the named things appear in any form (abstract or stylized representation counts as appearing).`
    : "";
  const missingSpec = named
    ? `, "missing": ["names of any listed things you cannot find, empty array if all appear"]`
    : `, "missing": []`;
  const system = `You are a lenient quality check for DreamScope. Compare the image with the intended scene. FAIL only on clear accidents:
1. The scene's core imagery is COMPLETELY missing (not merely stylized or abstract — abstract interpretation is expected and fine${isNightmare ? "; dark, oppressive, uneasy moods are intended here, never fail for darkness" : ""}).${namedBlock}
2. A human face with visible facial features, or legible text/letters, appears.
Everything else passes. When failing, give "fix": one short Chinese img2img instruction to correct ONLY the problem.
Also always report "missing" — it is recorded for analysis only and must NOT change your pass/fail decision.
Intended scene: ${scene}
Strict JSON: {"pass": true/false, "problem": "short Chinese, empty if pass", "fix": "short Chinese, empty if pass"${missingSpec}}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: [
          { type: "text", text: "Check this image against the intended scene." },
          { type: "image_url", image_url: { url: image } },
        ]},
      ],
      response_format: { type: "json_object" },
      temperature: 0.1,
    });
    const out = JSON.parse(r.choices[0].message.content);
    // missing 只作记录，不参与 pass/fail —— 先攒数据看它准不准
    const missing = Array.isArray(out.missing) ? out.missing.filter(x => typeof x === "string").slice(0, 4) : [];
    return { pass: !!out.pass, problem: out.problem || "", fix: out.fix || "", missing };
  } catch (e) {
    console.error("自评失败，视为通过:", e.message);
    return { pass: true, problem: "", fix: "", missing: [] };
  }
}

// ---------- 循环缺的另一半：act → 观察 ----------
// /generate 有 critiqueImage 兜着，resolve 这条路却是「送指令→出图→停」，没有人看改动有没有发生。
// 这里对着改动前后两张图问一件事：editInstruction 说的那件事，在新图里发生了吗。
// 与 critiqueImage 的区别：那个问「像不像梦」，这个问「要求的变化做到了吗」。
// 【只记录，不改行为】——和 critique 的 missing[] 一样，先攒数据看它准不准，再决定要不要触发重做。
async function verifyEdit(before, after, instruction) {
  const system = `You check whether ONE requested edit actually happened between two images.
The first image is BEFORE, the second is AFTER. The requested change (Chinese): ${instruction}
Judge ONLY whether that requested change is visibly present in the AFTER image compared to the BEFORE image.
Other differences (style drift, unrelated details moving) do not matter and must not decide your answer.
If the change happened partially but clearly, answer true.
Strict JSON: {"changed": true/false, "note": "one short Chinese sentence saying what visibly changed or failed to change"}`;
  const r = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      { role: "system", content: system },
      { role: "user", content: [
        { type: "text", text: "BEFORE:" }, { type: "image_url", image_url: { url: before } },
        { type: "text", text: "AFTER:" }, { type: "image_url", image_url: { url: after } },
      ]},
    ],
    response_format: { type: "json_object" }, temperature: 0.1,
  });
  const out = JSON.parse(r.choices[0].message.content);
  return { changed: !!out.changed, note: String(out.note || "").slice(0, 120) };
}

// 不阻塞调用方：这一步纯记录，让用户白等一次视觉调用没有道理。结果落 edit-verify.jsonl
function verifyEditInBackground(before, after, instruction, meta) {
  verifyEdit(before, after, instruction).then(v => {
    console.log(`改动核查: ${v.changed ? "做到了" : "没做到"} | ${v.note} | 指令:${String(instruction).slice(0, 30)}`);
    try {
      appendFileSync("edit-verify.jsonl", JSON.stringify({
        at: new Date().toISOString(), ...meta,
        instruction: String(instruction).slice(0, 160), changed: v.changed, note: v.note,
      }) + "\n");
    } catch (e) { console.error("edit-verify 写入失败:", e.message); }
  }).catch(e => console.error("改动核查失败（不影响出图）:", e.message));
}

// 自评打回时的一次性重画：img2img 只修问题，不动其余
async function redoOnce(imageDataURL, fix, seed) {
  const body = {
    model: MODEL,
    prompt: "在保持这张图的画风、配色与整体构图不变的前提下，只修正以下问题：" + fix + "。保持抽象梦境风格，画面里不要任何文字、不要人脸。",
    image: imageDataURL, size: process.env.IMAGE_SIZE || "1024x1024", response_format: "b64_json", n: 1,
    watermark: false,                    // 见 /generate 处的说明
    ...(seed != null ? { seed } : {}),   // 同一 seed：重画是修正，不是换一张
  };
  const r = await imageFetch(IMAGE_API_BASE + "/images/generations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + IMAGE_KEY },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error?.message || ("HTTP " + r.status));
  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) throw new Error("重画未返回图片");
  return b64;
}

// ---------- 服务 ----------
const app = express();
app.use(express.json({ limit: "25mb" }));
app.use(express.static(".")); // 提供 index.html 等静态文件

// ---------- 步骤2：guest 识别 ----------
// 前端首次访问生成 guest_xxxx 存 localStorage，之后每个请求都带 X-Guest-Id。
// 服务端第一次见到就在 users 建行。同一台设备再来还是同一个人；换设备就是新人——
// 游客模式下这可以接受。以后接账号只需把这行的 is_guest 改成 0 并补联系方式，
// 之前的梦自动跟着走，不用迁数据。
const GUEST_RE = /^guest_[A-Za-z0-9_-]{6,64}$/;
app.use((req, _res, next) => {
  // cookie 也认：<img src="/image/xxx"> 是浏览器自己发的请求，不走前端包的那层 fetch，
  // 带不上 X-Guest-Id。不认 cookie 的话画廊里所有缩略图都会裂。
  const cookieId = /(?:^|;\s*)ds_guest=([^;]+)/.exec(req.headers.cookie || "")?.[1] || "";
  const id = req.get("X-Guest-Id") || req.body?.guestId || decodeURIComponent(cookieId);
  req.guestId = GUEST_RE.test(id) ? id : null;   // 格式不对就当没有，不要拿它去建行
  if (req.guestId) { try { ensureUser(req.guestId); } catch (e) { console.error("建用户失败:", e.message); } }
  next();
});
/** 需要身份的接口用这个挡一下 */
const needGuest = (req, res) => {
  if (req.guestId) return true;
  res.status(400).json({ error: "缺少 X-Guest-Id" });
  return false;
};

app.post("/generate", async (req, res) => {
  try {
    const dream = (req.body?.dream || "").trim();
    const sketch = req.body?.sketch || ""; // 可选：用户画的几笔，只用来定构图
    // 笔迹 JSON：颜色不需要「提取」——用户点了哪支笔，前端当场就精确知道。
    // 需要模型的只有布局那一项（空间关系确实藏在像素里），所以这里不增加任何 LLM 调用。
    const sketchJson = req.body?.sketchJson || null;
    const { palette: userPalette, hasColour } = sketchPalette(sketchJson);
    const digest = req.body?.digest || []; // 可选：前端捎来的画廊摘要，用于「回声」
    if (!dream) return res.status(400).json({ error: "请输入梦境描述" });

    // 用户选定的画风；只认 STYLES 自己的键，其余（含空=随机）一律回退随机。
    // 必须用 hasOwnProperty：STYLES["constructor"] / ["toString"] 这些继承来的键也是真值，会漏进来。
    const want = req.body?.style;
    const style = (typeof want === "string" && Object.prototype.hasOwnProperty.call(STYLES, want))
      ? { key: want, text: STYLES[want] }
      : drawStyle();
    const seg = {}, tAll = Date.now();          // 仪表：只记时间，不改顺序
    const sid = req.body?.sid || null;
    seg.b_sketch = bytesOf(sketch);
    // 步骤1 判定/提取（与草图解读并发）；下游只读 cls.isNightmare。模式见 step1Classify。
    const [cls, layout] = await Promise.all([
      timed(seg, "t_extract", () => step1Classify(dream, digest.length)),
      timed(seg, "t_sketch", () => sketch ? describeSketch(sketch) : Promise.resolve("")),
    ]);
    let interpreted, prompt, opener = null;
    if (cls.form) {
      // 新路径（DREAM_EXTRACT=on）：合并版 buildScene 吃 DreamForm，darkness 连续控暗
      const built = await timed(seg, "t_scene", () => buildScene(cls.form, cls.route, dream));
      interpreted = { scene: built.scene, tags: built.tags, isNightmare: cls.isNightmare };
      opener = built.opener || null;
      const styleText = cls.route.useNightmareStyle ? nightmareStyle(style.text, style.key) : style.text;
      prompt = buildScenePrompt(built.scene, styleText, cls.route.darkness, layout, style.key, userPalette, built.motifs);
    } else if (cls.isNightmare) {
      // 老路径（flag off / shadow）：保留原 interpretNightmare
      interpreted = await timed(seg, "t_scene", () => interpretNightmare(dream));
      opener = interpreted.opener;
      prompt = buildNightmarePrompt(interpreted.scene, nightmareStyle(style.text, style.key), layout);
    } else {
      interpreted = await timed(seg, "t_scene", () => interpretDream(dream));
      prompt = buildPrompt(interpreted.scene, style.text, layout);
    }
    // 门：是否提供对话入口，由 routeDream 决定（老路径无 route 时退回 isNightmare）。
    // 前端只读这一个字段——不再靠 opener 是否为空串隐式判断。因此门为真时 opener 必须有内容。
    const offerChatGuide = cls.route ? cls.route.offerChatGuide : cls.isNightmare;
    if (offerChatGuide && !opener) {
      opener = (cls.form && cls.form.language === "en")
        ? "That dream sounds heavy. Want to talk about it — would it feel different with a little more warmth or company?"
        : "这个梦听起来不轻松。想聊聊吗——如果多一点力量或陪伴，它会不会不一样？";
    }

    // ---------- 快速模式：跑到 buildScenePrompt 为止就收手 ----------
    // 判定字段（valence/intensity/setting/entities/darkness/nmStyle/chat）此刻全部已在手上，
    // 出图/自检/入库对它们没有任何影响 —— 所以 UI 改造期只想确认「判定有没有走位」时，
    // 后面那截纯属烧钱。这里提前返回，【绝不写库】（也不产生任何图片文件）。
    // 唯一的入口是显式的 noImage:true，正常前端一个字都没改。
    if (req.body?.noImage === true) {
      seg.t_server_total = Date.now() - tAll;
      console.log(
        `⏱ generate(noImage) ${seg.t_server_total}ms = 提取${seg.t_extract} 场景${seg.t_scene}` +
        ` | 风格:${style.key} 噩梦?:${cls.isNightmare}` + (cls.route ? ` darkness:${cls.route.darkness}` : "") +
        ` | 原梦:${dream.slice(0, 24)}`
      );
      return res.json({
        noImage: true,
        style: style.key, seg,
        isNightmare: cls.isNightmare, offerChatGuide, opener,
        scene: interpreted.scene, tags: interpreted.tags, layout,
        valence: cls.form ? cls.form.valence : null,
        intensity: cls.form ? cls.form.intensity : null,
        darkness: cls.route ? cls.route.darkness : null,
        useNightmareStyle: cls.route ? cls.route.useNightmareStyle : null,
        language: cls.form ? cls.form.language : null,
        entities: cls.form ? cls.form.entities : null,
        setting: cls.form ? cls.form.setting : null,
        // 出图 prompt 原样回传：想核对三层（画风/调色板/场景）有没有互相顶掉，看它就够了
        prompt,
        // 下面这些在快速模式里必然为空，显式写出来，免得调用方以为是丢了
        image: null, dreamId: null, seed: null, echo: "", reflection: null, series: null,
      });
    }

    // 回声：与出图并发，找画廊里的意象呼应（找不到就是空串）
    const echo = await timed(seg, "t_echo", () => recallEcho(dream, cls.form || { setting: "", entities: [] }, digest));
    console.log(
      `风格:${style.key} 噩梦?:${cls.isNightmare}` + (cls.route ? ` darkness:${cls.route.darkness}` : "") +
      ` 原梦:${dream.slice(0, 30)} → 场景:${interpreted.scene.slice(0, 60)}` +
      (layout ? ` | 草图构图:${layout.slice(0, 60)}` : "") + (echo ? ` | 回声:${echo.slice(0, 40)}` : "") +
      (hasColour ? ` | 用户色相:${userPalette.map(p => p.name + " " + p.share).join("、")}` : "")
    );
    // 笔迹先只记进日志（不含梦境原文）；等存储层落地了再写进 dreams.sketch_json
    if (sketchJson) {
      const nStrokes = (sketchJson.strokes || []).length;
      const nPts = (sketchJson.strokes || []).reduce((n, s) => n + ((s.p || []).length), 0);
      console.log(`  笔迹: ${nStrokes} 笔 / ${nPts} 点 / ${sketchJson.w}x${sketchJson.h}` +
        (hasColour ? ` | 调色板 ${JSON.stringify(userPalette)}` : " | 只有黑，颜色仍归九宫格"));
    }

    // seed：记录下来随图返回并入库——没有 seed 就无法复现，也做不了后续的实体一致性
    const seed = Number.isInteger(req.body?.seed) ? req.body.seed : Math.floor(Math.random() * 2147483647);
    // watermark:false 必须显式给 —— 【实测】不给的时候 Seedream 会在右下角烧上「AI生成」，
    // 而这张图接着就进万花筒 shader，水印会被镜像成一圈字。这是三个出图点都要设的。
    const params = { model: MODEL, prompt, size: process.env.IMAGE_SIZE || "1024x1024", n: 1, seed, watermark: false };
    if (!MODEL.startsWith("gpt-image")) params.response_format = "b64_json"; // StepFun 等需显式要 b64
    const result = await timed(seg, "t_image", () => imageClient.images.generate(params));
    let b64 = result.data[0].b64_json;

    // Reflection：回头看一眼。打回则重画一次（硬上限1，防循环）；重画失败就用原图，绝不空手而归
    let reflection = null;
    if ((process.env.REFLECT || "on") !== "off") {
      seg.b_critique = Math.round(b64.length * 0.75);   // 送去自检的图有多大——这条链路最重的一次上传
      reflection = await timed(seg, "t_critique", () => critiqueImage(dataURL(b64), interpreted.scene, cls.isNightmare, cls.form ? cls.form.entities : null));
      if (!reflection.pass && reflection.fix) {
        console.log(`自检打回: ${reflection.problem} → 重画一次` + (reflection.missing.length ? ` | 缺失:${reflection.missing.join("、")}` : ""));
        try { b64 = await timed(seg, "t_redo", () => redoOnce(dataURL(b64), reflection.fix, seed)); reflection.redone = true; }
        catch (e) { console.error("重画失败，保留原图:", e.message); reflection.redone = false; }
      } else {
        console.log("自检: 通过" + (reflection.missing.length ? ` | 缺失(仅记录):${reflection.missing.join("、")}` : ""));
      }
    }

    // ---------- 出图这一刻就把 1920 原图落盘 ----------
    // 【优先级最高的一条】以前只有用户点收藏时才存一张 512 缩略图，原图从来没被保存过——
    // 每生成一张就丢一张。从这里开始止损：行和原图在生成时就写，saved_at 留空；
    // 用户点收藏再标 saved_at。没收藏的废稿由 purgeUnsaved 定期清。
    let dreamId = null;
    const seriesId = "s_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);  // 新梦 = 新系列
    if (req.guestId) {
      try {
        const row = insertDream({
          userId: req.guestId, rawText: dream, form: cls.form || null, scene: interpreted.scene,
          image: b64, seed, style: style.key, tags: interpreted.tags,
          sketchJson, layout, hasColour, series: seriesId,
        });
        dreamId = row.id;
      } catch (e) { console.error("入库失败（不影响出图）:", e.message); }
    }

    seg.t_server_total = Date.now() - tAll;
    seg.b_img = Math.round(b64.length * 0.75);
    logLatency("generate", sid, seg, { style: style.key, nightmare: cls.isNightmare, sketch: !!sketch, redone: !!reflection?.redone });
    console.log(`⏱ generate ${seg.t_server_total}ms = 提取${seg.t_extract} 场景${seg.t_scene} 回声${seg.t_echo} 出图${seg.t_image} 自检${seg.t_critique || 0}${seg.t_redo ? " 重画" + seg.t_redo : ""} | 图${Math.round(seg.b_img / 1024)}KB [${CHANNEL}]`);

    // 返回 base64 data URL：同源，后续可直接喂给 canvas / WebGL 不会触发跨域污染
    res.json({
      style: style.key,
      seg,    // 服务端自己那段的分解，随图回前端；前端连同它自己那段一起存
      isNightmare: cls.isNightmare,
      offerChatGuide, // 唯一的门：前端据此决定要不要显示「想聊聊吗」入口
      opener, // 门为真时：对话的第一句（门为假时为 null）
      scene: interpreted.scene,
      tags: interpreted.tags,
      layout, // 回传：让用户看见机器把草图读成了什么（读错了才好改）
      seed,   // 复现用：随图入库、也进 metrics
      // 产生这张图的参数：前端存进 journey，让 metrics 能追因（不含梦境原文）
      valence: cls.form ? cls.form.valence : null,
      intensity: cls.form ? cls.form.intensity : null,
      darkness: cls.route ? cls.route.darkness : null,
      useNightmareStyle: cls.route ? cls.route.useNightmareStyle : null,
      language: cls.form ? cls.form.language : null,   // 对话回复该用哪种语言
      entities: cls.form ? cls.form.entities : null,   // 供向导直呼其名
      setting: cls.form ? cls.form.setting : null,     // 回声的稳定锚点，随图入库
      reflection, // 自检结果也亮给用户：机器的反思本身是内容
      echo, // 与画廊旧梦的意象呼应（可能为空）
      image: dataURL(b64),
      dreamId,   // 前端收藏时用它标 saved_at；没有身份时为 null
      series: seriesId,
    });
  } catch (err) {
    console.error("生成失败:", err.message);
    console.error("  cause:", err.cause?.message, "| code:", err.cause?.code);
    console.error("  errors:", err.cause?.errors?.map((e) => e.message || e.code));
    res.status(500).json({ error: err.message });
  }
});

// ---------- 给已有的图补标签（梦境文字优先，没有则看图）----------
app.post("/tag", async (req, res) => {
  try {
    const { dream, image } = req.body || {};
    if (!dream && !image) return res.status(400).json({ error: "缺少梦境或图片" });
    const sys = `Tag this dream. Choose 2-5 tags that best fit, using ONLY words from this fixed list: ${TAG_VOCAB}. Respond with strict JSON only: {"tags":["tag","tag"]}.`;
    const messages = [{ role: "system", content: sys }];
    if (dream && dream.trim()) {
      messages.push({ role: "user", content: `Dream: ${dream}` });
    } else {
      messages.push({ role: "user", content: [
        { type: "text", text: "Tag this dream image." },
        { type: "image_url", image_url: { url: image } },
      ]});
    }
    const r = await client.chat.completions.create({ model: "gpt-4o-mini", messages, response_format: { type: "json_object" }, temperature: 0.5 });
    const out = JSON.parse(r.choices[0].message.content);
    res.json({ tags: normTags(out.tags) });
  } catch (err) {
    console.error("打标签失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- 步骤3：画廊搬到服务端 ----------
// 前端不再自己存图。列表走 /gallery（只回元数据，不回图片字节），
// 图片走 /image/:id（按真实 MIME 发）。
const galleryRow = (r) => ({
  // 画廊显示带标点的那版（语音输入的梦收藏时补过标点）；没有就退回原话。
  // raw_text 永远原样保留，rawDream 一并回传，需要原话的地方仍拿得到。
  id: r.id, t: r.saved_at || r.created_at,
  dream: r.display_text || r.raw_text || "", rawDream: r.raw_text || "",
  scene: r.scene || "", style: r.style || null, seed: r.seed,
  tags: r.tags ? JSON.parse(r.tags) : [], layout: r.layout || null,
  hasColour: r.has_colour === 1,
  series: r.series || null,
  morphFrom: r.morph_from_id ? `/image/${r.morph_from_id}` : null,
  // palette 不存，读的时候从 sketch_json 现算
  palette: r.sketch_json ? sketchPalette(JSON.parse(r.sketch_json)).palette : [],
  // 草图：把笔迹本身回传，前端画成缩略图。【不另存一张图片】——
  // 笔迹是矢量的（画布尺寸 + 每笔的颜色/粗细/点列），任何尺寸都能重画出来。
  sketch: r.sketch_json ? thinSketch(JSON.parse(r.sketch_json)) : null,
  img: `/image/${r.id}`,
});
// 抽稀：实测一笔能有 229 个点，而画廊缩略图只有 ~96px。
// 每 3 个点取 1 个肉眼看不出差别，payload 少三分之二。首尾必须保留，否则笔画会缩短。
export function thinSketch(j, step = 3) {
  if (!j || !Array.isArray(j.strokes)) return null;
  const strokes = j.strokes.map(s => {
    const p = Array.isArray(s.p) ? s.p : [];
    const kept = p.filter((_, i) => i % step === 0);
    if (p.length && kept[kept.length - 1] !== p[p.length - 1]) kept.push(p[p.length - 1]);
    return { c: s.c, w: s.w, p: kept };
  }).filter(s => s.p.length);
  return strokes.length ? { w: j.w, h: j.h, bg: j.bg, strokes } : null;
}

// 【只是不显示，不删】早期从 localStorage 迁移进来的老图没有梦境原文
// （23 条，style/series 全空，创建时间戳精确到同一秒 = 同一批迁移）。
// 卡片上只剩一个"—"，反思页里也贡献不了任何东西。用户说「先不显示」，
// 所以只在【读取时】过滤：行和图片文件都原样留着，改一行就能放回来。
// 修订图和解法图【都保留原文】（已核对），不会被这条误伤。
const hasDreamText = (r) => !!(r.raw_text && r.raw_text.trim());

app.get("/gallery", (req, res) => {
  if (!needGuest(req, res)) return;
  try { res.json({ items: listSaved(req.guestId).filter(hasDreamText).map(galleryRow) }); }
  catch (err) { console.error("读画廊失败:", err.message); res.status(500).json({ error: err.message }); }
});

app.get("/image/:id", (req, res) => {
  if (!needGuest(req, res)) return;
  try {
    // 跨用户一律当作不存在：不泄露「这个 id 存在」这件事
    if (!ownsDream(req.params.id, req.guestId)) return res.status(404).end();
    const row = getDream(req.params.id);
    const img = row?.image_path ? readImage(row.image_path) : null;
    if (!img) return res.status(404).end();
    res.set("Content-Type", img.mime);
    res.set("Cache-Control", "private, max-age=31536000, immutable");   // 内容不会变，可以长缓存
    res.end(img.buf);
  } catch (err) { console.error("取图失败:", err.message); res.status(404).end(); }
});

app.post("/gallery/:id/chat", (req, res) => {
  // 单独一条：把对话记录补到某个梦上（噩梦图被直接收藏、没聊天时记 0）
  if (!needGuest(req, res)) return;
  if (!ownsDream(req.params.id, req.guestId)) return res.status(404).end();
  const { chat = null, chatRounds = null } = req.body || {};
  try {
    openDB().prepare("UPDATE dreams SET chat_json = COALESCE(?, chat_json), chat_rounds = COALESCE(?, chat_rounds) WHERE id = ?")
      .run(chat ? JSON.stringify(chat) : null, Number.isFinite(chatRounds) ? chatRounds : null, req.params.id);
    res.json({ ok: true });
  } catch (e) { console.error("写对话记录失败:", e.message); res.status(500).json({ error: e.message }); }
});
// ---------- 语音输入的梦：收藏时补标点 ----------
// 语音识别不给标点，一整段没有停顿的字在画廊里几乎读不下去。
// 【三条硬规矩】写进 prompt 也写在这里，因为它们是这个功能能不能被信任的全部：
//   一、一个字都不许改、不许加、不许删、不许调顺序——只能插入标点和换行；
//   二、结果与原文「去掉标点后」必须逐字相同，不同就整个丢弃、退回原文；
//   三、失败一律静默退回原文，绝不让收藏因为排版失败而失败。
// 只加工副本 display_text，raw_text 永远是用户自己说出来的那句。
const PUNCT_RE = /[，。！？；：、,.!?;:…—\n]/;
const stripPunct = (s) => String(s).replace(/[\s，。！？；：、,.!?;:"'“”‘’()（）—…·\-]/g, "");
export function needsPunctuation(text) {
  const t = String(text || "").trim();
  if (t.length < 12) return false;                    // 太短，加不加都一样
  const marks = (t.match(new RegExp(PUNCT_RE, "g")) || []).length;
  return marks / t.length < 0.02;                     // 基本没有停顿符号 = 多半是语音输入
}
// 补标点能处理多长。语音输入一说就是上千字（实测一段森林梦 1009 字），
// 【截断和校验必须对着同一段文字】—— 见下面 sent。
const PUNCT_MAX = 4000;
async function punctuate(text) {
  if (!needsPunctuation(text)) return null;
  // 【原来这里是 bug】发出去的是 slice(0,800)，校验却拿【全文】比。
  // 于是任何超过 800 字的梦，"去掉标点必须逐字相同"这一条【永远不可能成立】，
  // 结果是长梦被静默丢弃、一个标点都不加，日志里还写着"字被改动了"——
  // 一个我自己加的守卫，把功能悄悄关掉了。
  const sent = String(text).slice(0, PUNCT_MAX);
  const system = `给下面这段口述的梦境加上标点，让它读起来顺畅。
【绝对禁止】增删或改动任何一个字、任何一个词，也不许调整语序、不许分段改写、不许修正错别字或语病。
你唯一被允许做的事是【插入标点符号】（，。！？、；：）。
把它当作给一段录音转写稿断句：字一个不动，只补停顿。
只返回加好标点的那段话，不要引号，不要解释。`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "system", content: system }, { role: "user", content: sent }],
      temperature: 0,
    });
    const out = String(r.choices[0].message.content || "").trim();
    // 【校验】去掉标点后必须逐字相同，否则说明它改了字——宁可不加标点，也不能篡改用户的原话
    if (!out || stripPunct(out) !== stripPunct(sent)) {
      console.log("补标点被否决（字被改动了），保留原文:", String(text).slice(0, 20));
      return null;
    }
    // 超长时只加工了前 PUNCT_MAX 字，剩下的原样接回去 —— 绝不丢字
    return out + String(text).slice(PUNCT_MAX);
  } catch (e) { console.error("补标点失败，保留原文:", e.message); return null; }
}

app.post("/gallery/:id/save", async (req, res) => {
  if (!needGuest(req, res)) return;
  try {
    // 先补标点再落库：只对没标点的（≈语音输入）动手，失败/被否决都退回 null＝不写
    const cur = getDream(req.params.id);
    const displayText = (cur && cur.user_id === req.guestId && !cur.display_text)
      ? await punctuate(cur.raw_text) : null;
    const row = markSaved(req.params.id, req.guestId, { tags: req.body?.tags, scene: req.body?.scene, displayText });
    if (!row) return res.status(404).json({ error: "没有这个梦" });
    res.json({ ok: true, item: galleryRow(row) });
  } catch (err) { console.error("收藏失败:", err.message); res.status(500).json({ error: err.message }); }
});

app.delete("/gallery/:id", (req, res) => {
  if (!needGuest(req, res)) return;
  try {
    if (!ownsDream(req.params.id, req.guestId)) return res.status(404).json({ error: "没有这个梦" });
    res.json({ ok: true, ...deleteDream(req.params.id) });   // 真删：整行 + 磁盘文件
  } catch (err) { console.error("删除失败:", err.message); res.status(500).json({ error: err.message }); }
});

app.delete("/gallery", (req, res) => {
  if (!needGuest(req, res)) return;
  try { res.json({ ok: true, ...deleteUser(req.guestId) }); }   // 连 users 那行一起删；metrics 不动
  catch (err) { console.error("清空失败:", err.message); res.status(500).json({ error: err.message }); }
});

// ---------- 一次性迁移：把旧的 localStorage 画廊推上来 ----------
// 【失败必须看得见】：逐条回报成败，前端只有在【全部成功】时才敢清 localStorage。
// 现有的梦迁丢了是不可恢复的，所以这里宁可整批不清，也不能悄悄吞掉几条。
app.post("/migrate", (req, res) => {
  if (!needGuest(req, res)) return;
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!items) return res.status(400).json({ error: "items 必须是数组" });
  const results = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    try {
      if (!it.img) throw new Error("这一条没有图片");
      const row = insertDream({
        userId: req.guestId, rawText: it.dream || "", scene: it.scene || "",
        image: it.img, seed: Number.isInteger(it.seed) ? it.seed : null,
        style: it.style || null, tags: it.tags || [],
        sketchJson: null, layout: it.layout || null, hasColour: null,
        series: it.series || null,
        form: it.setting || it.entities ? { setting: it.setting || "", entities: it.entities || [] } : null,
      });
      markSaved(row.id, req.guestId);   // 迁进来的都是用户当初收藏过的
      results.push({ i, ok: true, id: row.id });
    } catch (e) {
      console.error(`迁移第 ${i} 条失败:`, e.message);
      results.push({ i, ok: false, error: e.message, dream: String(it.dream || "").slice(0, 20) });
    }
  }
  // 第二趟：把「解法图 → 噩梦首帧」的关系接回来。
  // 旧结构里噩梦原貌既是独立一条、又内联在解法条的 morphFrom 里，是重复的；
  // 这里按 series 把解法条指向同系列最早的那一条，而不是再存一份图。
  let linked = 0;
  try {
    const bySeries = new Map();
    for (let i = 0; i < items.length; i++) {
      const s = items[i]?.series; if (!s || !results[i]?.ok) continue;
      if (!bySeries.has(s)) bySeries.set(s, []);
      bySeries.get(s).push({ i, id: results[i].id, t: items[i].t || 0 });
    }
    for (let i = 0; i < items.length; i++) {
      if (!items[i]?.morphFrom || !results[i]?.ok) continue;
      const mates = (bySeries.get(items[i].series) || []).filter(m => m.i !== i).sort((a, b) => a.t - b.t);
      if (!mates.length) { results[i].morphLost = true; continue; }   // 找不到就如实标记，不假装接上了
      openDB().prepare("UPDATE dreams SET morph_from_id = ? WHERE id = ?").run(mates[0].id, results[i].id);
      linked++;
    }
  } catch (e) { console.error("接蜕变关系失败:", e.message); }

  const failed = results.filter(r => !r.ok);
  const morphLost = results.filter(r => r.morphLost).length;
  if (morphLost) console.log(`  有 ${morphLost} 条的「噩梦→解法」蜕变找不到对应首帧，已如实标记`);
  console.log(`迁移 ${req.guestId}：成功 ${results.length - failed.length}/${items.length}` +
    (failed.length ? ` ｜ 失败 ${failed.length} 条：${failed.map(f => f.i).join(",")}` : ""));
  res.json({ total: items.length, ok: results.length - failed.length, failed: failed.length,
             linked, morphLost, results });
});

// ---------- 埋点：每个梦一条 journey，追加写本地 metrics.jsonl ----------
// 白名单收字段：只留数字与枚举，梦境文字永远不进指标文件（观众隐私）。查看：node stats.mjs
// 画笔表的唯一来源：前端取这个渲染色块，不在前端复制一份 hex（复制就会漂移，
// 漂移之后服务端认不出那个 hex，颜色意见会被静默丢掉）
app.get("/pens", (_req, res) => res.json({ pens: PENS, default: PEN_DEFAULT, eraser: PEN_ERASER }));

app.post("/metrics", (req, res) => {
  try {
    const b = req.body || {};
    const row = {
      at: new Date().toISOString(),
      style: String(b.style || ""), nightmare: !!b.nightmare, sketch: !!b.sketch,
      rounds: Number(b.rounds) || 0, revises: Number(b.revises) || 0,
      via: b.via ? String(b.via).slice(0, 12) : null,
      anim: !!b.anim, morph: !!b.morph,
      reflect: b.reflect ? String(b.reflect).slice(0, 12) : null,
      continued: !!b.continued,
      // 追因用的生成参数（依旧不含梦境原文）
      seed: Number.isFinite(b.seed) ? b.seed : null,
      valence: Number.isFinite(b.valence) ? b.valence : null,
      intensity: Number.isFinite(b.intensity) ? b.intensity : null,
      darkness: Number.isFinite(b.darkness) ? b.darkness : null,
      useNightmareStyle: typeof b.useNightmareStyle === "boolean" ? b.useNightmareStyle : null,
      outcome: String(b.outcome || "").slice(0, 12),
      seconds: Number(b.seconds) || 0,
      // 前端那段的时间片段：只收数字，key 只允许 t_/b_ 开头 —— 依旧不可能夹带梦境原文
      sid: b.sid ? String(b.sid).slice(0, 32) : null,
    };
    const lat = {};
    if (b.lat && typeof b.lat === "object") {
      for (const [k, v] of Object.entries(b.lat)) {
        if (/^[tb]_[a-z_0-9]{1,24}$/.test(k) && Number.isFinite(v)) lat[k] = Math.round(v);
      }
    }
    if (Object.keys(lat).length) {
      row.lat = lat;
      logLatency(String(b.lat_kind || "client").slice(0, 16), row.sid, lat,
        { side_note: "browser", style: row.style, nightmare: row.nightmare, sketch: row.sketch });
    }
    appendFileSync("metrics.jsonl", JSON.stringify(row) + "\n");
    // 这一刻就是「session 结束」——前端 closeJourney 时打过来的。顺手刷新这个人的画像。
    // 画像全部从 dreams 算，metrics 一个字段都没用到（它没有 user_id，也不该有）。
    if (req.guestId) {
      try { updateProfile(req.guestId); }
      catch (e) { console.error("画像更新失败（不影响任何事）:", e.message); }
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("埋点写入失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- 噩梦对话：温和的意象重构，引导 user 自己给出正面结局 ----------
// 边界：不诊断、不深挖创伤、不说教；结局必须来自 user 自己的意象；user 持续痛苦就温柔收尾不硬掰。
app.post("/nightmare-chat", async (req, res) => {
  try {
    const { dream, history = [], finalRound = false, echo = "", language = "zh", entities = [],
            image = "", imageNote = "" } = req.body || {};
    if (!dream) return res.status(400).json({ error: "缺少梦境" });
    const echoLine = echo ? `\n\n你还留意到梦境日记里的一个呼应：「${echo}」。如果自然，可以在某一轮里轻轻提起它（如「上次梦里那盏灯，这次也可以带上吗？」），但绝不强行、不分析、不说教。` : "";
    // 回复语言跟着说话人走（英文梦拿到英文开场白，就不该被中文回复）
    const replyLang = language === "en"
      ? `\n\n【语言】用户用英文讲这个梦，你的 reply 必须全部用英文（自然、温暖的口语英文）。editInstruction 仍然写中文（它是给出图接口的，不是给人看的）。`
      : "";
    const entityNames = Array.isArray(entities) ? entities.map(e => (e && e.name) || "").filter(Boolean) : [];
    const entityLine = entityNames.length
      ? `\n\n【梦里的东西】${entityNames.join("、")}。直接叫它们的名字（如「那个${entityNames[0]}」），不要笼统地说「那个可怕的东西」。`
      : "";
    // 看图：用户面前摆的是一张画，向导却只拿到梦境文字——critique 的 missing[] 已经证明
    // 图里有时根本没有梦里说的东西。为省成本只在图变了的那一轮附图（见前端 nmSeenImg）；
    // 那一轮顺便让它写下 imageNote，之后的纯对话轮把这段文字带回来，视觉记忆就跨轮存活了。
    const seeBlock = image
      ? `\n\n【你看到的画】用户此刻正对着下面这张画。以画面里【实际存在】的东西为准来对话：梦里提到过、但画上找不到的，不要假装它在；画上有而梦里没提的，可以自然地当作这个梦的一部分。resolved 时的 editInstruction 要指向画面里真实的位置、颜色和形状（如「把左上角那团深色调淡，让它散成细碎的光点」），而不是笼统的概念。\n另外在 JSON 里写一条 "imageNote"：用一两句中文记下这张画里实际有什么（位置、主要颜色、最显眼的形状），供你后面几轮回忆——它不会给用户看。`
      : (imageNote
        ? `\n\n【你先前看过这张画，当时记下的是】${String(imageNote).slice(0, 300)}\n仍以画面里实际有的东西为准；这一轮没有再附图。`
        : "");
    const system = `你是 DreamScope 梦境装置里的温柔向导。用户刚讲了一个噩梦：「${dream}」，它已被如实画了下来。你的任务：通过简短对话，和用户一起重构这个噩梦的意义，引导它走向一个由用户自己想出的、温暖或有力量的结局。${echoLine}${entityLine}${seeBlock}${replyLang}

规则：
- 每次只说一两句话，口吻温暖、具体、带一点点玩心；通常以一个引导性的问题结尾（如「如果朋友和你在一起，是不是就能一起面对了？」）
- 永远顺着用户自己给出的意象走；不否定、不说教、不诊断、不深挖创伤细节、不询问现实生活
- 当用户表达出对噩梦的正面理解、掌控或和解（哪怕很朴素，如「我们一定打得过」），立刻热情确认并鼓励（如「一定啊！团队的力量是无敌的！」），并标记 resolved
- resolved 时，把用户自己的重构提炼成 editInstruction：一条中文的画面修改指令。
  【必须写成"原来的 A 变成 B"的形式】，明确点出画面里那个可怕的东西【变成了什么】，
  而不是说"把它去掉"或"让它消失"——出图模型不会删东西，只会把一样东西画成另一样。
  好的写法：「原来燃烧的火焰变成一片湿亮的蓝色积水，浓烟变成淡青色的水汽，门口透进金色的光」
  坏的写法：「火被扑灭了，画面变温暖」（没说火的位置变成了什么）
  必须使用用户自己给出的意象，不要发明用户没说过的东西
- 若用户持续表达真实的痛苦、抗拒或不想继续，不要硬掰：温柔收尾，resolved 设 true，editInstruction 用最轻的改动（如「一层柔和的晨光慢慢漫进画面边缘」）${finalRound ? `
- 这是最后一轮：如果用户仍未到达正面理解，主动提出一个提议式的温柔结局并用问句征询（如「要不要试试让月光把它变小？」）；如果用户对你上一轮的提议表示了同意，立即标记 resolved 并按该提议写 editInstruction` : ""}

另外每轮都要返回这三个字段（它们不给用户看，用来核对你的判断）：
- "userValence"：-1 到 1，【用户这一轮自己的话】流露的情绪走向（不是这个梦的情绪）。
- "ownResolution"：true/false，用户是不是【自己】说出了一个正面的重构（而不是你提议、他还没答应）。
- "evidence"：如果 ownResolution 为 true，原样摘抄用户说过的那一句（或其中一段），必须是他的原话，不许改写、不许自己编。没有就填空字符串。

严格返回 JSON：{"reply":"你要说的话","resolved":true或false,"userValence":数字,"ownResolution":true或false,"evidence":"用户原话片段","editInstruction":"仅 resolved 时给出，否则为空字符串"${image ? `,"imageNote":"一两句中文，记下画面里实际有什么"` : ""}}`;
    const messages = [ { role: "system", content: system },
      ...history.filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string").slice(-20) ];
    // 图挂在最后一条用户发言上（视觉模型要求图和话在同一条消息里）；没有用户发言就单独加一条
    if (image) {
      const lastUser = [...messages].reverse().find(m => m.role === "user");
      const block = { type: "image_url", image_url: { url: image } };
      if (lastUser) lastUser.content = [{ type: "text", text: lastUser.content }, block];
      else messages.push({ role: "user", content: [{ type: "text", text: "这是我此刻看到的画。" }, block] });
    }
    const t0 = Date.now();
    // 【实测】这家文字供应商会间歇性掉连接（Connection error）。发生在噩梦对话里
    // 尤其伤：用户正在讲一件难讲的事，却收到一句「走神了」。所以这里自己重试两次。
    let r = null, lastErr = null;
    for (let attempt = 0; attempt < 3 && !r; attempt++) {
      try {
        r = await client.chat.completions.create({
          model: "gpt-4o-mini", messages, response_format: { type: "json_object" }, temperature: 0.7,
        });
      } catch (e) {
        lastErr = e;
        console.error(`噩梦对话第${attempt + 1}次失败(${e.message})${attempt < 2 ? "，重试" : ""}`);
        if (attempt < 2) await new Promise(x => setTimeout(x, 800 * (attempt + 1)));
      }
    }
    if (!r) throw lastErr;
    const out = JSON.parse(r.choices[0].message.content);
    // ---- 影子模式：routeResolve 在旁边算一遍，只记录，不驱动任何行为 ----
    // 线上仍然用模型返回的 resolved。攒够真实对话再看两者在哪分歧，才决定切不切。
    // 和当年 extractDream 跑影子、classifyDream 驱动管线是同一个做法。
    const lastUserText = [...(history || [])].reverse().find(m => m && m.role === "user")?.content || "";
    const turnsUsed = history.filter(m => m.role === "user").length;
    const shadow = routeResolve(out, turnsUsed, lastUserText);
    if (RESOLVE_ROUTE !== "off") {
      try {
        appendFileSync("resolve-shadow.jsonl", JSON.stringify({
          at: new Date().toISOString(), sid: req.body?.sid || null,
          turnsUsed, sawImage: !!image,
          model_resolved: !!out.resolved,          // 现在驱动产品的那个
          route_resolved: shadow.resolved,          // 候选
          agree: !!out.resolved === shadow.resolved,
          reason: shadow.reason, quotedForReal: shadow.quotedForReal,
          userValence: shadow.userValence,
          evidenceLen: (shadow.evidence || "").length,   // 只记长度，不记原话（那是梦的内容）
          hasEdit: !!out.editInstruction,
        }) + "\n");
      } catch (e) { console.error("resolve 影子写入失败:", e.message); }
      console.log(`  [影子] 模型:${!!out.resolved} 路由:${shadow.resolved} (${shadow.reason}) v=${shadow.userValence}` +
        (!!out.resolved === shadow.resolved ? "" : "  ⚠️ 分歧"));
    }
    logLatency("chat", req.body?.sid || null, { t_llm: Date.now() - t0, b_img: bytesOf(image) },
      { saw_image: !!image, had_note: !!imageNote, round: history.filter(m => m.role === "user").length, resolved: !!out.resolved });
    console.log(`噩梦对话 轮次:${history.filter(m=>m.role==='user').length} 看图:${image ? "是" : (imageNote ? "凭笔记" : "否")} ${Date.now() - t0}ms resolved:${!!out.resolved}` + (out.editInstruction ? ` | 解法:${String(out.editInstruction).slice(0,40)}` : ""));
    res.json({ reply: out.reply || "嗯，我在听。", resolved: !!out.resolved, editInstruction: out.editInstruction || "",
      imageNote: typeof out.imageNote === "string" ? out.imageNote.slice(0, 300) : "" });
  } catch (err) {
    console.error("噩梦对话失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- 一段观察，写给孩子听 ----------
// 【纯新增】writeReflection 一个字没动 —— 那一版是写给大人的（"语气平静，不热情
// 也不冷淡"、第二人称、不许出现数字），reflect.html 继续用它。
//
// 这一版的不同只在【说给谁听】：句子短、词简单、可以有一点温度。
// 但那三条底线一条都没松：只观察不解释、不诊断不建议、不说"你进步了"。
// 对一个五岁的孩子尤其不能松 —— 他不会怀疑你说的话。
app.post("/observe", async (req, res) => {
  try {
    if (!req.guestId) return res.json({ text: "" });
    updateProfile(req.guestId);
    const p = getProfile(req.guestId);
    if (!p || p.dream_count < 3) return res.json({ text: "" });   // 太少就没什么可观察的
    const lang = req.body?.language === "en" ? "en" : "zh";
    let motifs = [];
    try { motifs = JSON.parse(p.top_motifs || "[]"); } catch { motifs = []; }
    const places = motifs.filter(m => m.kind === "setting").map(m => m.text);
    const beings = motifs.filter(m => m.kind !== "setting").map(m => m.text);
    const days = Math.max(1, Math.round((p.last_dream_at - p.first_dream_at) / 86400000));
    // 【不喂次数】喂了模型就会把数字抄进正文。只给顺序和类别，这已经够表达"常常"
    const facts = [
      `记录跨度：${days > 60 ? "好几个月" : days > 21 ? "几周" : "最近这些天"}`,
      places.length ? `反复出现的地方，从最常到较少：${places.join("、")}` : "",
      beings.length ? `反复出现的人或动物，从最常到较少：${beings.join("、")}` : "",
      Number(p.avg_valence) > 0.3 ? "梦大多是明亮的" : "",
      Number(p.avg_valence) < -0.2 ? "梦里常常有让人不安的东西" : "",
      Number(p.sketch_rate) > 0.3 ? "常常动手画几笔来说明画面" : "",
      Number(p.colour_rate) > 0.3 ? "画的时候用过彩色的笔" : "",
    ].filter(Boolean).join("；");

    const system = `你在对一个【小孩子】说话，说的是他自己记下来的那些梦。

${lang === "en" ? "用英文写。" : "用中文写。"}

怎么说：
- 句子要短。用他会说的词。不要用"呈现""倾向""情绪状态"这种词。
- 可以有一点温度，像大人蹲下来和他说话，但不要哄、不要夸。
- 直接说你看见了什么："水在你的梦里出现过好多次""你梦里的猫总是认得你"。

不许做的：
- 不解释这些梦是什么意思。不猜他心里在想什么。
- 不诊断、不建议、不安慰、不预测。
- 不说"你长大了""你变勇敢了""越来越好"这类话 —— 那是在替他下结论。
- 不出现任何数字或数量词（包括"两次""好几个""一半"）。
- 不列清单，写成连着的两三句话。

这些是他记下来的东西：${facts}

严格返回 JSON：{"text":"两三句话"}`;
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "system", content: system }, { role: "user", content: "说说他的梦。" }],
      response_format: { type: "json_object" }, temperature: 0.6,
    });
    let text = String(JSON.parse(r.choices[0].message.content).text || "").trim();
    // 再守一道：模型偶尔仍会写进数字或"进步"这类词
    if (/[0-9０-９]|两次|多次|好几|一半|进步|成长了|越来越/.test(text)) {
      console.warn("observe 触到守卫，丢弃重来一次：", text.slice(0, 40));
      text = "";
    }
    res.json({ text });
  } catch (err) {
    console.error("kid 观察失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- 把这个梦重讲一遍：以【用户自己说出的结局】收尾 ----------
// 【纯新增】不改动任何现有 prompt / 阈值 / 返回格式。给 app.html 的 151 屏当 new story 用。
//
// 硬规则和 routeResolve 是同一条：结局必须来自用户在对话里说过的话。
// 这不是文风偏好，是作品的地基 —— 「不问就美化」一旦从这里漏进来，
// 那张解法图就变成了机器替他和解，而不是他自己走到那儿。
// 所以 prompt 里写死三件事：只许用原梦和他说过的意象、结局必须是他给的那个、
// 不许总结教训。没有用户发言就直接返回空串，宁可不显示。
app.post("/retell", async (req, res) => {
  try {
    const { dream, chat = [], language = "zh" } = req.body || {};
    if (!dream) return res.status(400).json({ error: "缺少梦境" });
    const said = (Array.isArray(chat) ? chat : [])
      .filter(m => m && m.role === "user" && typeof m.content === "string")
      .map(m => m.content.trim()).filter(Boolean);
    if (!said.length) return res.json({ story: "" });   // 他没说过话，就没有"他的结局"
    const lang = language === "en" ? "English" : "Chinese";
    const system = `你把一个梦重讲一遍。原来的梦是：「${dream}」

做梦的人后来和向导聊过，他自己说出了这个梦该怎么收场。他说过的话，按先后：
${said.map((s, i) => `${i + 1}) ${s}`).join("\n")}

规则：
1. 用 ${lang} 写，第一人称，现在时，3-5 句，像在讲一个短短的睡前故事。
2. 前半段仍是原来那个梦 —— 用原梦里的东西，不要淡化它有多吓人。
3. 后半段转向【他自己给的那个结局】。转折必须用他说过的意象和办法，
   不许换成别的、不许升级、不许发明他没提过的人或物。
4. 【最后一句必须是他的结局】。如果他的话很朴素（比如"我们一定打得过"），
   就朴素地写出来，不要替他润色成漂亮话。
5. 绝不分析、绝不点评、绝不写"我明白了…""我学会了…"这类总结。
   只讲发生了什么，讲完就停。
6. 不要加标题，不要引号，不要分段。

严格 JSON：{"story":"重讲的那一段"}`;
    const t0 = Date.now();
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "system", content: system }, { role: "user", content: "重讲一遍。" }],
      response_format: { type: "json_object" },
      temperature: 0.7,
    });
    const out = JSON.parse(r.choices[0].message.content);
    console.log(`重讲 ${Date.now() - t0}ms | ${String(out.story || "").slice(0, 40)}`);
    res.json({ story: String(out.story || "").trim() });
  } catch (err) {
    console.error("重讲失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- 修订/延续：真·图生图——拿旧图当画布，按指令编辑（不选风格，风格随原图）----------
app.post("/revise", async (req, res) => {
  try {
    const { image, advice, mode, sketch, turnsUsed = 0, imgRound = 1, intensity = null, priorEdits = [], shakeTier = null,
            chat = null, chatRounds = null } = req.body || {};
    // 光重画草图、一句话不说，也是一次合法的修订；摇一摇也不需要意见（力度就是意见）
    if (!image || !(advice || sketch || mode === "shake")) return res.status(400).json({ error: "缺少图片，或既没意见也没草图" });
    // resolve 专用：这次能暖到什么程度，由「聊了几轮 + 第几次改图 + 梦有多重」共同决定
    const warmth = mode === "resolve" ? resolveWarmth(turnsUsed, imgRound, intensity) : 0;
    const resolveTier = resolveLevel(warmth);
    // 第2、3次改图时告诉它前面已经做过什么，否则第三轮可能在重复第一轮已经要求过的事。
    // 只是加进 prompt，不改任何逻辑。
    const prior = (Array.isArray(priorEdits) ? priorEdits : [])
      .filter(s => typeof s === "string" && s.trim()).slice(-3).map(s => s.trim().slice(0, 120));
    const priorBlock = (mode === "resolve" && prior.length)
      ? `【这张图上已经做过的改动，按先后】${prior.map((s, i) => `${i + 1}) ${s}`).join("；")}。这一次要在它们之上再往前走一步，不要重复已经做过的事。`
      : "";
    // 沿用前端带来的 seed（同一血脉的修改）；没有就新生成一个，同样记录下来
    const seed = Number.isInteger(req.body?.seed) ? req.body.seed : Math.floor(Math.random() * 2147483647);

    // 分工：语言改内容，绘图改构图 —— 画风两边都不许动
    const seg = {}, tAll = Date.now(); const sid = req.body?.sid || null;   // 仪表
    seg.b_in = bytesOf(image); seg.b_sketch = bytesOf(sketch);
    const { palette: rvPalette, hasColour: rvHasColour } = sketchPalette(req.body?.sketchJson || null);
    const layout = sketch ? await timed(seg, "t_sketch", () => describeSketch(sketch)) : "";
    const tail = "。保持抽象梦境风格，画面里不要任何文字、不要人脸。";
    let editPrompt;
    if (layout) {
      // 重画了草图 = 他要动空间。此时「保持构图不变」必须让位，但画风照旧。
      // 用了彩笔才改颜色，没用就一个字不动 —— 和三档规则同一条：
      // 色相的归属只由「用户有没有表达颜色意见」决定，跟新生成还是修订无关。
      editPrompt = rvHasColour
        ? `保持这张图的画风与笔触完全不变，但把画面重新安排成：${layout}` +
          `。同时把主色调换成${rvPalette.map(p => `${p.name}(${p.hex})`).join("、")}——` +
          `色相按这个来，明暗保持原图的调子不变。`
        : `保持这张图的画风、配色与笔触完全不变，但把画面重新安排成：${layout}`;
      editPrompt += (advice ? `。同时：${advice}` : "") + tail;
    } else {
      if (mode === "shake") {
        // 摇一摇：力度就是全部指令，没有 advice。画风必须锁住——摇的是这张画，不是换一张。
        editPrompt = "保持这张图的画风与笔触不变。" + shakePrompt(shakeTier) + tail;
      } else {
        const prefix = mode === "continue"
          ? "在保持这张图的画风、配色、构图和主体不变的基础上，让这个梦继续发展、自然演变："
          : mode === "resolve"
            ? priorBlock + RESOLVE_PROMPT[resolveTier]      // 暖化程度由投入决定，见 resolveWarmth
            : "在保持这张图的画风、配色与整体构图不变的前提下，只按要求修改：";
        editPrompt = prefix + advice + tail;
      }
    }

    const body = { model: MODEL, prompt: editPrompt, image, size: process.env.IMAGE_SIZE || "1024x1024", response_format: "b64_json", n: 1, seed, watermark: false };
    const r = await timed(seg, "t_image", () => imageFetch(IMAGE_API_BASE + "/images/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + IMAGE_KEY },
      body: JSON.stringify(body),
    }));
    const data = await timed(seg, "t_image_read", () => r.json());
    if (!r.ok) throw new Error(data?.error?.message || ("HTTP " + r.status));
    const b64 = data?.data?.[0]?.b64_json;
    if (!b64) throw new Error("未返回图片（此出图模型可能不支持图生图）");
    seg.t_server_total = Date.now() - tAll; seg.b_img = Math.round(b64.length * 0.75);
    logLatency("revise", sid, seg, { mode: mode || "revise", tier: mode === "resolve" ? resolveTier : (mode === "shake" ? shakeTier : null) });
    console.log(`⏱ revise(${mode || "revise"}) ${seg.t_server_total}ms = 出图${seg.t_image}+读${seg.t_image_read}${seg.t_sketch ? " 草图" + seg.t_sketch : ""} | 入图${Math.round(seg.b_in / 1024)}KB 出图${Math.round(seg.b_img / 1024)}KB [${CHANNEL}]`);
    console.log(`编辑(${mode || "revise"}): ${String(advice || "(只改构图)").slice(0, 30)}` +
      (mode === "resolve" ? ` | 暖化:${resolveTier}(w=${warmth.toFixed(2)} 轮=${turnsUsed} 图=${imgRound} i=${intensity})` : "") +
      (layout ? ` | 新构图:${layout.slice(0, 40)}` : ""));
    // 修订、解法、摇一摇出的也是 1920 原图 —— 一样在出图这一刻落盘，否则只止损了一半
    let dreamId = null;
    if (req.guestId) {
      try {
        const row = insertDream({
          userId: req.guestId, rawText: req.body?.dream || null, scene: editPrompt,
          image: b64, seed, style: req.body?.style || null,
          series: req.body?.series || null,
          // 解法图指向它的噩梦首帧，用来重放「噩梦→解法」蜕变
          morphFromId: mode === "resolve" ? (req.body?.morphFromId || null) : null,
          // 噩梦对话整段跟着解法图入库 —— 它是这张图【怎么来的】的唯一记录
          chat: mode === "resolve" ? chat : null,
          chatRounds: mode === "resolve" && Number.isFinite(chatRounds) ? chatRounds : null,
        });
        dreamId = row.id;
      } catch (e) { console.error("修订入库失败（不影响出图）:", e.message); }
    }
    res.json({ image: dataURL(b64), dreamId, scene: editPrompt, layout, seed, seg,
      resolveTier: mode === "resolve" ? resolveTier : null,
      resolveWarmth: mode === "resolve" ? Number(warmth.toFixed(2)) : null });
  } catch (err) {
    console.error("修订/延续失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- act → 观察：核查解法改图有没有真的发生（只记录，不改行为）----------
// 为什么由前端触发而不是在 /revise 里顺手做：核查要看前后两张图，原尺寸 PNG 一张就
// ≈630KB base64，实测单张视觉调用要 80 秒——两张纯属浪费。服务端没有图像库缩不了图，
// 浏览器有 canvas，所以由前端把两张都缩成 512 再送来。丢了也无所谓：这条数据只用来
// 看这个判断准不准，不影响任何出图结果。
app.post("/verify-edit", (req, res) => {
  const { before, after, instruction, imgRound = 1, tier = "", warmth = null, intensity = null } = req.body || {};
  if (!before || !after || !instruction) return res.status(400).json({ error: "缺少前后图或指令" });
  verifyEditInBackground(before, after, instruction, { imgRound: Number(imgRound) || 1, tier, warmth, intensity });
  res.json({ queued: true });   // 立刻返回，不让前端等
});


// ---------- 反思页：数据 + 一段模型写的观察 ----------
// 定调：这是镜子，不是成绩单。梦不是技能，人不会「梦得越来越好」。
// 所以这里【没有】情绪评分、没有趋势箭头、没有和别人比较、没有连续天数、没有建议。
// 噩梦对话定过的原则全部继承：不诊断、不说教、不评判。

// ⚠️ 只吃 profiles 里的聚合数据，【一个字的梦境原文都不进 prompt】。
async function writeReflection(profile) {
  let motifs = [];
  try { motifs = JSON.parse(profile.top_motifs || "[]"); } catch { motifs = []; }
  const days = Math.max(1, Math.round((profile.last_dream_at - profile.first_dream_at) / 86400000));
  // 【不喂次数】把 (4次) 这种写进 facts，模型就会把数字抄进正文，而规格明确说不要提数字。
  // 改成只给【顺序】和【是地点还是角色】—— 前者足够表达「常常」，后者让观察有内容。
  const places = motifs.filter(m => m.kind === "setting").map(m => m.text);
  const beings = motifs.filter(m => m.kind !== "setting").map(m => m.text);
  const facts = [
    `记录跨度：${days > 60 ? "好几个月" : days > 21 ? "几周" : "最近这些天"}`,
    places.length ? `反复出现的地点，从最常到较少：${places.join("、")}` : "",
    beings.length ? `反复出现的人或生物，从最常到较少：${beings.join("、")}` : "",
    (places.length && !beings.length) ? "梦里几乎只有场景，很少出现具体的角色" : "",
    (beings.length && !places.length) ? "梦里的地点很少说得清楚" : "",
    profile.sketch_rate > 0.3 ? "经常会动手画几笔来说明画面" : "",
    profile.colour_rate > 0.3 ? "画的时候用过彩色的笔" : "",
    profile.avg_revises > 0.5 ? "画出来之后常常还会再改" : "",
  ].filter(Boolean).join("；");

  const system = `你在为一个人回顾他自己记录的梦。

只做观察，不做解释。
- 可以说：你的梦常常发生在水边，而且你多数时候在看，很少在动。
- 不可以说：这说明你在逃避 / 你可能压力很大 / 建议你...

不诊断、不建议、不安慰、不预测。
不要用「成长」「进步」「改善」「越来越」这类暗示好坏的词。
绝对不要出现任何数字或数量词（包括「两次」「多次」「好几个」「一半」这类）。
不要罗列清单，要写成连贯的观察句。
3-4 句话，用第二人称。语气平静，不热情也不冷淡。

严格返回 JSON：{"text":"你的观察"}`;
  // 出来之后再守一道：模型偶尔会把数字或「成长/进步」这类词写进去。
  // 这一页的定调是镜子不是成绩单，所以踩线就带着具体理由重来一次。
  const BAD = /[0-9０-９]|[一二三四五六七八九十两]次|多次|好几|一半|成长|进步|改善|越来越|明显|建议|应该|说明你|可能是因为/;
  let text = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: facts },
        ...(attempt ? [{ role: "assistant", content: text },
          { role: "user", content: "这段里出现了数字、数量词，或者暗示好坏 / 给建议的说法。请重写：只做观察，不出现任何数字或数量词，不评判、不建议。" }] : []),
      ],
      response_format: { type: "json_object" }, temperature: 0.6,
    });
    text = String(JSON.parse(r.choices[0].message.content).text || "").trim();
    if (!BAD.test(text)) return text;
    console.log(`反思文字踩线，重写一次：${text.slice(0, 40)}…`);
  }
  return BAD.test(text) ? "" : text;   // 两次都踩线就宁可不显示 —— 空白好过一句评判
}

app.get("/reflect", async (req, res) => {
  try {
    if (!req.guestId) return res.json({ profile: null, dreams: [], reflection: "" });
    updateProfile(req.guestId);                       // 保证是最新的
    const profile = getProfile(req.guestId);
    if (!profile) return res.json({ profile: null, dreams: [], reflection: "" });

    // raw_text 必须选出来 —— hasDreamText 要用它过滤。
    // （漏掉这一列时它对每一行都是 undefined，整个反思页会一条不剩。）
    const rows = openDB().prepare(`SELECT id, created_at, form_json, style, saved_at, series, morph_from_id,
                                          layout, has_colour, scene, chat_json, chat_rounds, raw_text
                                   FROM dreams WHERE user_id = ? ORDER BY created_at ASC`).all(req.guestId);
    const dreams = rows.filter(hasDreamText).map(r => {
      let f = null; try { f = r.form_json ? JSON.parse(r.form_json) : null; } catch {}
      return {
        id: r.id, at: r.created_at, img: `/image/${r.id}`,
        valence: f?.valence ?? null, intensity: f?.intensity ?? null,
        setting: f?.setting || "", entities: (f?.entities || []).map(e => e.name),
        style: r.style, saved: r.saved_at != null, series: r.series,
        chat: (() => { try { return r.chat_json ? JSON.parse(r.chat_json) : null; } catch { return null; } })(),
        chatRounds: r.chat_rounds,
        morphFrom: r.morph_from_id ? `/image/${r.morph_from_id}` : null,
      };
    });

    // 缓存：少于 5 个梦不生成；数量变化 >3 才重算
    let reflection = profile.reflection_text || "";
    if (reflectionStale(profile)) {
      try {
        reflection = await writeReflection(profile);
        saveReflection(req.guestId, reflection, profile.dream_count);
      } catch (e) { console.error("反思文字生成失败（不影响页面）:", e.message); }
    }
    res.json({ profile, dreams, reflection });
  } catch (err) {
    console.error("反思页失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- 语音合成：Edge 神经语音（免费、无 key）----------
// 浏览器自带的 speechSynthesis 在 macOS 上只有紧凑版音色，机器人感就是从那来的。
// 这里返回 mp3；前端拿不到就自动退回浏览器 TTS，所以这条链路挂了也只是音质变差。
// 【为什么英文听起来比中文差】不是音质，是【语域不对】。查微软自己的音色标签：
//   zh-CN-XiaoxiaoNeural       Novel  | Warm
//   en-US-AriaNeural（原来的）  News   | Positive/Confident   ← 播新闻的
// 一个温柔的中文声配一个自信的英文主播，同一句话听感当然不是一回事。
// 换成 AvaMultilingual：Conversation | Expressive/Caring/Pleasant/Friendly，
// 「Caring」是离「Warm」最近的标签。而且它是 multilingual —— 中英文都能念，
// 于是万一语言判错，也只是口音略怪，不会变成中文声硬念英文那种灾难。
const TTS_VOICE = { zh: process.env.TTS_VOICE_ZH || "zh-CN-XiaoxiaoNeural",
                    en: process.env.TTS_VOICE_EN || "en-US-AvaMultilingualNeural" };
const ttsCache = new Map();          // 同一句话不重复合成（开场白、固定提示会重复出现）
app.get("/tts", async (req, res) => {
  const text = String(req.query.text || "").slice(0, 400).trim();
  const lang = req.query.lang === "en" ? "en" : "zh";
  if (!text) return res.status(400).end();
  const key = lang + "|" + text;
  try {
    let buf = ttsCache.get(key);
    if (!buf) {
      const t0 = Date.now();
      buf = await synth(text, { voice: TTS_VOICE[lang], rate: "-8%" });
      if (ttsCache.size > 200) ttsCache.clear();
      ttsCache.set(key, buf);
      console.log(`语音 ${lang} ${Date.now() - t0}ms ${Math.round(buf.length / 1024)}KB | ${text.slice(0, 20)}`);
    }
    res.set("Content-Type", "audio/mpeg");
    res.set("Cache-Control", "private, max-age=86400");
    res.end(buf);
  } catch (e) {
    console.error("语音合成失败（前端会退回浏览器 TTS）:", e.message);
    res.status(503).end();
  }
});

// ---------- 让梦动起来：图 → 5秒动画（异步任务制，供应商可插拔）----------
// 中间只做轻柔的环境动效（植物摇曳、光晕呼吸），不改构图、不切镜。
// 两家接口形状不同，按 VIDEO_BASE_URL 自动识别：
//   智谱 bigmodel（cogvideox-flash，免费）：只支持首帧，循环接缝由前端交叉淡化缓解
//   火山方舟（Seedance）：同一张图当首帧+尾帧 -> 天然无缝循环，但按条收费
const VIDEO_API_BASE = (process.env.VIDEO_BASE_URL || IMAGE_API_BASE).replace(/\/$/, "");
const VIDEO_KEY = process.env.VIDEO_API_KEY || IMAGE_KEY;
const IS_ZHIPU_VIDEO = VIDEO_API_BASE.includes("bigmodel");
const VIDEO_MODEL = process.env.VIDEO_MODEL || (IS_ZHIPU_VIDEO ? "cogvideox-flash" : "doubao-seedance-2-0-mini-260615");
// 动效前先看图：盲写的「植物摇曳」会让模型自由发挥（画面里未必有植物）。
// 让视觉模型列出画面里真实存在的元素，动效提示词逐一点名 —— 动的只能是图里有的东西。
// 只问 background：主体由 DreamForm.entities 直接给（动起来的主体因此和梦里说的一致），
// 但雾气/微光/漂浮碎片是 Seedream 自己发挥出来的、梦里没有，提取不出来，只能看图。
async function describeBackgroundForMotion(image) {
  const system = `你在看一张梦境插画。只列出 2-4 个【背景/环境元素】，衬托性的那些（如天上的星星、四周的植物、飘浮的碎片、光晕、雾气），每个带位置和颜色。
只列画面里真实可见的，不要推测含义，不要列画面的主体/主要角色。
严格返回 JSON：{"background":["..."]}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: [
          { type: "text", text: "列出这张图的背景元素。" },
          { type: "image_url", image_url: { url: image } },
        ]},
      ],
      response_format: { type: "json_object" },
      temperature: 0.2,
    });
    const out = JSON.parse(r.choices[0].message.content);
    return Array.isArray(out.background) ? out.background.filter(e => typeof e === "string").slice(0, 4) : [];
  } catch (e) {
    console.error("看图取背景失败，退回通用动效:", e.message);
    return [];
  }
}

function buildMotionText(layered, motion) {
  const subjects = (layered && layered.subjects) || [];
  const background = (layered && layered.background) || [];
  let grounded;
  if (subjects.length) {
    // 主体：有生命感的动作；背景：呼吸般缓慢起伏
    grounded = `画面的【主体】：${subjects.join("；")}——让它们活起来，做温柔而有生命感的动作（人物身影缓缓移动或摆手，动物轻轻走动或摆尾、眨动，主体随呼吸微微起伏），成为画面的运动焦点。`;
    if (background.length) grounded += `画面的【背景/环境】：${background.join("；")}——只做极缓慢的呼吸般起伏（轻轻摇曳、光晕明暗、碎片微微漂浮），衬托主体、不喧宾夺主。`;
  } else {
    grounded = `画面偏抽象：让已有的形状与光晕做极缓慢的呼吸般起伏，轻轻摇曳、明暗流动。`;
  }
  return (motion ? motion + "。" : "") + grounded +
    "严格保持原图的构图、配色与画风；固定镜头，不推拉不平移；绝不添加画面中不存在的新元素、新生物或新光效；不切换场景。整体舒缓、梦幻、连续。";
}

app.post("/animate", async (req, res) => {
  try {
    const { image, motion, entities } = req.body || {};
    if (!image) return res.status(400).json({ error: "缺少图片" });
    // 主体来自梦本身（entities），背景仍必须看图——动起来的主体因此与梦里说的一致
    const subjects = Array.isArray(entities) ? entities.map(e => (e && e.name) || "").filter(Boolean).slice(0, 3) : [];
    const background = await describeBackgroundForMotion(image);
    const layered = { subjects, background };
    const text = buildMotionText(layered, motion);
    const elements = [...subjects, ...background];   // 合并给前端亮出来
    let url, body;
    if (IS_ZHIPU_VIDEO) {
      url = VIDEO_API_BASE + "/videos/generations";
      body = { model: VIDEO_MODEL, prompt: text, image_url: image, with_audio: false };
    } else {
      url = VIDEO_API_BASE + "/contents/generations/tasks";
      body = {
        model: VIDEO_MODEL,
        content: [
          { type: "text", text: text + " --resolution 720p --duration 5 --camerafixed true" },
          { type: "image_url", image_url: { url: image }, role: "first_frame" },
          { type: "image_url", image_url: { url: image }, role: "last_frame" },
        ],
      };
    }
    const r = await imageFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + VIDEO_KEY },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data?.error?.message || ("HTTP " + r.status));
    console.log(`动画任务已提交(${IS_ZHIPU_VIDEO ? "智谱" : "方舟"}): ${data.id} | 主体:[${(layered.subjects||[]).join("；")||"无"}] 背景:[${(layered.background||[]).join("；")||"无"}]`);
    res.json({ taskId: data.id, elements });   // 元素清单回传给前端亮出来：动的是什么、一目了然
  } catch (err) {
    console.error("提交动画任务失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/animate/:id", async (req, res) => {
  try {
    const id = encodeURIComponent(req.params.id);
    const url = IS_ZHIPU_VIDEO
      ? VIDEO_API_BASE + "/async-result/" + id
      : VIDEO_API_BASE + "/contents/generations/tasks/" + id;
    const r = await imageFetch(url, { headers: { Authorization: "Bearer " + VIDEO_KEY } });
    const data = await r.json();
    if (!r.ok) throw new Error(data?.error?.message || ("HTTP " + r.status));
    // 统一两家的状态语：succeeded / failed / 其它=进行中。视频链接都是短期有效，只当场播放，不存画廊
    let status, video = null, error = null;
    if (IS_ZHIPU_VIDEO) {
      const s = data.task_status;
      status = s === "SUCCESS" ? "succeeded" : s === "FAIL" ? "failed" : "running";
      video = data?.video_result?.[0]?.url || null;
    } else {
      status = data.status;
      video = data?.content?.video_url || null;
      error = data?.error?.message || null;
    }
    res.json({ status, video, error });
  } catch (err) {
    console.error("查询动画任务失败:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- 视频代理：把视频厂商的跨域视频转成同源，供 WebGL 当纹理（否则跨域污染崩溃）----------
// 只允许已知的视频 CDN 主机，避免变成任意 URL 的开放代理（SSRF）。
const VIDEO_HOST_OK = /(ufileos\.com|bigmodel\.cn|zhipu|volces\.com|aliyuncs\.com|myqcloud\.com)/i;
app.get("/video-proxy", async (req, res) => {
  try {
    const url = String(req.query.url || "");
    let host = "";
    try { host = new URL(url).host; } catch { return res.status(400).send("bad url"); }
    if (!/^https:\/\//.test(url) || !VIDEO_HOST_OK.test(host)) return res.status(403).send("host not allowed");
    const r = await imageFetch(url);
    if (!r.ok || !r.body) return res.status(r.status || 502).send("upstream " + (r.status || "no body"));
    res.setHeader("Content-Type", r.headers.get("content-type") || "video/mp4");
    const len = r.headers.get("content-length"); if (len) res.setHeader("Content-Length", len);
    Readable.fromWeb(r.body).pipe(res);
  } catch (err) {
    console.error("视频代理失败:", err.message);
    res.status(500).send(err.message);
  }
});

const PORT = process.env.PORT || 3000;
// NO_LISTEN=1：只 import 这个文件拿纯函数（evals/ 用），不占端口、不起服务。
// 默认行为完全不变——不设这个变量就和以前一模一样。
// 启动就开库：自检和快照要在【这时候】跑，而不是等第一个请求。
// 懒加载的话，库坏了也要等有人访问才发现——那就晚了。
if (process.env.NO_LISTEN !== "1") {
  try { openDB(); } catch (e) { console.error("开库失败:", e.message); }
}
const server = process.env.NO_LISTEN === "1" ? null : app.listen(PORT, () =>
  console.log(`DreamScope 运行中 → http://localhost:${PORT}`)
);

// ---------- WebSocket：收 ESP 传感器事件(SHAKE / ROT:n)，转发给所有网页 ----------
const wss = server ? new WebSocketServer({ server }) : { on(){}, clients: [] };
wss.on("connection", (socket) => {
  console.log("WS 已连接（ESP 或网页）");
  socket.on("message", (data) => {
    const msg = data.toString();
    const tIn = Date.now();
    let n = 0;
    for (const client of wss.clients) {
      if (client !== socket && client.readyState === 1) { client.send(msg); n++; }
    }
    // 仪表：中继这一跳有多快（ESP 端到服务端那一跳要硬件才测得到，这里只覆盖服务端内部）
    if (msg.startsWith("SHAKE")) logLatency("ws_relay", null, { t_relay: Date.now() - tIn }, { fanout: n });
  });
});
