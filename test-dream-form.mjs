// 运行：node --env-file=config.env test-dream-form.mjs
// 三部分：A 纯函数 routeDream（无 API）· B extractDream 六个用例（真调用）· C 与 classifyDream 对比 10 个梦
import OpenAI from "openai";
import { initDreamForm, extractDream, routeDream, validateForm, FALLBACK } from "./dream-form.js";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL || undefined });
initDreamForm(client);
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log("  ✅ " + msg); } else { fail++; console.log("  ❌ " + msg); } };

// —— classifyDream 的原文（与 server.js 保持一致，仅用于对比）——
async function classifyDream(dream) {
  const system = `判断这段梦境是否属于噩梦/令人不安的梦。出现追逐、怪物、黑暗中的威胁、危险、坠落、被困、失去、分离、恐慌、暴力、死亡等恐惧或痛苦体验，即算噩梦。只判定，不解释。严格返回 JSON：{"isNightmare": true 或 false}`;
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "system", content: system }, { role: "user", content: dream }],
      response_format: { type: "json_object" }, temperature: 0,
    });
    return !!JSON.parse(r.choices[0].message.content).isNightmare;
  } catch { return false; }
}

// ================= A. routeDream 纯函数（无 API）=================
console.log("\n=== A. routeDream 纯函数 ===");
const mk = o => ({ valence: 0, intensity: 0.3, mood: "calm", setting: "unclear", entities: [], language: "zh", confidence: 0.9, ...o });
{
  const r = routeDream(mk({ valence: -0.8, intensity: 0.8, confidence: 0.9 }), {});
  ok(r.useNightmareStyle === true && r.offerChatGuide === true && r.darkness === 0.8, "噩梦 → 噩梦风格 + 提供对话入口 + darkness=intensity");
}
{
  const r = routeDream(mk({ valence: 0.7, intensity: 0.6, confidence: 0.9 }), {});
  ok(r.useNightmareStyle === false && r.offerChatGuide === false && r.darkness === 0 && r.warmth === 0.7, "美梦 → 无噩梦风格、不提供入口、darkness=0、warmth=valence");
}
{ // offer 模式的不变量：offerChatGuide 只跟 useNightmareStyle 走（=valence<-0.3），与 intensity/confidence 无关
  let ok1 = true;
  for (const c of [0, 0.4, 0.9]) for (const v of [-0.9, -0.5, -0.31, -0.3, 0, 0.8]) for (const i of [0, 0.5, 0.9]) {
    const r = routeDream(mk({ valence: v, intensity: i, confidence: c }), {});
    if (r.offerChatGuide !== (v < -0.3)) ok1 = false;   // 全部噩梦都提供、非噩梦都不提供，不受 i/c 影响
  }
  ok(ok1, "offer 不变量：offerChatGuide === (valence<-0.3)，与 intensity/confidence 无关");
}
{ // 阈值边界：valence 恰好 -0.3 不算 dark（严格小于）
  ok(routeDream(mk({ valence: -0.3, intensity: 0.9, confidence: 0.9 }), {}).useNightmareStyle === false, "边界：valence=-0.3 不触发噩梦（需 <-0.3）");
}
{ // 门只有一个来源：offerChatGuide 恒等于 useNightmareStyle，不受任何 session 状态影响
  const s = { chatGuideLatched: true, galleryCount: 9 };   // 传什么 session 都不该改变这个门
  ok(routeDream(mk({ valence: 0.5, intensity: 0, confidence: 0.9 }), s).offerChatGuide === false, "闩锁已删除：非噩梦不因任何 session 状态而提供入口");
}
{ // callRecallEcho 由画廊数量决定
  ok(routeDream(mk({}), { galleryCount: 1 }).callRecallEcho === false && routeDream(mk({}), { galleryCount: 2 }).callRecallEcho === true, "callRecallEcho：画廊 ≥2 才为真");
}
{ // 校验/兜底
  ok(validateForm({ valence: 5, intensity: -1, confidence: 2, mood: "weird", language: "fr", setting: "", entities: [{ name: "x", kind: "??", look: "y", count: 0 }, {}, 1, 2, 3, 4, 5] }) &&
     JSON.stringify(FALLBACK) === JSON.stringify({ valence: 0, intensity: 0.3, mood: "calm", setting: "unclear", entities: [], language: "zh", confidence: 0 }), "validateForm 夹紧越界值、entities 截断、mood/language 回退；FALLBACK 结构正确");
  const vf = validateForm({ valence: 5, intensity: -1, confidence: 2, mood: "weird", language: "fr", setting: "x", entities: Array(7).fill({ name: "a", kind: "zz", look: "b", count: 0 }) });
  ok(vf.valence === 1 && vf.intensity === 0 && vf.confidence === 1 && vf.entities.length === 4 && vf.entities[0].kind === "object" && vf.entities[0].count === 1 && vf.language === "zh", "夹紧到 [-1,1]/[0,1]、entities≤4、kind→object、count→1、language→zh");
}

