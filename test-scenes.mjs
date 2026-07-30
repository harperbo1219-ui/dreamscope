// routeScenes 纯函数测试 —— 不发任何网络请求。
//   node test-scenes.mjs
//
// 分镜是【成本决策】：模型每多切一幕就是多一次出图。所以裁定必须在代码里，
// 而且必须能穷举 —— 和 routeDream / routeResolve 一个待遇。
import {
  routeScenes, cleanScene, validateForm, NIGHTMARE_VALENCE,
  SCENE_MAX_DRAWN, SCENE_MIN_CONFIDENCE, SCENE_MIN_GIST, SCENE_MAX_PROPOSED,
} from "./dream-form.js";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✅ " + m); } else { fail++; console.log("  ❌ " + m); } };
const sc = (setting, gist, valence = 0.5, intensity = 0.4) => ({ setting, gist, valence, intensity, entities: [] });
const form = (scenes, confidence = 0.9) => ({ valence: 0, intensity: 0.5, confidence, scenes });

console.log("\n=== 什么时候【不】分镜（默认就该是不分）===");
ok(!routeScenes(form([])).multi, "模型没给 scenes → 不分");
ok(!routeScenes(null).multi, "form 是 null 不炸，也不分");
ok(!routeScenes({}).multi, "空对象不炸");
ok(!routeScenes(form([sc("a forest at night", "我在树林里走")])).multi, "只有一幕 → 不分");
ok(!routeScenes(form([sc("a forest", "走在林子里"), sc("a forest", "还在林子里")])).multi,
  "连着两幕同一个地点 → 合并后只剩一幕，不分");
ok(!routeScenes(form([sc("unclear", "记不清了"), sc("unclear", "也记不清")])).multi,
  "地点都说不清 → 画不出来，不分");
ok(!routeScenes(form([sc("a beach", "短"), sc("a room", "也短")])).multi,
  `gist 短于 ${SCENE_MIN_GIST} 字 → 没说清这一幕在讲什么，不分`);
ok(!routeScenes(form([sc("a beach", "我在沙滩上捡贝壳"), sc("a room", "回到房间里坐下")], 0.3)).multi,
  `confidence < ${SCENE_MIN_CONFIDENCE} → 读不懂的梦不许分镜`);

console.log("\n=== 什么时候分镜 ===");
{
  const r = routeScenes(form([sc("a beach at dusk", "我在沙滩上捡贝壳"), sc("a small room", "回到房间里坐下来")]));
  ok(r.multi && r.drawn === 2, `两个不同地点、都说得清 → 分成 2 幕  实际 ${r.drawn}`);
  ok(r.reason === "分镜", "reason 标成「分镜」");
}
{
  const many = ["a beach", "a room", "a forest", "a train", "a rooftop"].map((s, i) => sc(s, "第" + i + "幕发生的事情"));
  const r = routeScenes(form(many));
  ok(r.drawn === SCENE_MAX_DRAWN, `提议 5 幕 → 只画 ${SCENE_MAX_DRAWN} 幕（成本闸门）实际 ${r.drawn}`);
  ok(r.proposed === 5, "proposed 如实记下模型提议了几幕（影子数据要用）");
  ok(r.scenes.length === SCENE_MAX_DRAWN, "返回的 scenes 也被截断，不是只改数字");
}
{
  // 同地点只在【相邻】时才合并：a → b → a 是真的走回去了，不该被抹掉
  const r = routeScenes(form([sc("a kitchen", "在厨房煮东西"), sc("a garden", "去院子里看花"), sc("a kitchen", "又回到厨房继续煮")]));
  ok(r.drawn === 3, `a→b→a 不合并（真的走回去了）实际 ${r.drawn}`);
  // 上一版这里写的是「又回到厨房」——5 个字，正好卡在 SCENE_MIN_GIST=6 下面，
  // 于是在合并之前就被当成"没说清"滤掉了，测出来是 2。是测试数据错，不是代码错。
  ok(routeScenes(form([sc("a kitchen", "在厨房煮东西"), sc("a garden", "去院子里看花"), sc("a kitchen", "又回到厨房")])).drawn === 2,
    "gist 差一个字就被滤掉 —— 这条边界是有意的，顺手钉住");
}

