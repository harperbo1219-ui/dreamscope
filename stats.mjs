// 埋点汇总：node stats.mjs
// 读 metrics.jsonl（每梦一行），输出装置的核心指标——有了基线，改进才可证明。
import { readFileSync } from "fs";

let lines;
try {
  lines = readFileSync("metrics.jsonl", "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
} catch {
  console.log("还没有数据：先去 localhost:3000 生成并收藏几个梦，metrics.jsonl 会自动出现。");
  process.exit(0);
}

const n = lines.length;
const approved = lines.filter(r => r.outcome === "approved");
const abandoned = lines.filter(r => r.outcome === "abandoned");
const nightmares = lines.filter(r => r.nightmare);
const avg = (arr, f) => arr.length ? (arr.reduce((s, r) => s + f(r), 0) / arr.length).toFixed(1) : "-";
const pct = (a, b) => b ? Math.round(a / b * 100) + "%" : "-";
const count = (arr, f) => arr.reduce((m, r) => { const k = f(r) ?? "(无)"; m[k] = (m[k] || 0) + 1; return m; }, {});

console.log(`\n===== DreamScope 埋点汇总（共 ${n} 个梦）=====\n`);
console.log(`批准率:        ${pct(approved.length, n)}   （批准 ${approved.length} / 放弃 ${abandoned.length}）`);
console.log(`噩梦占比:      ${pct(nightmares.length, n)}`);
console.log(`用了草图:      ${pct(lines.filter(r => r.sketch).length, n)}`);
console.log(`平均修订次数:  ${avg(lines, r => r.revises)}`);
console.log(`到结局的平均秒数（仅批准）: ${avg(approved, r => r.seconds)}s`);
console.log(`\n--- 噩梦对话（${nightmares.length} 个）---`);
console.log(`平均对话轮数:  ${avg(nightmares, r => r.rounds)}`);
console.log(`达成方式分布:  ${JSON.stringify(count(nightmares, r => r.via))}`);
console.log(`\n--- 自检 Reflection ---`);
console.log(`结果分布:      ${JSON.stringify(count(lines, r => r.reflect))}`);
console.log(`\n--- 附加体验 ---`);
console.log(`点过动画:      ${pct(lines.filter(r => r.anim).length, n)}`);
console.log(`看过蜕变:      ${pct(lines.filter(r => r.morph).length, n)}`);
console.log(`风格分布:      ${JSON.stringify(count(lines, r => r.style))}\n`);
