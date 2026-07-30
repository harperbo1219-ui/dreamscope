// 补三样 demo 里几乎看不到的东西：草图/彩笔、一个梦改多次、噩梦→解法蜕变。
//   node --env-file=config.env evals/seed-demo.mjs
//
// 为什么不是"再从 eval set 挑几个梦"：固定集 15 个已经全在画廊里了，
// 缺的不是数量，是【特性覆盖】—— 数过一遍：草图 1 条、彩笔 1 条、蜕变 2 条、
// 多张的系列 1 组。观众看到的会是"22 张好看的图"，而不是"这装置能做这四件事"。
//
// ⚠️ 这里【只有第三部分的对话是编的】，且是用户明确要求的。
//   其余全部是真实跑出来的：草图是代码画的、改图是真的走了 /revise。
//   所有行的 series 一律 demo_ 前缀，和之前的 eval_ 一样能一键找出来。
import { readFileSync } from "fs";
import { DatabaseSync } from "node:sqlite";
import { encodePNG } from "./imglib.mjs";

const BASE = process.env.EVAL_BASE || "http://localhost:3000";
const OWNER = process.argv[2] || "guest_ms63w4zurjcvaw4w7j";
const H = { "Content-Type": "application/json", "X-Guest-Id": OWNER };
const db = new DatabaseSync(process.env.DB_PATH || "data/dreamscope.db");

const post = async (p, b, ms = 300000) => {
  const r = await fetch(BASE + p, { method: "POST", headers: H, body: JSON.stringify(b), signal: AbortSignal.timeout(ms) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || ("HTTP " + r.status));
  return d;
};
const save = (id, scene) => post(`/gallery/${id}/save`, { scene: scene || "" });
const mark = (id, prefix) => db.prepare("UPDATE dreams SET series = ? WHERE id = ?").run(prefix + "_" + id.slice(-8), id);
const b64of = (id) => {
  const r = db.prepare("SELECT image_path FROM dreams WHERE id = ?").get(id);
  const p = "data/" + String(r.image_path).replace(/^data\//, "");
  return "data:image/jpeg;base64," + readFileSync(p).toString("base64");
};

// ---------- 画笔迹：既要 sketchJson（算调色板），也要一张 PNG（读构图）----------
// 两条通道分工不同：JSON 精确知道用户点了哪支笔（颜色不用"提取"），
// PNG 交给视觉模型读空间关系（谁在哪、多大、谁压着谁）。
const S = 512, BG = "#e9e7df";
const hex = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function renderSketch(strokes) {
  const buf = Buffer.alloc(S * S * 4); const [br, bg, bb] = hex(BG);
  for (let i = 0; i < S * S; i++) { buf[i * 4] = br; buf[i * 4 + 1] = bg; buf[i * 4 + 2] = bb; buf[i * 4 + 3] = 255; }
  const dot = (x, y, rad, c) => { for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
    if (dx * dx + dy * dy > rad * rad) continue;
    const px = Math.round(x + dx), py = Math.round(y + dy);
    if (px < 0 || py < 0 || px >= S || py >= S) continue;
    const o = (py * S + px) * 4; buf[o] = c[0]; buf[o + 1] = c[1]; buf[o + 2] = c[2]; } };
  for (const st of strokes) { const c = hex(st.c), rad = Math.max(1, st.w / 2);
    for (let i = 1; i < st.p.length; i++) { const [x1, y1] = st.p[i - 1], [x2, y2] = st.p[i];
      const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1)) + 1;
      for (let s = 0; s <= n; s++) dot(x1 + (x2 - x1) * s / n, y1 + (y2 - y1) * s / n, rad, c); } }
  return "data:image/png;base64," + encodePNG(buf, S, S).toString("base64");
}
const circle = (cx, cy, r, n = 64) => Array.from({ length: n + 1 }, (_, i) =>
  [cx + r * Math.cos(i / n * 2 * Math.PI), cy + r * Math.sin(i / n * 2 * Math.PI)]);
const line = (x1, y1, x2, y2) => [[x1, y1], [x2, y2]];
const wave = (x1, x2, y, amp, n = 40) => Array.from({ length: n + 1 }, (_, i) =>
  [x1 + (x2 - x1) * i / n, y + amp * Math.sin(i / n * Math.PI * 4)]);

