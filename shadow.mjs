// 影子数据工具
//   收集： node --env-file=config.env shadow.mjs collect        （用内置 30 个梦，不出图，便宜）
//          node --env-file=config.env shadow.mjs collect a.txt   （每行一个梦，从文件读）
//   汇总： node --env-file=config.env shadow.mjs stats
// 写入/读取 shadow-extract.jsonl（与页面 DREAM_EXTRACT=shadow 实时写的是同一个文件）。
import OpenAI from "openai";
import { readFileSync, appendFileSync } from "fs";
import { initDreamForm, extractDream, routeDream } from "./dream-form.js";

const cmd = process.argv[2] || "stats";
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL || undefined });
initDreamForm(client);

async function classifyDream(dream) {   // 与 server.js 原文一致，仅供对比
  const system = `判断这段梦境是否属于噩梦/令人不安的梦。出现追逐、怪物、黑暗中的威胁、危险、坠落、被困、失去、分离、恐慌、暴力、死亡等恐惧或痛苦体验，即算噩梦。只判定，不解释。严格返回 JSON：{"isNightmare": true 或 false}`;
  try {
    const r = await client.chat.completions.create({ model: "gpt-4o-mini", messages: [{ role: "system", content: system }, { role: "user", content: dream }], response_format: { type: "json_object" }, temperature: 0 });
    return !!JSON.parse(r.choices[0].message.content).isNightmare;
  } catch { return false; }
}

const SEED = [
  "我梦到有大怪兽在追我", "我梦见在云朵上野餐，阳光暖暖的", "我梦见已经去世的外婆在老房子里做饭",
  "我梦见考试，卷子上的字全都看不懂", "我梦见一只巨大的鲸鱼从我头顶游过，又害怕又觉得好美",
  "我梦见从很高的楼上往下坠", "我梦见在海边散步，捡贝壳", "我梦见牙齿一颗一颗掉下来",
  "我梦见和好朋友一起去游乐园", "我梦见迷路了，天越来越黑", "我梦见自己会飞，飞过一整座城市的灯",
  "我梦见妈妈在人群里走丢了，我怎么喊她都听不见", "我梦见养的猫在阳台上晒太阳",
  "我梦见被关在一个越来越小的房间里，门不见了", "我梦见下了一场很轻的雪，很安静",
  "我梦见站在台上讲话，突然发现自己没穿衣服", "我梦见和很久没联系的老朋友一起喝茶",
  "我梦见一条河，水很清，我坐在船上", "我梦见家里着火了，我什么都拿不走",
  "我梦见在森林里迷路，有影子一直跟着我", "我梦见收到一封信，是很多年前的自己写的",
  "我梦见考试迟到了怎么都赶不上", "我梦见和家人一起吃年夜饭，很热闹",
  "我梦见一个人在空荡荡的地铁站等车，车一直不来", "我梦见天上同时出现两个月亮",
  "I dreamed I was flying over a bright ocean and felt completely calm",
  "I dreamed something was chasing me in the dark and I couldn't move",
  "我梦见在花园里，蝴蝶停在我手上", "我梦见电梯一直往下坠，停不下来",
  "我梦见和喜欢的人在雨里散步",
];

function push(dream, isNM, form) {
  const route = routeDream(form, {});
  appendFileSync("shadow-extract.jsonl", JSON.stringify({
    at: new Date().toISOString(), dream: String(dream).slice(0, 120),
    classify_isNightmare: isNM, valence: form.valence, intensity: form.intensity, mood: form.mood,
    confidence: form.confidence, setting: form.setting, entities: form.entities.length,
    useNightmareStyle: route.useNightmareStyle, openChatGuide: route.openChatGuide,
    agree_style: isNM === route.useNightmareStyle,
  }) + "\n");
  return route;
}

if (cmd === "collect") {
  const file = process.argv[3];
  const dreams = file ? readFileSync(file, "utf8").split("\n").map(s => s.trim()).filter(Boolean) : SEED;
  console.log(`收集 ${dreams.length} 个梦（不出图）…`);
  for (const d of dreams) {
    const [isNM, form] = await Promise.all([classifyDream(d), extractDream(d)]);
    const r = push(d, isNM, form);
    console.log(`  classify=${String(isNM).padEnd(5)} style=${String(r.useNightmareStyle).padEnd(5)} chat=${String(r.openChatGuide).padEnd(5)} v=${String(form.valence).padStart(5)} i=${form.intensity} | ${d}`);
  }
  console.log(`\n完成，已追加到 shadow-extract.jsonl。看汇总：node --env-file=config.env shadow.mjs stats`);
} else {
  let rows;
  try { rows = readFileSync("shadow-extract.jsonl", "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)); }
  catch { console.log("还没有数据。先 collect，或在页面开 DREAM_EXTRACT=shadow 跑几个梦。"); process.exit(0); }
  const n = rows.length;
  const styleDisagree = rows.filter(r => !r.agree_style);
  const neg = rows.filter(r => r.valence < -0.3);          // 会走噩梦风格的
  const chatOn = rows.filter(r => r.openChatGuide);         // 会开对话的
  const pct = (a, b) => b ? Math.round(a / b * 100) + "%" : "-";
  console.log(`\n===== 影子对比汇总（${n} 个梦）=====\n`);
  console.log(`useNightmareStyle 与 classifyDream 一致率：${pct(n - styleDisagree.length, n)}（分歧 ${styleDisagree.length}）`);
  console.log(`会走噩梦风格(valence<-0.3)：${neg.length}｜会开对话(openChatGuide)：${chatOn.length}`);
  console.log(`\n--- 风格判定分歧（classify vs extract）---`);
  styleDisagree.forEach(r => console.log(`  classify=${r.classify_isNightmare} style=${r.useNightmareStyle} | v=${r.valence} i=${r.intensity} conf=${r.confidence} | ${r.dream}`));
  console.log(`\n--- 负面梦的 intensity 分布（定 openChatGuide 阈值用；当前门槛 >0.5）---`);
  neg.sort((a, b) => a.intensity - b.intensity).forEach(r => console.log(`  i=${r.intensity} chat=${r.openChatGuide} v=${r.valence} | ${r.dream}`));
  console.log(`\n--- 会被拉进对话的梦（openChatGuide=true，代价最大，重点审）---`);
  chatOn.forEach(r => console.log(`  i=${r.intensity} v=${r.valence} conf=${r.confidence} | ${r.dream}`));
  console.log(`\n提示：若某些“只是有点烦”的梦也开了对话，把 openChatGuide 的 intensity 门槛从 0.5 收到 0.6（只动 intensity，别动 valence）。`);
}
