// 解法图专用评测：3 个噩梦 × 3 个档位 = 9 张，拼成一张联系表。
//   node --env-file=config.env evals/resolve.mjs <改了什么>
//
// 为什么单独一个：evals/run.mjs 只覆盖 /generate（梦 → 底图），
// 而「噩梦 → 解法」走的是 /revise，问题也完全不同 ——
// 那边问「画得像不像这个梦」，这边问【一眼看得出危险已经过去了吗】。
//
// 每一行是同一张噩梦图走三个档位，所以横着看就是「投入越多走多暖」，
// 竖着看就是「不同的梦解得像不像」。
// 【不自动判断好不好】图由人看，脚本只负责把该比的摆在一起。
import { writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { loadScaled, savePNG, drawText, fillRect, blit } from "./imglib.mjs";

// 「杜绝大块暗色和亮红」这句话必须变成数字 —— 肉眼判断"够不够暖"不可复现。
// 三个指标都直接对着用户提的那两条要求：
//   dark% = 接近黑的像素占比（明度 < 60/255）
//   red%  = 刺目红的像素占比（红明显压过绿蓝，且够饱和）
//   亮度  = 平均明度，越高越通透
function stats(path, tmp) {
  const img = loadScaled(path, 256, tmp);
  const d = img.data; let dark = 0, red = 0, sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    sum += lum; n++;
    if (lum < 60) dark++;
    if (r > 110 && r - Math.max(g, b) > 55) red++;
  }
  return { dark: +(dark / n * 100).toFixed(1), red: +(red / n * 100).toFixed(1), lum: Math.round(sum / n) };
}

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "results"); const SHOTS = join(OUT, "shots");
mkdirSync(SHOTS, { recursive: true });
const label = (process.argv[2] || "unlabeled").replace(/[^a-zA-Z0-9._-]/g, "-");
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
const BASE = process.env.EVAL_BASE || "http://localhost:3000";
const runName = `resolve-${stamp}-${label}`;
const GUEST = "guest_evalresolve1";
const SEED = 20260730;

// ---- 三个噩梦 + 用户自己说出的结局（照抄真实对话里会出现的那种句子）----
// 每一条都刻意挑了「化解物有明确颜色」的情形，正是之前失败的地方：
// 火→水（蓝）、黑影→灯（金）、封闭→门窗（光）。
const CASES = [
  { key: "fire",   dream: "我梦见家里着火了，我什么都拿不走",
    edit: "消防员带着水管赶到，水把火完全浇灭，只剩下青烟和湿漉漉的地面" },
  { key: "shadow", dream: "我梦到有大怪兽在黑暗里追我，怎么跑都跑不掉",
    edit: "三十个伙伴举着灯一起围过来，怪兽停下来变小了，黑暗被灯光推开" },
  { key: "room",   dream: "我梦见被关在一个越来越小的房间里，门不见了",
    edit: "墙上出现一扇开着的窗，风和光一起涌进来，房间重新变大" },
];
const TIERS = [
  { key: "loosen",  turns: 1, round: 1 },   // 聊得最少
  { key: "lighten", turns: 5, round: 1 },
  { key: "warm",    turns: 5, round: 3 },   // 聊满 + 改到第三次
];