const INK = "#15171f", BLUE = "#3b6ea5", TEAL = "#2e9c9c", AMBER = "#e8a33d", BRICK = "#c25b4e";

// 两条只用墨黑（= 只说构图，颜色仍由系统按梦的情绪定），
// 两条用彩笔（= 色相归用户，明暗仍跟着梦走）—— 正好把那条规则演示成对照组。
const SKETCH_CASES = [
  { text: "我梦见一只很大的鸟停在屋顶上，我在下面仰头看它", style: "doodle",
    strokes: [ { c: INK, w: 10, p: circle(300, 150, 95) }, { c: INK, w: 8, p: line(60, 330, 460, 330) },
               { c: INK, w: 8, p: circle(160, 400, 34) } ] },
  { text: "我梦见桌上放着一碗汤，热气一直往上飘", style: "softfocus",
    strokes: [ { c: INK, w: 10, p: circle(256, 380, 90) }, { c: INK, w: 6, p: wave(210, 300, 200, 22) },
               { c: INK, w: 6, p: wave(230, 320, 120, 18) } ] },
  { text: "我梦见整个房间都泡在水里，家具都轻轻浮起来", style: "doodle",
    strokes: [ { c: BLUE, w: 14, p: wave(40, 470, 300, 26) }, { c: TEAL, w: 12, p: wave(40, 470, 380, 20) },
               { c: BLUE, w: 10, p: circle(340, 180, 60) }, { c: TEAL, w: 10, p: circle(150, 210, 40) } ] },
  { text: "我梦见傍晚有一堆火，周围坐了一圈人，很安静", style: "geometric",
    strokes: [ { c: AMBER, w: 16, p: circle(256, 300, 70) }, { c: BRICK, w: 12, p: circle(256, 300, 120) },
               { c: AMBER, w: 10, p: circle(256, 300, 175) } ] },
];

// 噩梦 → 用户自己说出的结局。图是真跑的；【对话是编的】，见文件顶部说明。
const NIGHTMARES = [
  { text: "我梦见站在很高的楼顶边上，风很大，脚下的地在往后退", style: "softfocus",
    edit: "有人从后面稳稳扶住我的肩膀，楼顶一下子变宽了，风也停了",
    chat: [
      { role: "assistant", content: "站在那么高的地方，风还那么大，听起来很难站稳。如果这时候有谁在你身边，你希望是什么样的？" },
      { role: "user", content: "有个人从后面扶住我的肩膀就好了" },
      { role: "assistant", content: "有人扶着你。那被扶住的那一下，脚下的地还在往后退吗？" },
      { role: "user", content: "不退了，楼顶一下子变得很宽，风也停了" },
    ], rounds: 2 },
  { text: "我梦见找不到回家的路，每条街看起来都一样，天越来越黑", style: "doodle",
    edit: "路灯一盏一盏亮起来，我认出了拐角那棵树，家就在前面",
    chat: [
      { role: "assistant", content: "每条街都一样，天还在黑下去——这种时候最难的大概是不知道该往哪走。有什么东西出现的话，你会重新认得路？" },
      { role: "user", content: "路灯亮起来就好了，一盏一盏地亮" },
      { role: "assistant", content: "灯一盏一盏亮起来之后，你看到了什么？" },
      { role: "user", content: "我认出了拐角那棵树，家就在前面了" },
    ], rounds: 2 },
  { text: "我梦见嘴里说不出话，想喊也喊不出声", style: "geometric",
    edit: "我终于喊出了第一声，声音传得很远，有人回应了我",
    chat: [
      { role: "assistant", content: "想喊却喊不出来，那种憋着的感觉很难受。如果声音回来了，你最想先喊出什么？" },
      { role: "user", content: "什么都行，就想听见自己的声音" },
      { role: "assistant", content: "那第一声出来的时候，周围有变化吗？" },
      { role: "user", content: "声音传得很远，然后有人回应我了" },
    ], rounds: 2 },
];

console.log(`补 demo 覆盖 → ${OWNER}\n`);
const done = { sketch: 0, revise: 0, morph: 0 };