console.log("\n=== 逐幕暗度：这条是分镜最有价值的部分 ===");
{
  const r = routeScenes(form([
    sc("a dining room", "一家人围着桌子吃饭", 0.9, 0.4),
    sc("a bright garden", "在院子里晒太阳", 0.8, 0.3),
    sc("a dark corridor", "走廊尽头有人追我", -0.8, 0.9),
  ]));
  ok(r.nightmareScenes === 1, `三幕里只有一幕是噩梦  实际 ${r.nightmareScenes}`);
  ok(r.scenes[2].valence < NIGHTMARE_VALENCE, "那一幕自己的 valence 是负的");
  ok(r.scenes[0].valence > 0, "前两幕仍然是正的 —— 不会被整体压暗");
}
{
  const r = routeScenes(form([sc("a cliff", "站在悬崖边上", -0.7, 0.8), sc("a black sea", "掉进黑色的海里", -0.9, 0.9)]));
  ok(r.nightmareScenes === 2, "两幕都是噩梦时如实记 2");
}

console.log("\n=== 阈值只写一处 ===");
ok(NIGHTMARE_VALENCE === -0.3, "NIGHTMARE_VALENCE 就是 routeDream 用的那条线 (-0.3)");
{
  // 正好压在线上的一幕：< 才算，= 不算
  const r = routeScenes(form([sc("a room", "在房间里待着", NIGHTMARE_VALENCE, 0.5), sc("a street", "走到街上去", 0.5)]));
  ok(r.nightmareScenes === 0, "valence 正好等于 -0.3 → 不算噩梦（严格小于）");
}

console.log("\n=== cleanScene 清洗（分镜是独立一次调用，主表单不带 scenes）===");
{
  ok(cleanScene(null) === null && cleanScene(42) === null && cleanScene({}) === null, "垃圾值一律返回 null（整条丢弃，不留半残的幕）");
  ok(cleanScene({ setting: "a beach", gist: "x" }) === null, "缺 valence/intensity → 丢弃");
  const v = cleanScene({ setting: " a beach ", gist: " 在沙滩上 ", valence: 5, intensity: -3,
    entities: [{ name: "猫", kind: "animal", look: "", count: 1 }] });
  ok(v.setting === "a beach" && v.gist === "在沙滩上", "去掉首尾空格");
  ok(v.valence === 1 && v.intensity === 0, "超范围的数被夹回 [-1,1] / [0,1]");
  ok(v.entities.length === 1 && v.entities[0].kind === "animal", "幕内 entities 也走 cleanEntity");
  ok(cleanScene({ setting: "", gist: "g", valence: 0, intensity: 0 }).setting === "unclear", "空 setting → unclear");
  const many = cleanScene({ setting: "s", gist: "g", valence: 0, intensity: 0,
    entities: Array.from({ length: 9 }, (_, i) => ({ name: "e" + i, kind: "object", look: "", count: 1 })) });
  ok(many.entities.length === 3, "幕内 entities 最多 3 个");
}

console.log("\n=== 主表单【不再】带 scenes —— 这是修回来的那个 bug ===");
{
  const base = { valence: 0, intensity: 0.5, mood: "calm", setting: "a room", entities: [], language: "zh", confidence: 0.9 };
  const v = validateForm(base);
  ok(v !== null && v.scenes === undefined,
    "validateForm 不产出 scenes —— 分镜走独立调用，主 schema 一个字节没动");
  ok(Object.keys(v).sort().join(",") === "confidence,entities,intensity,language,mood,setting,valence",
    "主表单字段和加分镜之前完全一致");
}

console.log("\n=== 影子模式不许改变任何行为 ===");
{
  // routeScenes 是纯读：调它前后 form 必须一模一样
  const f = form([sc("a beach", "我在沙滩上捡贝壳"), sc("a room", "回到房间里坐下来")]);
  const before = JSON.stringify(f);
  routeScenes(f);
  ok(JSON.stringify(f) === before, "routeScenes 不修改传进去的 form（纯函数）");
}

console.log(`\n===== 分镜路由：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
