// 同一个固定评测集（15 个梦，一个都不减），两种跑法：
//
// 【快速模式】--no-image —— UI 改造期间用这个
//   只跑到 buildScenePrompt 为止，不出图。看的是判定有没有走位：
//   valence / intensity / setting / entities / darkness / useNightmareStyle / offerChatGuide
//   node --env-file=config.env evals/run.mjs --no-image <改了什么>
//
// 【完整模式】（改了 prompt 或风格才用）—— 出图 + 联系表
//   node --env-file=config.env evals/run.mjs <改了什么>
//   例：node --env-file=config.env evals/run.mjs baseline-before-storage
//
// 两种模式的结果文件【分开命名】（fast-* / eval-*），各自跟自己那条线 diff——
// 否则一次不出图的快速跑会顶掉完整基线，而它没有 critique 一栏，下次完整跑会凭空多出一堆假变化。
// 快速模式第一次跑、还没有 fast-* 时，退回去和最近一次 eval-* 比（要比的 7 个字段两边都有）。
//
// 【不判断图好不好】——图由人看。脚本只负责把该比的摆在一起。
import { writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { DREAMS, SKETCHES, SEED, IMAGE_SIZE } from "./dreams.js";
import { loadScaled, savePNG, drawText, fillRect, blit } from "./imglib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "results");
const SHOTS = join(OUT, "shots");
mkdirSync(SHOTS, { recursive: true });

const argv = process.argv.slice(2);
const FAST = argv.includes("--no-image");
// 快速模式全是文字调用，可以并发；完整模式【绝不并发】——出图会互相抢同一条代理，
// 实测把一次出图从 41 秒拖到 115 秒（见 CLAUDE.md）。
const JOBS = FAST ? Math.max(1, Number((argv.find(a => a.startsWith("--jobs=")) || "").slice(7)) || 4) : 1;
const label = (argv.find(a => !a.startsWith("--")) || "unlabeled").replace(/[^a-zA-Z0-9._-]/g, "-");
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
const BASE = process.env.EVAL_BASE || "http://localhost:3000";
const PREFIX = FAST ? "fast-" : "eval-";
const runName = `${PREFIX}${stamp}-${label}`;

// ---------- 跑 ----------
console.log(FAST
  ? `评测集 15 个梦 · 【快速模式：不出图】 · 并发=${JOBS} · 标签=${label}`
  : `评测集 15 个梦 · seed=${SEED} · 尺寸=${IMAGE_SIZE} · 标签=${label}`);
console.log(`服务端：${BASE}\n`);

const tRun = Date.now();

async function runOne(d) {
  const body = { dream: d.text, style: d.style, seed: SEED };
  if (FAST) body.noImage = true;
  if (d.sketch) body.sketch = SKETCHES[d.sketch]();   // 草图仍然照跑：它在 buildScenePrompt 上游
  const t0 = Date.now();
  let r, g;
  try {
    r = await fetch(BASE + "/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    g = await r.json();
  } catch (e) { g = { error: e.message }; r = { ok: false }; }

  if (!r.ok || g.error) {
    console.log(`${d.id} ${d.group.padEnd(3)} ${d.style.padEnd(10)} ❌ ${g.error}`);
    return { id: d.id, group: d.group, style: d.style, error: String(g.error || "HTTP " + r.status) };
  }

  const row = {
    id: d.id, group: d.group, style: d.style, sketch: d.sketch || null,
    valence: g.valence, intensity: g.intensity,
    setting: g.setting || "", entities: (g.entities || []).map(e => e.name),
    darkness: g.darkness, useNightmareStyle: g.useNightmareStyle,
    offerChatGuide: g.offerChatGuide,
    critique: g.reflection ? (g.reflection.redone ? "redone" : (g.reflection.pass ? "pass" : "kept")) : null,
    critiqueMissing: g.reflection?.missing || [],
    language: g.language, tags: g.tags || [], layout: g.layout || "",
    seconds: Math.round((Date.now() - t0) / 1000),
  };

  if (!FAST) {
    // 按实际字节定扩展名：供应商返回的是 JPEG，早期版本一律贴 .png，
    // 存储层按扩展名分派就会踩到。这里只看 base64 的头几个字符。
    const b64 = g.image.split(",")[1];
    const ext = b64.startsWith("iVBORw0KGgo") ? "png" : b64.startsWith("R0lGOD") ? "gif"
              : b64.startsWith("UklGR") ? "webp" : "jpg";
    writeFileSync(join(SHOTS, `${runName}-${d.id}.${ext}`), Buffer.from(b64, "base64"));
    row.shot = `shots/${runName}-${d.id}.${ext}`;
  } else {
    row.scene = g.scene || "";        // 只入 JSON 不上表：走位了要能立刻看见模型到底写了什么
    row.prompt = g.prompt || "";
  }

  console.log(`${d.id} ${d.group.padEnd(3)} ${d.style.padEnd(10)} v=${String(row.valence).padStart(5)} i=${String(row.intensity).padStart(4)} dark=${String(row.darkness).padStart(4)} nm=${String(row.useNightmareStyle).padEnd(5)} chat=${String(row.offerChatGuide).padEnd(5)}` +
    (FAST ? "" : ` crit=${String(row.critique).padEnd(6)}`) + ` ${row.seconds}s`);
  return row;
}

// 并发池；结果按 DREAMS 原顺序归位，输出表和 diff 与串行跑完全一致
const rows = new Array(DREAMS.length);
{
  let next = 0;
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= DREAMS.length) return;
      rows[i] = await runOne(DREAMS[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(JOBS, DREAMS.length) }, worker));
}
const elapsed = (Date.now() - tRun) / 1000;

