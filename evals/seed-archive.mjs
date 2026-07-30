// 把固定评测集补进用户的画廊，并把日期摊开到 2/28 – 7/30。
//   node --env-file=config.env evals/seed-archive.mjs
//
// 【为什么要造假日期】反思页的情绪色带、时间线、"反复出现的意象"都建立在
// 时间跨度上。所有梦都挤在同一天的话，那几块根本看不出是什么样子。
// 这是给装置做展示用的种子数据，不是真实记录 —— 所以：
//   一、【只碰自己造的行】series 一律带 eval_ 前缀，随时能找出来、能删干净；
//   二、【绝不动用户自己的梦】哪怕文本和固定集撞了也不碰（他那条年夜饭是自己画过草图的）；
//   三、日期是写死的，不用随机 —— 重跑一次结果一样，看得出哪天该有几个梦。
import { DREAMS, SKETCHES } from "./dreams.js";
import { DatabaseSync } from "node:sqlite";

const BASE = process.env.EVAL_BASE || "http://localhost:3000";
const OWNER = process.argv[2] || "guest_ms63w4zurjcvaw4w7j";
const DB = process.env.DB_PATH || "data/dreamscope.db";
const H = { "Content-Type": "application/json", "X-Guest-Id": OWNER };

// 2月28日 → 7月30日。写死，不随机。时间偏向深夜/清早 —— 记梦本来就是那个时候。
// 【2月30日不存在】用户说的 2.30 按 2/28 处理。
const DATES = [
  "2026-02-28T07:20", "2026-03-08T23:41", "2026-03-19T06:55", "2026-04-02T01:12",
  "2026-04-14T07:38", "2026-04-27T23:05", "2026-05-09T06:20", "2026-05-21T02:47",
  "2026-06-03T07:05", "2026-06-16T23:58", "2026-06-28T06:33", "2026-07-11T01:26",
  "2026-07-22T07:49",
];

const db = new DatabaseSync(DB);
const mine = new Set(db.prepare(
  "SELECT raw_text FROM dreams WHERE user_id = ? AND raw_text IS NOT NULL AND (series IS NULL OR series NOT LIKE 'eval_%')"
).all(OWNER).map(r => r.raw_text));
const seeded = new Map(db.prepare(
  "SELECT raw_text, id FROM dreams WHERE user_id = ? AND series LIKE 'eval_%'"
).all(OWNER).map(r => [r.raw_text, r.id]));
const inEval = new Map(db.prepare(
  "SELECT raw_text, id, MAX(created_at) c FROM dreams WHERE user_id LIKE 'guest_eval%' AND raw_text IS NOT NULL GROUP BY raw_text"
).all().map(r => [r.raw_text, r.id]));

const post = async (p, b, ms = 300000) => {
  const r = await fetch(BASE + p, { method: "POST", headers: H, body: JSON.stringify(b), signal: AbortSignal.timeout(ms) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || ("HTTP " + r.status));
  return d;
};

console.log(`补齐固定集 → ${OWNER}\n`);
const ids = [];         // 最终要摊日期的那些行
for (const x of DREAMS) {
  // 【顺序要紧】先看有没有已经补过的种子行。
  // 反过来写的话，"用户自己也做过同一个梦"会让脚本直接跳过，
  // 于是那条已经补进去的种子行拿不到日期，孤零零停在今天。
  if (seeded.has(x.text)) { ids.push(seeded.get(x.text)); console.log(`  ${x.id} 已经补过，沿用`); continue; }
  // 用户自己做过同一个梦：不碰他的行，也不再补一条（不制造重复）
  if (mine.has(x.text)) { console.log(`  ${x.id} 跳过 —— 你自己已经有这个梦了`); continue; }

  const reuse = inEval.get(x.text);
  if (reuse) {   // 评测账号里已有同一个 prompt 的成图：搬过来，不重出
    db.prepare("UPDATE dreams SET user_id = ?, saved_at = COALESCE(saved_at, created_at), series = ? WHERE id = ?")
      .run(OWNER, "eval_" + reuse.slice(-8), reuse);
    ids.push(reuse); console.log(`  ${x.id} 从评测账号搬过来（省一次出图）`);
    continue;
  }
  try {
    const g = await post("/generate", { dream: x.text, style: x.style, sketch: x.sketch || null });
    await post(`/gallery/${g.dreamId}/save`, { scene: g.scene || "" });
    db.prepare("UPDATE dreams SET series = ? WHERE id = ?").run("eval_" + g.dreamId.slice(-8), g.dreamId);
    ids.push(g.dreamId);
    console.log(`  ${x.id} 新生成 ✓ ${x.style} darkness=${g.darkness}`);
  } catch (e) { console.log(`  ${x.id} ❌ ${e.message}`); }
}

// ---- 摊日期：只动上面收集到的那些行 ----
console.log(`\n摊开日期（${ids.length} 条，2/28 → 7/30）：`);
const upd = db.prepare("UPDATE dreams SET created_at = ?, saved_at = ? WHERE id = ? AND user_id = ? AND series LIKE 'eval_%'");
ids.forEach((id, i) => {
  const iso = DATES[Math.min(i, DATES.length - 1)];
  const t = new Date(iso + ":00+08:00").getTime();
  const n = upd.run(t, t, id, OWNER).changes;
  const row = db.prepare("SELECT substr(raw_text,1,24) t FROM dreams WHERE id = ?").get(id);
  console.log(`  ${iso}  ${n ? "✓" : "✗未改"}  ${row?.t || id}`);
});

const span = db.prepare(
  "SELECT MIN(created_at) a, MAX(created_at) b, COUNT(*) n FROM dreams WHERE user_id = ? AND saved_at IS NOT NULL"
).get(OWNER);
console.log(`\n你的收藏共 ${span.n} 条，跨度 ${new Date(span.a).toISOString().slice(0, 10)} → ${new Date(span.b).toISOString().slice(0, 10)}`);
console.log(`（种子数据的 series 都以 eval_ 开头，想撤销就按这个前缀删）`);
