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
  save(nightmare, `${c.key}-0nightmare`);

  for (const t of TIERS) {
    try {
      const d = await post("/revise", {
        image: "data:image/jpeg;base64," + nightmare, advice: c.edit, mode: "resolve",
        seed: SEED, turnsUsed: t.turns, imgRound: t.round, intensity: 0.8, priorEdits: [],
      });
      const b64 = d.image.split(",")[1];
      save(b64, `${c.key}-${t.key}`);
      rows.push({ case: c.key, tier: t.key, got: d.resolveTier, w: d.resolveWarmth });
      console.log(`  ${c.key} × ${t.key.padEnd(8)} → 实际档位 ${d.resolveTier} (w=${d.resolveWarmth})`);
    } catch (e) { console.log(`  ${c.key} × ${t.key}: ❌ ${e.message}`); rows.push({ case: c.key, tier: t.key, error: e.message }); }
  }
}

// ---- 联系表：每行 = 一个噩梦，第一列是原噩梦，后三列是三档 ----
const CELL = 300, LBL = 26, PAD = 8, HEAD = 42;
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
    drawText(sheet, W, H, `${c.key} ${name === "0nightmare" ? "nightmare" : name}`, cx + 6, cy + CELL + 7, 2, [225, 225, 225]);
  });
});
const sheetPath = join(OUT, runName + ".png");
savePNG(sheetPath, sheet, W, H);
writeFileSync(join(OUT, runName + ".json"), JSON.stringify({ run: runName, seed: SEED, cases: CASES, rows }, null, 2));

console.log(`\n联系表：${sheetPath}`);
console.log(`\n看图时问自己三个问题（脚本不替你判断）：`);
console.log(`  1. 一眼看得出【危险已经过去了】吗？火灭了吗？`);
console.log(`  2. 救援者/化解物是不是被画成了大块黑影？`);
console.log(`  3. 横着看，三档的暖度是不是真的在递进？`);
