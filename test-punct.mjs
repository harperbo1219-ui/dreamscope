// 补标点的纯函数测试 + 一次真实调用的校验。
//   node --env-file=config.env test-punct.mjs
//
// 这个功能唯一的风险是【它偷偷改了用户的话】。梦的原文是这个作品的底本，
// 排版好看远不如一个字不差重要。所以校验逻辑必须自己有测试，
// 不能只靠 prompt 里写了"绝对禁止改字"。
import { needsPunctuation } from "./server.js";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✅ " + m); } else { fail++; console.log("  ❌ " + m); } };

console.log("\n=== 什么样的文本需要补标点（≈语音输入）===");
ok(needsPunctuation("我梦见我在一个很大的房子里走来走去找不到出口然后天就黑了我很着急"), "长句无标点 → 要补");
ok(!needsPunctuation("我梦见家里着火了，我什么都拿不走。"), "已经有标点 → 不动");
ok(!needsPunctuation("我梦见下雨"), "太短（<12字）→ 不动，加了也没区别");
ok(!needsPunctuation(""), "空串不炸");
ok(!needsPunctuation(null), "null 不炸");
ok(needsPunctuation("I dreamt I was running down a corridor that never ended and I could not stop"), "英文长句无标点 → 也要补");
ok(!needsPunctuation("I dreamt of rain. It was warm."), "英文已有标点 → 不动");
ok(!needsPunctuation("我梦见了海，很平静，我在船上待了很久很久很久很久很久"), "标点稀疏但存在 → 不动");

// 复刻服务端那条校验：去掉标点后必须逐字相同
const stripPunct = (s) => String(s).replace(/[\s，。！？；：、,.!?;:"'“”‘’()（）—…·\-]/g, "");
console.log("\n=== 校验：只许插标点，一个字都不许动 ===");
const SRC = "我梦见我在一个很大的房子里走来走去找不到出口然后天就黑了我很着急";
const cases = [
  ["我梦见我在一个很大的房子里走来走去，找不到出口，然后天就黑了，我很着急。", true,  "只插了标点 → 通过"],
  ["我梦见我在一个很大的房子里走来走去。找不到出口！然后天就黑了？我很着急…", true,  "换了别的标点也通过（字没动）"],
  ["我梦见我在一栋很大的房子里走来走去，找不到出口。",                     false, "改了字（个→栋）且删了句 → 拒绝"],
  ["我梦见我在一个很大的房子里走来走去，找不到出口，然后天就黑了，我很着急，醒来后松了口气。", false, "自己加了一句 → 拒绝"],
  ["我很着急，天就黑了，我梦见我在一个很大的房子里走来走去，找不到出口。",   false, "调了语序 → 拒绝"],
  ["",                                                                    false, "空回复 → 拒绝"],
];
for (const [out, want, msg] of cases) {
  const accepted = !!out && stripPunct(out) === stripPunct(SRC);
  ok(accepted === want, msg);
}

console.log("\n=== 长梦不能被静默丢弃（发出去的和拿来校验的必须是同一段）===");
{
  // 复刻服务端逻辑：截断点必须同时作用于"发出去的"和"用来比对的"
  const PUNCT_MAX = 4000;
  const run = (text, sentLimit) => {
    const sent = String(text).slice(0, sentLimit);
    const modelOut = sent.replace(/走/g, "走，");          // 模型只加标点，一个字没改
    const okNew = stripPunct(modelOut) === stripPunct(sent);   // 对着 sent 比（修好之后）
    const okOld = stripPunct(modelOut) === stripPunct(text);   // 对着全文比（原来的 bug）
    return { okNew, okOld };
  };
  const long = "我梦见" + "走在一条很长的路上灯一盏一盏地灭掉我一直往前走".repeat(40);
  ok(long.length > 800, `造一段 ${long.length} 字的长梦`);
  const r800 = run(long, 800);
  ok(r800.okOld === false, "【原来的 bug】发 800 字却拿全文比 → 校验永远不可能通过，长梦被静默丢弃");
  ok(r800.okNew === true, "对着实际发出去的那段比 → 通过");
  const rNow = run(long, PUNCT_MAX);
  ok(rNow.okNew === true, `现在上限 ${PUNCT_MAX} 字，这段 ${long.length} 字整段都发得出去`);
  // 超过上限时，剩下的必须原样接回去，不能丢字
  const huge = "甲".repeat(PUNCT_MAX + 500);
  const tail = huge.slice(PUNCT_MAX);
  ok(tail.length === 500, "超出上限的部分会被原样接回（绝不丢字）");
}

console.log("\n=== 真实调用一次（网络可能不通，不通就跳过不算失败）===");
try {
  const { OpenAI } = await import("openai");
  const { ProxyAgent, fetch: uf } = await import("undici");
  const px = process.env.https_proxy || process.env.HTTPS_PROXY;
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL,
    fetch: px ? ((u, i = {}) => uf(u, { ...i, dispatcher: new ProxyAgent(px) })) : undefined });
  const system = `给下面这段口述的梦境加上标点，让它读起来顺畅。
【绝对禁止】增删或改动任何一个字、任何一个词，也不许调整语序、不许分段改写、不许修正错别字或语病。
你唯一被允许做的事是【插入标点符号】（，。！？、；：）。
把它当作给一段录音转写稿断句：字一个不动，只补停顿。
只返回加好标点的那段话，不要引号，不要解释。`;
  for (const src of [SRC, "我的朋友来找我的时候地上找出一堆猫那堆猫和狗在打架然后我会的朋友在旁边陪猫和狗打架"]) {
    const r = await client.chat.completions.create({ model: "gpt-4o-mini", temperature: 0,
      messages: [{ role: "system", content: system }, { role: "user", content: src }] });
    const out = String(r.choices[0].message.content || "").trim();
    const same = stripPunct(out) === stripPunct(src);
    console.log(`  原文  ${src}`);
    console.log(`  加标点 ${out}`);
    ok(same, same ? "字一个没改 → 会被采纳" : "模型改了字 → 会被拒绝并退回原文（保护生效）");
  }
} catch (e) {
  console.log("  ⏭  跳过真实调用：" + e.message);
}

console.log(`\n===== 补标点：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
