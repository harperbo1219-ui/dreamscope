// 把 Harper 那 12 个梦真的跑出来，并【留在画廊里】给人翻。
//
//   node --env-file=config.env evals/seed-harper.mjs <guest_id>
//
// 和 evals/run.mjs 的区别：run.mjs 是回归评测，不入库、只出联系表；
// 这一个是【造一份可以逛的画廊】—— 出图 + 收藏，日期人为摊到过去两个月，
// 这样时间线、日历、成长报告、回声才有东西可显示。
//
// 【全部是编的】不是真实儿童的梦。series 前缀 harper_ 可识别，一行 SQL 就能清掉。
import { DREAMS, SERIES_PREFIX } from "./dreams-harper.js";
import { DatabaseSync } from "node:sqlite";

const BASE = process.env.EVAL_BASE || "http://localhost:3000";
const GUEST = process.argv[2];
if (!/^guest_[A-Za-z0-9_-]{6,64}$/.test(GUEST || "")) {
  console.error("用法：node --env-file=config.env evals/seed-harper.mjs <guest_id>");
  console.error("（身份串在 app 的 我 → 隐私 里，或反思页底部）");
  process.exit(1);
}

const H = { "Content-Type": "application/json", "X-Guest-Id": GUEST };
// 日期往回摊：最近的 2 天前，最早的约 9 周前 —— 让日历和频率图有分布
const daysAgo = (i) => 2 + Math.round(i * 5.4);

console.log(`Harper 12 个梦 → ${GUEST}`);
console.log(`服务端：${BASE}\n`);

const db = new DatabaseSync(process.env.DB_PATH || "data/dreamscope.db");
const t0 = Date.now();
let ok = 0, saved = 0;
for (let i = 0; i < DREAMS.length; i++) {
  const d = DREAMS[i];
  const t = Date.now();
  try {
    const r = await fetch(BASE + "/generate", { method: "POST", headers: H,
      body: JSON.stringify({ dream: d.text, style: d.style }) });
    const g = await r.json();
    if (!r.ok || g.error) throw new Error(g.error || "HTTP " + r.status);
    ok++;
    const nm = g.offerChatGuide ? "噩梦" : "平常";
    console.log(`${d.id} ${d.group.padEnd(3)} ${d.style.padEnd(10)} v=${String(g.valence).padStart(5)}` +
      ` dark=${String(g.darkness).padStart(4)} ${nm.padEnd(4)} ${Math.round((Date.now() - t) / 1000)}s` +
      `  ${(g.setting || "").slice(0, 26)}`);

    // 收藏（= 批准入库）。tags 一并存回去 —— 详情页那块 Tags 要用
    if (g.dreamId) {
      const s = await fetch(`${BASE}/gallery/${g.dreamId}/save`, { method: "POST", headers: H,
        body: JSON.stringify({ scene: g.scene || "", tags: g.tags || [] }) });
      if (s.ok) saved++;
      // 日期摊开 + 打上 series 前缀，直接改库（这是造种子数据，不是产品路径）
      const at = Date.now() - daysAgo(DREAMS.length - 1 - i) * 86400000;
      db.prepare("UPDATE dreams SET created_at=?, saved_at=?, series=? WHERE id=?")
        .run(at, at, SERIES_PREFIX + d.id, g.dreamId);
    }
  } catch (e) {
    console.log(`${d.id} ${d.group.padEnd(3)} ❌ ${e.message}`);
  }
}
console.log(`\n出图 ${ok}/${DREAMS.length} · 入库 ${saved} · 用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
db.close();
console.log(`清掉：DELETE FROM dreams WHERE series LIKE '${SERIES_PREFIX}%'（记得同时删图片文件）`);