// ---------- (a) 结构化表 + 与上一次 diff ----------
// 快速模式没有图，就没有自检，critique 恒为 null —— 拿它去比只会比出噪音，所以不比。
const FIELDS = ["valence", "intensity", "setting", "entities", "darkness", "useNightmareStyle", "offerChatGuide"]
  .concat(FAST ? [] : ["critique"]);
const pick = (pfx) => readdirSync(OUT).filter(f => f.startsWith(pfx) && f.endsWith(".json")).sort().pop();
const prevFile = FAST ? (pick("fast-") || pick("eval-")) : pick("eval-");
const prev = prevFile ? JSON.parse(readFileSync(join(OUT, prevFile), "utf8")) : null;

const pad = (s, n) => String(s ?? "").padEnd(n).slice(0, n);
const fmt = (v) => Array.isArray(v) ? (v.join("、") || "—") : String(v ?? "—");

console.log("\n" + "=".repeat(112));
console.log(`结构化结果  ${runName}`);
console.log("=".repeat(112));
console.log(pad("#", 3) + pad("组", 5) + pad("风格", 11) + pad("valence", 8) + pad("inten", 7) + pad("dark", 6) + pad("nmStyle", 8) + pad("chat", 6) + (FAST ? "" : pad("critique", 9)) + "setting / entities");
console.log("-".repeat(112));
for (const r of rows) {
  if (r.error) { console.log(pad(r.id, 3) + pad(r.group, 5) + pad(r.style, 11) + "❌ " + r.error); continue; }
  console.log(pad(r.id, 3) + pad(r.group, 5) + pad(r.style, 11) + pad(r.valence, 8) + pad(r.intensity, 7) +
    pad(r.darkness, 6) + pad(r.useNightmareStyle, 8) + pad(r.offerChatGuide, 6) + (FAST ? "" : pad(r.critique, 9)) +
    `${r.setting || "—"}  [${fmt(r.entities)}]`);
}

let diffCount = 0;
if (prev) {
  console.log("\n" + "=".repeat(112));
  console.log(`与上一次的 diff  （上一次：${prevFile}）` +
    (FAST && prevFile.startsWith("eval-") ? "  ← 还没有 fast-* 结果，这次和完整基线比" : ""));
  console.log("=".repeat(112));
  const byId = new Map(prev.rows.map(r => [r.id, r]));
  for (const r of rows) {
    const p = byId.get(r.id);
    if (!p) { console.log(`${r.id}  【新增】`); diffCount++; continue; }
    const changed = FIELDS.filter(f => JSON.stringify(p[f]) !== JSON.stringify(r[f]));
    if (!changed.length) continue;
    diffCount += changed.length;
    console.log(`${r.id} ${r.group} ${r.style}`);
    for (const f of changed) console.log(`     ${pad(f, 18)} ${fmt(p[f])}  →  ${fmt(r[f])}`);
  }
  console.log(diffCount ? `\n共 ${diffCount} 处变化。` : "\n与上一次完全一致（所有结构化字段无变化）。");
} else {
  console.log("\n（没有上一次的结果，这一份就是基线）");
}

