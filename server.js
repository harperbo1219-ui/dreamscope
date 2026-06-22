import express from "express";
import OpenAI from "openai";
import { fetch as undiciFetch, ProxyAgent } from "undici";

// ---------- 代理（国内本地代理环境用）----------
// 在 config.env 里设置 https_proxy=http://127.0.0.1:端口 即可。
// 注意：不依赖全局 dispatcher（OpenAI SDK 内部 fetch 不一定认它），
// 而是直接给客户端塞一个走代理的 fetch，最稳。
const proxyUrl =
  process.env.https_proxy || process.env.HTTPS_PROXY ||
  process.env.http_proxy || process.env.HTTP_PROXY || process.env.ALL_PROXY;
const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;
if (proxyUrl) console.log("已启用代理:", proxyUrl);

// ---------- OpenAI ----------
const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error("缺少环境变量 OPENAI_API_KEY，请先 export 后再启动。");
  process.exit(1);
}
const client = new OpenAI({
  apiKey,
  // 用 undici 自带的 fetch + ProxyAgent，确保请求真的走代理
  fetch: (url, init = {}) => undiciFetch(url, { ...init, dispatcher }),
});

// 出图模型：如遇 "must be verified" 之类报错，把下面改成 "dall-e-3" 即可
const MODEL = "gpt-image-1";

// ---------- 三种风格抽签（每种被抽到的概率均为 1/3）----------
// 三段为你提供的「Style 部分」原文（各自的 Avoid / Strictly no 都保留）；
// 「转化」（POV + 噩梦→温柔 + 抽象无脸）统一在出图前由 interpretDream 完成，三种风格共用。
const STYLES = {
  // 1. 几何海报：密集拼贴、几何/像素、明快高调色
  geometric:
    `Style: bold abstract geometric poster, playful and design-forward. Translate the dream into symbolic graphic forms rather than a literal scene. Use flat irregular polygons, pixel-like stair-step shapes, grid tiles, checker patterns, stripe textures, dots, blocks, capsules, ribbons, rounded rectangles, and abstract map-like fragments. The composition should be dense, integrated, and collage-like rather than sparse. Abstract shapes should overlap, interlock, layer, and partially cover one another to form one dominant central visual mass. Use stacked geometric fragments, woven bands, broken tiles, grids, capsules, polygons, and patterned patches that merge into a single energetic composition. Leave some breathing room near the edges, but let the center be full, connected, and visually dominant. Use bright high-key colors, bold color fields, simple flat shapes, translucent overlays, and textured fills such as halftone, grid, checker, stripes, light grain, and print-like noise. Forms should be symbolic, geometric, and playful, with minimal shading and no realistic depth. Avoid soft scenic waves, flowing organic landscapes, painterly gradients, realistic objects, detailed illustration, too much empty space, isolated floating objects, or overly smooth fantasy atmosphere. Strictly no text, logos, borders, faces, facial features, monsters, eyes, dark figures, black silhouettes, chase scenes, looming shapes, horror mood, heavy shadows, threatening scale contrast, realistic landscape, ocean scene, or photorealism.`,
  // 2. 手绘线描：细铅笔线、童趣涂鸦、散落小符号、留白
  doodle:
    `Style: A delicate whimsical hand-drawn line illustration on a clean white background, using clearly thicker, confident imperfect pencil/ink lines (drawn with a heavier pen nib, still hand-drawn, imperfect and pen-like, not crayon or marker), childlike doodle marks, and scattered symbolic elements. The composition is airy and sparse, with many small separate motifs floating loosely across the page, lightly overlapping and entangled by wandering lines, loops, stems, vines, threads, dots, stars, droplets, leaves, tiny abstract creatures, and simple organic symbols. Use mostly fine outline drawing with minimal flat color fills, like colored pencil or watercolor marker. Keep the palette limited, low-key and refreshing — a few slightly more saturated yet still gentle, fresh colors such as sage green, dusty blue, soft mint and pale cream, applied subtly as small translucent fills and light accents. The drawing should feel handmade, naive, poetic, playful, and slightly fragile, like a page from an artist's sketchbook or a child's dream diagram. Avoid realistic rendering, digital polish, heavy shading, dense coloring, perfect geometry, or clean vector graphics. Strictly no text, logos, borders, faces, facial features, monsters, eyes, dark figures, black silhouettes, chase scenes, looming shapes, horror mood, heavy shadows or large dark colors or threatening scale contrast.`,
  // 3. 柔焦渐变：奶雾背景、无界渐变、柔软大色块
  softfocus:
    `Style: dreamy soft-focus airbrushed poster illustration; abstract editorial graphic design with a gentle children's-book feeling. Use a milky background, subtle seamless gradients, translucent mist-like blending, feathered edges, powdery grain, and soft symbolic forms. Colors should be light, harmonious, luminous, and smoothly blended with almost no visible boundaries. Use large, soft, bulky abstract forms and rounded silhouette-like color masses. Forms should feel like simplified poster shapes, softly blurred and overlapping, rather than small detailed icons or literal objects. Strictly no text, logos, borders, faces, facial features, monsters, eyes, dark figures, black silhouettes, chase scenes, looming shapes, horror mood, heavy shadows, or threatening scale contrast.`,
};
// 均匀随机：三个 key 概率各 1/3
function drawStyle() {
  const keys = Object.keys(STYLES);
  const key = keys[Math.floor(Math.random() * keys.length)];
  return { key, text: STYLES[key] };
}

