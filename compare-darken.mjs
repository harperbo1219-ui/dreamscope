// node --env-file=config.env compare-darken.mjs
// 那 3 个分歧梦：同一场景、同 seed、同画风(doodle)，只差「压暗处理」——隔离变量看图判断。
import OpenAI from "openai";
import { writeFileSync } from "fs";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL || undefined });
const IMG_BASE = (process.env.IMAGE_BASE_URL || "").replace(/\/$/, "");
const IMG_KEY = process.env.IMAGE_API_KEY;
const MODEL = process.env.IMAGE_MODEL;
const SIZE = process.env.IMAGE_SIZE || "1920x1920";

const TAG_VOCAB = "water, ocean, sky, star, space, light, nature, forest, mountain, plant, flower, animal, bird, fish, insect, city, building, home, road, vehicle, food, music, people, family, abstract, geometric, magic, warm, calm, playful, scary, lonely";
const DOODLE = `Style: A delicate whimsical hand-drawn line illustration on a clean white background, using clearly thicker, confident imperfect pencil/ink lines, childlike doodle marks, and scattered symbolic elements. The composition is airy and sparse, with many small separate motifs floating loosely across the page, lightly overlapping and entangled by wandering lines, loops, stems, vines, threads, dots, stars, droplets, leaves, tiny abstract creatures, and simple organic symbols. Use mostly fine outline drawing with minimal flat color fills. Keep the palette limited, low-key and refreshing.`;
const NO_HORROR = " Strictly no text, logos, borders, faces, facial features, monsters, eyes, dark figures, black silhouettes, chase scenes, looming shapes, horror mood, heavy shadows or large dark colors.";
const DARK_OK = " Strictly no text, logos, borders, faces or facial features; frightening presences appear as abstract dark silhouettes or looming shapes, never gory or graphic.";

// 一个中性场景（不带任何美化/压暗倾向），两条路共用，隔离“压暗”这个唯一变量
async function neutralScene(dream) {
  const sys = `Turn this dream into ONE plain visual scene to draw, faithful and neutral — do not soften, do not darken, do not add or remove anything. First-person view, no faces. English, 1-2 sentences. JSON: {"scene":"..."}`;
  const r = await client.chat.completions.create({ model: "gpt-4o-mini", messages: [{ role: "system", content: sys }, { role: "user", content: dream }], response_format: { type: "json_object" }, temperature: 0.4 });
  return JSON.parse(r.choices[0].message.content).scene;
}

function prompt(scene, dark) {
  const style = DOODLE + (dark ? DARK_OK : NO_HORROR);
  const moodLine = dark
    ? "The mood may be uneasy and shadowed — darker, cooler tones and oppressive shapes are allowed. Keep it dreamlike and abstract, never gory."
    : "Keep the palette soft and luminous; avoid large masses of dark, black or blood red.";
  return `Create a new 1:1 square DreamScope image. Do not use or edit any previous image.\n${style}\n${moodLine}\nThis is a 1:1 square for a kaleidoscope; do not apply any mirror or radial symmetry yourself.\nScene: ${scene}`;
}

async function gen(p, seed) {
  const body = { model: MODEL, prompt: p, size: SIZE, response_format: "b64_json", n: 1, seed };
  const r = await fetch(IMG_BASE + "/images/generations", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + IMG_KEY }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!r.ok) throw new Error(d?.error?.message || ("HTTP " + r.status));
  return d.data[0].b64_json;
}

const dreams = [
  { key: "exam", text: "我梦见考试，卷子上的字全都看不懂" },
  { key: "late", text: "我梦见考试迟到了怎么都赶不上" },
  { key: "platform", text: "我梦见一个人在空荡荡的地铁站等车，车一直不来" },
];

for (const { key, text } of dreams) {
  const seed = 12345;
  const scene = await neutralScene(text);
  console.log(`\n【${key}】${text}\n  scene: ${scene}`);
  for (const dark of [false, true]) {
    try {
      const b64 = await gen(prompt(scene, dark), seed);
      const f = `/tmp/cmp_${key}_${dark ? "dark" : "normal"}.png`;
      writeFileSync(f, Buffer.from(b64, "base64"));
      console.log(`  ✅ ${dark ? "压暗 " : "不压暗"} → ${f}`);
    } catch (e) { console.log(`  ❌ ${dark ? "压暗" : "不压暗"}: ${e.message}`); }
  }
}
console.log("\n完成。");