writeFileSync(join(OUT, runName + ".json"), JSON.stringify({
  run: runName, label, mode: FAST ? "no-image" : "full", at: new Date().toISOString(),
  seed: FAST ? null : SEED, size: FAST ? null : IMAGE_SIZE,
  comparedWith: prevFile || null, diffCount, seconds: Math.round(elapsed), rows,
}, null, 2));

// 快速模式到此为止：没有图，就没有联系表。
if (FAST) {
  const ok = rows.filter(r => !r.error).length;
  // 每个梦 3 次 gpt-4o-mini 文字调用（extractDream / extractScenes / buildScene），
  // 带草图的两个各多一次看图调用 —— 全部走 aiberm 的 gpt-4o-mini，出图一次都没有。
  const calls = ok * 3 + rows.filter(r => !r.error && r.sketch).length;
  console.log(`\n结果表：${join(OUT, runName + ".json")}`);
  console.log(`用时 ${elapsed.toFixed(0)} 秒（并发 ${JOBS}）· ${calls} 次 gpt-4o-mini 文字调用 · 0 次出图`);
  process.exit(0);
}

// ---------- (b) 联系表 ----------
const CELL = 340, LBL = 30, COLS = 5, PAD = 10, HEAD = 46;
const okRows = rows.filter(r => !r.error);
const ROWS = Math.ceil(DREAMS.length / COLS);
const W = COLS * (CELL + PAD) + PAD, H = HEAD + ROWS * (CELL + LBL + PAD) + PAD;
const sheet = Buffer.alloc(W * H * 4);
fillRect(sheet, W, H, 0, 0, W, H, [24, 24, 28]);
drawText(sheet, W, H, runName + "   seed " + SEED + "   n=" + okRows.length + "/" + DREAMS.length, PAD, 16, 2, [235, 235, 235]);

for (let i = 0; i < DREAMS.length; i++) {
  const d = DREAMS[i], r = rows.find(x => x.id === d.id);
  const cx = PAD + (i % COLS) * (CELL + PAD), cy = HEAD + Math.floor(i / COLS) * (CELL + LBL + PAD);
  if (r && !r.error) {
    try {
      const img = loadScaled(join(HERE, "results", r.shot), CELL, join(SHOTS, "_tmp.bmp"));
      blit(sheet, W, H, img.data, img.width, img.height, cx, cy);
    } catch (e) {
      fillRect(sheet, W, H, cx, cy, CELL, CELL, [60, 30, 30]);
      drawText(sheet, W, H, "decode fail", cx + 8, cy + 8, 2, [255, 180, 180]);
    }
  } else {
    fillRect(sheet, W, H, cx, cy, CELL, CELL, [60, 30, 30]);
    drawText(sheet, W, H, "failed", cx + 8, cy + 8, 2, [255, 180, 180]);
  }
  // 标签条：编号 + 风格 + 关键判定（不含梦境原文——原文在 dreams.js 里对号入座）
  fillRect(sheet, W, H, cx, cy + CELL, CELL, LBL, [40, 40, 46]);
  const nm = r && r.useNightmareStyle ? " nm" : "";
  const sk = d.sketch ? " sketch" + d.sketch.toLowerCase() : "";
  drawText(sheet, W, H, `${d.id} ${d.style}${nm}${sk}`, cx + 6, cy + CELL + 9, 2, [225, 225, 225]);
  if (r && !r.error) drawText(sheet, W, H, `d${r.darkness}`, cx + CELL - 54, cy + CELL + 9, 2, [150, 200, 255]);
}
const sheetPath = join(OUT, runName + ".png");
savePNG(sheetPath, sheet, W, H);

console.log(`\n联系表：${sheetPath}`);
console.log(`结果表：${join(OUT, runName + ".json")}`);
console.log(`用时 ${(elapsed / 60).toFixed(1)} 分钟`);
