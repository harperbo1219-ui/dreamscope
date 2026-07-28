// 3×3 网格：三个梦 × 三种风格，固定 seed、强制风格（不随机）。
//   node --env-file=config.env grid33.mjs before   → 存到 /tmp/grid_before_*.png
//   node --env-file=config.env grid33.mjs after    → 存到 /tmp/grid_after_*.png
// 三个梦分别对应 darkness 的三档，便于看 geometric×dark 是否还是纯黑。
import { writeFileSync } from "fs";

const tag = process.argv[2] || "before";
const BASE = (process.env.IMAGE_BASE_URL || "").replace(/\/$/, "");
const KEY = process.env.IMAGE_API_KEY;
const MODEL = process.env.IMAGE_MODEL;
const SIZE = process.env.IMAGE_SIZE || "1920x1920";

const DREAMS = [
  { key: "warm", dream: "我梦见在开满花的草地上打滚，阳光很暖" },
  { key: "mild", dream: "我梦见考试迟到了，怎么赶都赶不上" },
  { key: "dark", dream: "我梦见森林里一个黑影一直追我" },
];
const STYLES = ["geometric", "doodle", "softfocus"];
const SEED = 20260727;

for (const d of DREAMS) {
  for (const style of STYLES) {
    const r = await fetch("http://localhost:3000/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dream: d.dream, style, seed: SEED }),
    });
    const g = await r.json();
    if (!r.ok) { console.log(`❌ ${d.key}×${style}: ${g.error}`); continue; }
    const f = `/tmp/grid_${tag}_${d.key}_${style}.png`;
    writeFileSync(f, Buffer.from(g.image.split(",")[1], "base64"));
    console.log(`✅ ${d.key}×${style}  darkness=${g.darkness}  → ${f}`);
  }
}
console.log("网格完成。");