const post = async (p, b, ms = 180000) => {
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

console.log(`解法图评测 · ${CASES.length} 个噩梦 × ${TIERS.length} 档 · seed=${SEED} · 标签=${label}\n`);
const rows = [];
for (const c of CASES) {
  // 先出噩梦底图（三档共用同一张，才比得出档位差别）
  let nightmare;
  const cache = join(SHOTS, `_nightmare-${c.key}-${SEED}.jpg`);
  if (existsSync(cache)) { nightmare = readFileSync(cache).toString("base64"); console.log(`${c.key}: 复用已有的噩梦底图`); }
  else {
    const g = await post("/generate", { dream: c.dream, style: "softfocus", seed: SEED });
    nightmare = g.image.split(",")[1];
    writeFileSync(cache, Buffer.from(nightmare, "base64"));
    console.log(`${c.key}: 噩梦底图 darkness=${g.darkness} nm=${g.useNightmareStyle}`);
  }
  const nf = save(nightmare, `${c.key}-0nightmare`);
  const ns = stats(nf, join(SHOTS, "_s.bmp"));
  rows.push({ case: c.key, tier: "nightmare", ...ns });
  console.log(`  ${c.key} × 原噩梦   暗${String(ns.dark).padStart(5)}%  红${String(ns.red).padStart(4)}%  亮度${String(ns.lum).padStart(3)}`);

  for (const t of TIERS) {
    try {
      const d = await post("/revise", {
        image: "data:image/jpeg;base64," + nightmare, advice: c.edit, mode: "resolve",
        seed: SEED, turnsUsed: t.turns, imgRound: t.round, intensity: 0.8, priorEdits: [],
      });
      const b64 = d.image.split(",")[1];
      const f = save(b64, `${c.key}-${t.key}`);
      const st = stats(f, join(SHOTS, "_s.bmp"));
      rows.push({ case: c.key, tier: t.key, got: d.resolveTier, w: d.resolveWarmth, ...st });
      console.log(`  ${c.key} × ${t.key.padEnd(8)} 暗${String(st.dark).padStart(5)}%  红${String(st.red).padStart(4)}%  亮度${String(st.lum).padStart(3)}`);
    } catch (e) { console.log(`  ${c.key} × ${t.key}: ❌ ${e.message}`); rows.push({ case: c.key, tier: t.key, error: e.message }); }
  }
}

// ---- 联系表：每行 = 一个噩梦，第一列是原噩梦，后三列是三档 ----
const CELL = 300, LBL = 34, PAD = 8, HEAD = 42;
const COLS = 1 + TIERS.length;
const W = COLS * (CELL + PAD) + PAD, H = HEAD + CASES.length * (CELL + LBL + PAD) + PAD;
const sheet = Buffer.alloc(W * H * 4);
fillRect(sheet, W, H, 0, 0, W, H, [24, 24, 28]);
drawText(sheet, W, H, `${runName}   seed ${SEED}   left=nightmare, then loosen/lighten/warm`, PAD, 14, 2, [235, 235, 235]);
CASES.forEach((c, r) => {
  ["0nightmare", ...TIERS.map(t => t.key)].forEach((name, col) => {
    const cx = PAD + col * (CELL + PAD), cy = HEAD + r * (CELL + LBL + PAD);
    const hit = readdirSync(SHOTS).find(f => f.startsWith(`${runName}-${c.key}-${name}.`));
    if (hit) {
      try { const img = loadScaled(join(SHOTS, hit), CELL, join(SHOTS, "_tmp.bmp"));
        blit(sheet, W, H, img.data, img.width, img.height, cx, cy); }
      catch { fillRect(sheet, W, H, cx, cy, CELL, CELL, [60, 30, 30]); }
    } else { fillRect(sheet, W, H, cx, cy, CELL, CELL, [60, 30, 30]);
      drawText(sheet, W, H, "failed", cx + 8, cy + 8, 2, [255, 180, 180]); }
    fillRect(sheet, W, H, cx, cy + CELL, CELL, LBL, [40, 40, 46]);
    const st = rows.find(x => x.case === c.key && x.tier === (name === "0nightmare" ? "nightmare" : name));
    drawText(sheet, W, H, `${c.key} ${name === "0nightmare" ? "nightmare" : name}`, cx + 6, cy + CELL + 4, 2, [225, 225, 225]);
    if (st && st.dark != null) drawText(sheet, W, H, `dark${st.dark} red${st.red} lum${st.lum}`, cx + 6, cy + CELL + 21, 1, [150, 200, 255]);
  });
});
const sheetPath = join(OUT, runName + ".png");
savePNG(sheetPath, sheet, W, H);
writeFileSync(join(OUT, runName + ".json"), JSON.stringify({ run: runName, seed: SEED, cases: CASES, rows }, null, 2));

console.log(`\n联系表：${sheetPath}`);
console.log(`\n========== 与原噩梦相比 ==========`);
for (const c of CASES) {
  const n = rows.find(x => x.case === c.key && x.tier === "nightmare");
  if (!n) continue;
  console.log(`\n${c.key}  原噩梦: 暗${n.dark}% 红${n.red}% 亮度${n.lum}`);
  for (const t of TIERS) {
    const r = rows.find(x => x.case === c.key && x.tier === t.key);
    if (!r || r.dark == null) continue;
    const ok = r.dark < 8 && r.red < 3;   // 「杜绝大块暗色和亮红」的量化判据
    console.log(`  ${t.key.padEnd(8)} 暗${String(r.dark).padStart(5)}% (${(r.dark-n.dark>0?'+':'')+(r.dark-n.dark).toFixed(1)})  红${String(r.red).padStart(4)}%  亮度${String(r.lum).padStart(3)} (${(r.lum-n.lum>0?'+':'')+(r.lum-n.lum)})  ${ok?'✅ 达标':'❌ 未达标'}`);
  }
}
console.log(`\n判据：暗像素(明度<60) < 8%  且  刺目红 < 3%`);