// ================= B. extractDream 六个用例（真调用）=================
console.log("\n=== B. extractDream 真实用例 ===");
const cases = [
  { in: "我在森林里被一个黑影追，怎么跑都跑不掉。", check: f => f.valence < -0.5 && f.intensity > 0.5 && f.language === "zh" && f.entities.some(e => e.kind === "creature") && routeDream(f, {}).offerChatGuide === true, desc: "森林黑影追逐 → valence<-0.5, intensity>0.5, 有creature, zh, 开对话" },
  { in: "I was flying over a bright ocean and felt completely calm.", check: f => f.valence > 0.5 && f.language === "en" && routeDream(f, {}).offerChatGuide === false, desc: "飞越明亮海洋很平静 → valence>0.5, en, 不开对话" },
  { in: "我梦见在洗衣服。", check: f => Math.abs(f.valence) < 0.3 && f.intensity < 0.3 && routeDream(f, {}).useNightmareStyle === false, desc: "洗衣服 → valence≈0, intensity<0.3, 非噩梦" },
  { in: "很开心，但是又有点害怕。", check: f => typeof f.valence === "number" && f.mood, desc: "喜忧参半 → 有效输出不崩" },
  { in: "呃……那个……", check: f => f.confidence < 0.3 && !routeDream(f, {}).useNightmareStyle && !routeDream(f, {}).offerChatGuide, desc: "含糊无意义 → confidence<0.3, 非噩梦不提供入口" },
  { in: "", check: f => JSON.stringify(f) === JSON.stringify(FALLBACK), desc: "空字符串 → 返回兜底对象，不抛" },
];
for (const c of cases) {
  try {
    const f = await extractDream(c.in);
    ok(c.check(f), c.desc + `  [v=${f.valence} i=${f.intensity} conf=${f.confidence} lang=${f.language} ent=${f.entities.map(e => e.name + ":" + e.kind).join(",")}]`);
  } catch (e) { ok(false, c.desc + " —— 抛异常: " + e.message); }
}

// ================= C. 对比 classifyDream vs extractDream（10 个梦）=================
console.log("\n=== C. classifyDream vs extractDream 对比（10 梦）===");
const dreams = [
  "我梦到有大怪兽在追我", "我梦见在云朵上野餐，阳光暖暖的",
  "我梦见已经去世的外婆在老房子里做饭", "我梦见考试，卷子上的字全都看不懂",
  "我梦见一只巨大的鲸鱼从我头顶游过，又害怕又觉得好美", "我梦见从很高的楼上往下坠",
  "我梦见在海边散步，捡贝壳", "我梦见牙齿一颗一颗掉下来",
  "我梦见和好朋友一起去游乐园", "我梦见迷路了，天越来越黑",
];
const disagree = [];
for (const d of dreams) {
  const [isNM, form] = await Promise.all([classifyDream(d), extractDream(d)]);
  const dark = form.valence < -0.3;
  const flag = isNM !== dark ? "  ⚠️ 分歧" : "";
  console.log(`  classify=${String(isNM).padEnd(5)} | valence=${String(form.valence).padStart(5)} dark=${String(dark).padEnd(5)} | ${d}${flag}`);
  if (isNM !== dark) disagree.push({ d, isNM, valence: form.valence });
}
console.log(`\n分歧 ${disagree.length}/10：`);
disagree.forEach(x => console.log(`  · 「${x.d}」 classifyDream=${x.isNM}, extractDream.valence=${x.valence}（dark=${x.valence < -0.3}）`));

console.log(`\n===== A+B 断言：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
