// doodle 专项评测：只跑固定集里那 5 个 doodle 的梦，和旧基线并排放。
//   node --env-file=config.env evals/doodle.mjs <改了什么>
//
// 为什么单独一个：run.mjs 跑全部 15 个梦、三种风格混在一起，改 doodle 时
// 有 10 个格子是噪音，而且要等三倍的时间。这里只留 doodle，一次 5 张。
//
// 左列 = 旧 prompt 的存档（eval-20260728-baseline-before-storage），右列 = 现在。
// 【同一个梦、同一个 seed、同一个尺寸】，变量只剩 prompt 本身。
//
// 度量只测这次明确要求的两件事（其余交给眼睛）：
//   ink%   —— 墨迹占比：太高就是糊成一片，太低就是空得没东西
//   paper% —— 接近纸底的像素占比，直接对着「图与图之间要留白」
//   dots   —— 背景点阵残留：把图缩成 64×64 看高频网格能量，点阵会明显偏高
import { writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { DREAMS, SEED, IMAGE_SIZE } from "./dreams.js";
import { loadScaled, savePNG, drawText, fillRect, blit } from "./imglib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "results"); const SHOTS = join(OUT, "shots");
mkdirSync(SHOTS, { recursive: true });
const label = (process.argv[2] || "unlabeled").replace(/[^a-zA-Z0-9._-]/g, "-");
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
const BASE = process.env.EVAL_BASE || "http://localhost:3000";
const runName = `doodle-${stamp}-${label}`;
const GUEST = "guest_evaldoodle1";
const OLD = "eval-20260728-baseline-before-storage";   // 旧 prompt 的存档前缀

const CASES = DREAMS.filter(d => d.style === "doodle");

// ---- 度量 ----
// 墨迹 = 明显比纸底暗的像素。纸底不是纯白（off-white ~233），所以阈值取相对值。
function stats(path, tmp) {
  const img = loadScaled(path, 256, tmp);
  const d = img.data; const lum = [];
  for (let i = 0; i < d.length; i += 4) lum.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
  const sorted = [...lum].sort((a, b) => a - b);
  const paperLum = sorted[Math.floor(sorted.length * 0.9)];       // 第 90 百分位 ≈ 纸底亮度
  let ink = 0, paper = 0;
  for (const L of lum) { if (L < paperLum - 45) ink++; if (L > paperLum - 12) paper++; }
  // 点阵探测：缩到 64×64，算相邻像素的横竖差分能量。规则点阵会让高频能量显著抬高。
  const small = loadScaled(path, 64, tmp);
  const s = small.data; const W = small.width; let hf = 0, n = 0;
  const L2 = (x, y) => { const k = (y * W + x) * 4; return 0.299 * s[k] + 0.587 * s[k + 1] + 0.114 * s[k + 2]; };
  for (let y = 1; y < small.height - 1; y++) for (let x = 1; x < W - 1; x++) {
    hf += Math.abs(2 * L2(x, y) - L2(x - 1, y) - L2(x + 1, y)) + Math.abs(2 * L2(x, y) - L2(x, y - 1) - L2(x, y + 1));
    n++;
  }
  return { ink: +(ink / lum.length * 100).toFixed(1), paper: +(paper / lum.length * 100).toFixed(1), hf: +(hf / n).toFixed(1) };
}

const post = async (p, b, ms = 240000) => {
  const r = await fetch(BASE + p, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Guest-Id": GUEST },
    body: JSON.stringify(b), signal: AbortSignal.timeout(ms) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || ("HTTP " + r.status));
  return d;
};
const extOf = (b64) => b64.startsWith("iVBORw0KGgo") ? "png" : b64.startsWith("UklGR") ? "webp" : "jpg";
const save = (b64, name) => { const f = join(SHOTS, `${runName}-${name}.${extOf(b64)}`);
  writeFileSync(f, Buffer.from(b64, "base64")); return f; };
const findShot = (prefix) => { const h = readdirSync(SHOTS).find(f => f.startsWith(prefix)); return h ? join(SHOTS, h) : null; };

console.log(`doodle 专项 · ${CASES.length} 个梦 · seed=${SEED} · ${IMAGE_SIZE} · 标签=${label}\n`);
const rows = [];
for (const c of CASES) {
  // 旧基线的同一格，用来并排
  const oldPath = findShot(`${OLD}-${c.id}.`);
  const oldSt = oldPath ? stats(oldPath, join(SHOTS, "_d.bmp")) : null;
  try {
    const g = await post("/generate", { dream: c.text, style: "doodle", seed: SEED, sketch: c.sketch || null });
    const b64 = g.image.split(",")[1];
    const f = save(b64, c.id);
    const st = stats(f, join(SHOTS, "_d.bmp"));
    rows.push({ id: c.id, group: c.group, darkness: g.darkness, nm: g.useNightmareStyle, ...st, old: oldSt, image: b64 });
    const cmp = oldSt ? `   (旧: 墨${oldSt.ink}% 纸${oldSt.paper}% 高频${oldSt.hf})` : "   (旧基线缺这一格)";
    console.log(`  ${c.id} ${c.group.padEnd(3)} darkness=${String(g.darkness).padEnd(4)} 墨${String(st.ink).padStart(5)}% 纸${String(st.paper).padStart(5)}% 高频${String(st.hf).padStart(5)}${cmp}`);
  } catch (e) {
    console.log(`  ${c.id} ${c.group}: ❌ ${e.message}`);
    rows.push({ id: c.id, group: c.group, error: e.message, old: oldSt });
  }
}

// ---- 解法图：拿最暗的那张噩梦走一次 resolve，验「乱线理顺」那条 ----
const darkest = rows.filter(r => r.image && r.darkness > 0.5).sort((a, b) => b.darkness - a.darkness)[0];
let resolved = null;
if (darkest) {
  console.log(`\n解法图：拿 ${darkest.id}（darkness=${darkest.darkness}）走一次 resolve，看乱线有没有被理顺`);
  try {
    const d = await post("/revise", {
      image: "data:image/jpeg;base64," + darkest.image, mode: "resolve", seed: SEED,
      advice: "有人走过来陪着我，天亮了，那些追着我的东西散开了",
      turnsUsed: 5, imgRound: 3, intensity: 0.8, priorEdits: [],
    });
    const b64 = d.image.split(",")[1];
    const f = save(b64, `${darkest.id}-resolved`);
    const st = stats(f, join(SHOTS, "_d.bmp"));
    resolved = { id: darkest.id, tier: d.resolveTier, ...st };
    console.log(`  ${darkest.id} → resolved(${d.resolveTier})  墨${st.ink}% 纸${st.paper}% 高频${st.hf}` +
      `   ← 墨迹应下降、纸底应上升（线松开、留白回来）`);
  } catch (e) { console.log(`  ❌ ${e.message}`); }
}

// ---- 联系表：每行一个梦，左=旧 prompt，右=新 prompt ----
const CELL = 320, LBL = 36, PAD = 8, HEAD = 44;
const nRow = CASES.length + (resolved ? 1 : 0);
const W = 2 * (CELL + PAD) + PAD, H = HEAD + nRow * (CELL + LBL + PAD) + PAD;
const sheet = Buffer.alloc(W * H * 4);
fillRect(sheet, W, H, 0, 0, W, H, [24, 24, 28]);
drawText(sheet, W, H, `${runName}   seed ${SEED}   LEFT = old prompt (0728)   RIGHT = new`, PAD, 14, 2, [235, 235, 235]);
const cell = (path, st, title, cx, cy) => {
  if (path) {
    try { const img = loadScaled(path, CELL, join(SHOTS, "_t.bmp")); blit(sheet, W, H, img.data, img.width, img.height, cx, cy); }
    catch { fillRect(sheet, W, H, cx, cy, CELL, CELL, [60, 30, 30]); }
  } else { fillRect(sheet, W, H, cx, cy, CELL, CELL, [45, 45, 52]);
    drawText(sheet, W, H, "n/a", cx + 8, cy + 8, 2, [150, 150, 150]); }
  fillRect(sheet, W, H, cx, cy + CELL, CELL, LBL, [40, 40, 46]);
  drawText(sheet, W, H, title, cx + 6, cy + CELL + 4, 2, [225, 225, 225]);
  if (st) drawText(sheet, W, H, `ink${st.ink}% paper${st.paper}% hf${st.hf}`, cx + 6, cy + CELL + 22, 1, [150, 200, 255]);
};
CASES.forEach((c, r) => {
  const cy = HEAD + r * (CELL + LBL + PAD);
  const row = rows.find(x => x.id === c.id);
  cell(findShot(`${OLD}-${c.id}.`), row?.old, `${c.id} ${c.group} OLD`, PAD, cy);
  cell(findShot(`${runName}-${c.id}.`), row?.ink != null ? row : null,
    `${c.id} ${c.group} NEW d=${row?.darkness ?? "?"}`, PAD + CELL + PAD, cy);
});
if (resolved) {
  const cy = HEAD + CASES.length * (CELL + LBL + PAD);
  const src = rows.find(x => x.id === resolved.id);
  cell(findShot(`${runName}-${resolved.id}.`), src, `${resolved.id} NIGHTMARE (new)`, PAD, cy);
  cell(findShot(`${runName}-${resolved.id}-resolved.`), resolved, `${resolved.id} RESOLVED ${resolved.tier}`, PAD + CELL + PAD, cy);
}
const sheetPath = join(OUT, runName + ".png");
savePNG(sheetPath, sheet, W, H);
writeFileSync(join(OUT, runName + ".json"), JSON.stringify(
  { run: runName, seed: SEED, rows: rows.map(({ image, ...r }) => r), resolved }, null, 2));

console.log(`\n联系表：${sheetPath}`);
console.log(`\n========== 旧 → 新 ==========`);
for (const r of rows) {
  if (!r.old || r.ink == null) continue;
  const d = (a, b) => ((b - a > 0 ? "+" : "") + (b - a).toFixed(1));
  console.log(`${r.id} ${r.group.padEnd(3)} 墨 ${String(r.old.ink).padStart(5)}% → ${String(r.ink).padStart(5)}% (${d(r.old.ink, r.ink)})` +
    `   纸 ${String(r.old.paper).padStart(5)}% → ${String(r.paper).padStart(5)}% (${d(r.old.paper, r.paper)})` +
    `   高频 ${String(r.old.hf).padStart(5)} → ${String(r.hf).padStart(5)} (${d(r.old.hf, r.hf)})`);
}
console.log(`\n读法：纸% 上升 = 留白回来了；高频下降 = 背景点阵没了；墨% 别太低（<8% 就是空得没画完）`);
