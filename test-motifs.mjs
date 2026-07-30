// cleanMotifs 纯函数测试 —— 不发任何网络请求。
//   node --env-file=config.env test-motifs.mjs
//
// 为什么单独一个文件：飘散元素这一层唯一的硬要求是【不许出现通用装饰】，
// 而那是一条能穷举的规则。留给出图评测去看就太贵也太晚了。
import { cleanMotifs, USES_MOTIFS, buildScenePrompt, STYLES } from "./server.js";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✅ " + m); } else { fail++; console.log("  ❌ " + m); } };
const ent = (...names) => ({ entities: names.map(n => ({ name: n, kind: "object" })), setting: "a room" });

console.log("\n=== 通用装饰必须被丢掉（用户原话：come out of nowhere）===");
for (const g of ["sparkles", "stars", "flowers", "leaves", "hearts", "bubbles", "glitter",
                 "petals", "swirls", "squiggles", "clouds", "dots", "orbs", "decorations"]) {
  ok(!cleanMotifs([g], null).includes(g), `丢掉「${g}」`);
}
ok(cleanMotifs(["Sparkles", "STARS", "  flowers  "], null).length === 0, "大小写和空格都拦得住");
ok(cleanMotifs(["tiny sparkles", "a star", "the leaves", "small flowers"], null).length === 0,
  "带 a/an/the/tiny/small 前缀的通用装饰也拦得住");

console.log("\n=== 梦里真有的东西要留下 ===");
{
  const m = cleanMotifs(["curls of steam", "chopsticks", "grains of rice"], null);
  ok(m.length === 3, `年夜饭那三个都留下  实际 ${JSON.stringify(m)}`);
  ok(m[0] === "curls of steam", "保持原顺序与原词");
}
ok(cleanMotifs(["shells", "drops of spray"], null).length === 2, "海边：shells / drops of spray 留下");
ok(cleanMotifs(["footprints", "door handles"], null).length === 2, "追逐：footprints / door handles 留下");
ok(cleanMotifs(["小猫", "毛线球"], null).length === 2, "中文词也留下（entities 保留原语言）");

console.log("\n=== 边界 ===");
ok(cleanMotifs(null, null).length === 0, "null 不炸");
ok(cleanMotifs("not an array", null).length === 0, "字符串不炸");
ok(cleanMotifs([null, undefined, "", 42, {}], null).length === 0, "垃圾值全滤掉");
ok(cleanMotifs(["a very long phrase describing something quite elaborate"], null).length === 0,
  "超过三个词的不算「一个小记号」");
ok(cleanMotifs(["shells", "shells", "Shells"], null).length === 1, "去重（含大小写）");
ok(cleanMotifs(["a", "b", "c", "d", "e", "f", "g", "h"], null).length === 6, "最多 6 个");
ok(cleanMotifs(["chopsticks", "chopsticks", "sparkles"], null).length === 1, "重复+通用混在一起也对");

console.log("\n=== 兜底：全被丢光时从 entities 取，【绝不回落到硬编码的花】===");
{
  const m = cleanMotifs(["sparkles", "stars"], ent("小猫", "毛线球"));
  ok(m.length === 2 && m.includes("小猫"), `模型只给了装饰 → 用 entities  实际 ${JSON.stringify(m)}`);
}
{
  const m = cleanMotifs(["sparkles"], { entities: [], setting: "unclear" });
  ok(m.length === 0, "既没有可用的也没有 entities → 返回空，不塞任何东西进去");
}
{
  const m = cleanMotifs(["chopsticks", "curls of steam"], ent("桌子"));
  ok(m.length === 2 && !m.includes("桌子"), "已经有 2 个了就不再动 entities");
}

console.log("\n=== 只有 doodle 有这一层 ===");
ok(USES_MOTIFS.has("doodle"), "doodle 有");
ok(!USES_MOTIFS.has("geometric") && !USES_MOTIFS.has("softfocus"), "几何/柔焦没有");
{
  const g = buildScenePrompt("a scene", STYLES.geometric, 0, "", "geometric", null, ["shells"]);
  ok(!/Drifting marks/.test(g), "几何风格的 prompt 里不出现 Drifting marks（就算传了也不用）");
  const d = buildScenePrompt("a scene", STYLES.doodle, 0, "", "doodle", null, ["shells", "drops of spray"]);
  ok(/Drifting marks: shells, drops of spray\./.test(d), "doodle 的 prompt 里按原样列出");
  ok(/ONLY these/.test(d), "并且写明只许用这些");
  const e = buildScenePrompt("a scene", STYLES.doodle, 0, "", "doodle", null, []);
  ok(/take them from the scene itself/.test(e), "一个都没有时改口「从场景里自己挑」");
  ok(!/leaves|sparkles|flowers/i.test(e.split("Drifting marks")[1] || ""), "空的时候也不提任何具体装饰");
}

console.log("\n=== 画风层不许再含具体物件（STYLES 自己的规矩）===");
for (const w of ["sparkle", "flower", "leaves", "droplet", "heart"]) {
  ok(!new RegExp(`\\b${w}`, "i").test(STYLES.doodle.split("Avoid")[0]),
    `doodle 画风的正面描述里不再出现「${w}」`);
}

console.log(`\n===== 飘散元素：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
