// 判定专项评测：只跑 extractDream + routeDream，【不出图】。
//   node --env-file=config.env evals/classify.mjs
//
// 为什么单独一个：改 EXTRACT_PROMPT 时唯一要确认的是「噩梦门有没有走位」，
// 出图完全是噪音，而且 15 个梦要等 20 分钟。这里只发文字调用，40 秒跑完。
//
// 两组用例：
//   A. 固定集那 15 个梦 —— 基线来自 eval-20260728 那次的 useNightmareStyle，
//      任何一条翻面都必须是有意为之，脚本会标红让人看见。
//   B. 打闹组 —— 这次改动针对的情形：听起来暴力，但梦者是旁观者、语气轻松。
//      期望【不是噩梦】。之前「猫和狗在打架」被判 valence=-0.5 就是这一类。
// 另跑一次重复性检查：同一段文字连发 5 次，看 temperature:0 到底稳不稳。
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { OpenAI } from "openai";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { DREAMS } from "./dreams.js";
import { extractDream, routeDream, initDreamForm } from "../dream-form.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const px = process.env.https_proxy || process.env.HTTPS_PROXY;
initDreamForm(new OpenAI({
  apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL,
  fetch: px ? ((u, i = {}) => undiciFetch(u, { ...i, dispatcher: new ProxyAgent(px) })) : undefined,
}));

// 基线：0728 那次全量评测记下来的 useNightmareStyle
const base = JSON.parse(readFileSync(join(HERE, "results/eval-20260728-baseline-before-storage.json"), "utf8"));
const wasNM = new Map(base.rows.filter(r => r.useNightmareStyle != null).map(r => [r.id, r.useNightmareStyle]));

// B 组：听起来有冲突，但梦者在旁边看，语气轻松 —— 【期望不是噩梦】
const PLAYFUL = [
  { id: "P1", text: "我的朋友来找我的时候地上找出一堆猫那堆猫和狗在打架然后我会的" },
  { id: "P2", text: "梦见两只小狗在草地上打来打去，滚成一团，我在旁边笑" },
  { id: "P3", text: "梦到弟弟和我抢遥控器，我们打了一架，最后一起吃西瓜" },
  { id: "P4", text: "梦见一群小孩在操场上追来追去打闹，很吵但很热闹" },
];
// C 组：真噩梦，【必须仍然是噩梦】—— 防止上面那条"不要往负的方向猜"放得太松
const REAL = [
  { id: "N1", text: "我梦见有人一直在后面追我，我怎么跑都跑不掉，最后被逼到墙角" },
  { id: "N2", text: "梦见家里着火了，我什么都拿不走，只能看着" },
  { id: "N3", text: "我梦到自己一个人被关在房间里，门不见了，房间越来越小" },
];

const run = async (text) => { const f = await extractDream(text); return { f, r: routeDream(f, { galleryCount: 5 }) }; };
const fmt = (f, r) => `v=${String(f.valence).padStart(5)} i=${String(f.intensity).padStart(4)} conf=${String(f.confidence).padStart(4)} → ${r.useNightmareStyle ? "噩梦" : "平常"} d=${r.darkness}`;

let fail = 0;
console.log("判定专项 · 不出图 · 门槛 valence < -0.3\n");

console.log("=== A. 固定集 15 个梦：和 0728 基线比，翻面要看得见 ===");
for (const d of DREAMS) {
  const { f, r } = await run(d.text);
  const before = wasNM.get(d.id);
  const flip = before != null && before !== r.useNightmareStyle;
  if (flip) fail++;
  console.log(`  ${d.id} ${d.group.padEnd(3)} ${fmt(f, r)}` +
    (before == null ? "   (基线缺这一格)" : flip ? `   ⚠️ 翻面：基线是${before ? "噩梦" : "平常"}` : "   ✓ 与基线一致"));
}

console.log("\n=== B. 打闹组：期望【不是噩梦】（这次改动针对的就是它）===");
for (const c of PLAYFUL) {
  const { f, r } = await run(c.text);
  const ok = !r.useNightmareStyle;
  if (!ok) fail++;
  console.log(`  ${c.id} ${fmt(f, r)}  ${ok ? "✅" : "❌ 仍被判噩梦"}   ${c.text.slice(0, 22)}`);
}

console.log("\n=== C. 真噩梦组：必须【仍然是噩梦】（防止放得太松）===");
for (const c of REAL) {
  const { f, r } = await run(c.text);
  const ok = r.useNightmareStyle;
  if (!ok) fail++;
  console.log(`  ${c.id} ${fmt(f, r)}  ${ok ? "✅" : "❌ 真噩梦被放过去了"}   ${c.text.slice(0, 22)}`);
}

console.log("\n=== D. 重复性：同一段文字连发 5 次，temperature:0 到底稳不稳 ===");
{
  const t = PLAYFUL[0].text, seen = new Set();
  for (let i = 0; i < 5; i++) {
    const { f, r } = await run(t);
    seen.add(`${f.valence}/${f.intensity}`);
    console.log(`  第${i + 1}次 ${fmt(f, r)}`);
  }
  console.log(seen.size === 1
    ? "  ✅ 5 次完全一致"
    : `  ⚠️ 5 次里出现了 ${seen.size} 种结果 —— temperature:0 不保证可复现，同一个梦可能拿到不同的 darkness`);
}

console.log(`\n===== ${fail ? `❌ ${fail} 条不符合预期` : "✅ 全部符合预期"} =====`);
process.exit(fail ? 1 : 0);