function buildPrompt(dream, styleText) {
  return `Create a new 1:1 square DreamScope image. Do not use or edit any previous image.
${styleText}
Keep the palette soft and luminous; avoid large masses of dark, black or blood red (small accents only).
This is a 1:1 square that will later be processed by a kaleidoscope shader, so do not apply any mirror, radial symmetry or kaleidoscope effect yourself.
Dream: ${dream}`;
}

// ---------- 出图前理解梦境：POV 转换 + 噩梦转化 ----------
// 用 gpt-4o-mini 把第一人称梦境改写成「梦里那双眼睛看到的场景」，
// 若是噩梦则把恐怖元素转化成温柔明亮的版本，输出一句可直接画的英文场景。
async function interpretDream(dream) {
  const system = `You prepare dreams for DreamScope, an app that turns dreams into gentle, colorful, emotionally soothing images.

You receive a dream (often fragmented; Chinese or English). Reinterpret it and output ONE vivid VISUAL SCENE to be drawn, following ALL rules:

1. POINT OF VIEW: Show only what the dreamer would see through their own eyes. Never include the dreamer's own body, face or hands, and never a figure standing in for the narrator. Other people, animals or creatures may appear only as soft, faceless forms.

2. IF the dream is frightening or distressing (a chasing presence, monster, darkness, danger, loss, separation, panic, violence, death): do NOT depict the frightening thing literally. Replace it completely with a harmless, soft, glowing companion — a warm mist, a gentle cloud, a lantern-like glow, a flower-shadow, or a protective pastel shape. The feeling should be reassurance, guidance, and being led back toward warmth.

3. IF the dream is already happy or neutral: stay faithful to its own imagery and mood. Do NOT add a companion, mist or glow it does not contain; only make it gentle and dreamlike.

4. Keep the scene abstract and dreamlike — suggest things through simple shapes, silhouettes, colour and atmosphere rather than literal detail. No faces or facial features; any person or creature is only a soft, faceless presence.

5. Capture the dream's core imagery and feeling. Write the scene in English, concrete and visual, 1-3 sentences. Never mention dreams, nightmares, fear, reinterpretation, or that you changed anything. No text or letters in the scene.

Respond with strict JSON only: {"isNightmare": true or false, "scene": "the visual scene to draw"}.`;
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
    return { isNightmare: !!out.isNightmare, scene: out.scene || dream };
  } catch (e) {
    console.error("理解梦境失败，回退原文:", e.message);
    return { isNightmare: false, scene: dream };
  }
}

// ---------- 服务 ----------
const app = express();
app.use(express.json());
app.use(express.static(".")); // 提供 index.html 等静态文件

app.post("/generate", async (req, res) => {
  try {
    const dream = (req.body?.dream || "").trim();
    if (!dream) return res.status(400).json({ error: "请输入梦境描述" });

    const style = drawStyle();
    const interpreted = await interpretDream(dream); // POV 转换 + 噩梦转化
    const prompt = buildPrompt(interpreted.scene, style.text);
    console.log(
      `风格:${style.key} 噩梦?:${interpreted.isNightmare} 原梦:${dream.slice(0, 30)} → 场景:${interpreted.scene.slice(0, 60)}`
    );

    const params = { model: MODEL, prompt, size: "1024x1024", n: 1 };

    const result = await client.images.generate(params);
    const b64 = result.data[0].b64_json;

    // 返回 base64 data URL：同源，后续可直接喂给 canvas / WebGL 不会触发跨域污染
    res.json({
      style: style.key,
      isNightmare: interpreted.isNightmare,
      image: `data:image/png;base64,${b64}`,
    });
  } catch (err) {
    console.error("生成失败:", err.message);
    console.error("  cause:", err.cause?.message, "| code:", err.cause?.code);
    console.error("  errors:", err.cause?.errors?.map((e) => e.message || e.code));
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
  console.log(`DreamScope 运行中 → http://localhost:${PORT}`)
);