// ---------- 一 · 草图 + 彩笔 ----------
console.log("【一】草图 / 彩笔");
for (const c of SKETCH_CASES) {
  try {
    const sketchJson = { w: S, h: S, bg: BG, strokes: c.strokes };
    const g = await post("/generate", { dream: c.text, style: c.style, sketch: renderSketch(c.strokes), sketchJson });
    await save(g.dreamId, g.scene); mark(g.dreamId, "demo");
    const col = c.strokes.some(s => s.c !== INK);
    console.log(`  ✓ ${col ? "彩笔" : "黑笔"} ${c.style.padEnd(9)} 读出构图:${g.layout ? "有" : "无"} | ${c.text.slice(0, 18)}`);
    done.sketch++;
  } catch (e) { console.log(`  ❌ ${c.text.slice(0, 14)} — ${e.message}`); }
}

// ---------- 二 · 一个梦改三次 ----------
console.log("\n【二】一个梦改三次（真的走 /revise）");
try {
  const base = db.prepare(
    "SELECT id, raw_text, style, seed FROM dreams WHERE user_id=? AND saved_at IS NOT NULL AND raw_text IS NOT NULL AND style IS NOT NULL AND series LIKE 'eval_%' ORDER BY created_at DESC LIMIT 1"
  ).get(OWNER);
  if (!base) throw new Error("找不到可以改的底图");
  const SERIES = "demo_revise_" + base.id.slice(-6);
  db.prepare("UPDATE dreams SET series=? WHERE id=?").run(SERIES, base.id);
  console.log(`  底图: ${base.raw_text.slice(0, 20)}`);
  let img = b64of(base.id);
  for (const advice of ["让画面里多出几只小鸟，天空再亮一点", "把前景加上一片开着小花的草地"]) {
    // 【必须带 dream】否则这一行没有 raw_text，会被"空原文不显示"那条规则滤掉
    const d = await post("/revise", { image: img, advice, mode: "revise", style: base.style,
      dream: base.raw_text, series: SERIES, seed: base.seed });
    await save(d.dreamId, d.scene); img = d.image;
    console.log(`  ✓ 改动：${advice.slice(0, 16)}`);
    done.revise++;
  }
} catch (e) { console.log(`  ❌ ${e.message}`); }

// ---------- 三 · 噩梦 → 解法蜕变（对话是编的）----------
console.log("\n【三】噩梦 → 解法蜕变");
for (const n of NIGHTMARES) {
  try {
    const g = await post("/generate", { dream: n.text, style: n.style });
    console.log(`  噩梦出图 darkness=${g.darkness} nm=${g.useNightmareStyle} | ${n.text.slice(0, 16)}`);
    const SERIES = "demo_morph_" + g.dreamId.slice(-6);
    db.prepare("UPDATE dreams SET series=? WHERE id=?").run(SERIES, g.dreamId);
    const d = await post("/revise", { image: g.image, advice: n.edit, mode: "resolve",
      dream: n.text, style: n.style, series: SERIES, morphFromId: g.dreamId,
      turnsUsed: n.rounds, imgRound: 1, intensity: 0.8, priorEdits: [],
      chat: n.chat, chatRounds: n.rounds });
    await save(d.dreamId, d.scene);
    console.log(`  ✓ 解法图 ${d.resolveTier} · 对话 ${n.chat.length} 条已入库`);
    done.morph++;
  } catch (e) { console.log(`  ❌ ${n.text.slice(0, 14)} — ${e.message}`); }
}

// ---------- 复盘：特性覆盖前后对比 ----------
const rows = db.prepare(
  "SELECT * FROM dreams WHERE user_id=? AND saved_at IS NOT NULL AND raw_text IS NOT NULL AND length(trim(raw_text))>0"
).all(OWNER);
const n = (f) => rows.filter(f).length;
const seriesOf = new Map(); rows.forEach(r => r.series && seriesOf.set(r.series, (seriesOf.get(r.series) || 0) + 1));
console.log(`\n结果：草图 ${done.sketch} · 改图 ${done.revise} · 蜕变 ${done.morph}`);
console.log(`画廊显示 ${rows.length} 条`);
console.log(`  草图构图 ${n(r => r.sketch_json)} | 彩笔 ${n(r => r.has_colour === 1)} | 蜕变 ${n(r => r.morph_from_id)} | 有对话 ${n(r => r.chat_json && r.chat_json.length > 2)} | 多张的系列 ${[...seriesOf.values()].filter(v => v > 1).length}`);
console.log(`（这一批的 series 都以 demo_ 开头）`);
