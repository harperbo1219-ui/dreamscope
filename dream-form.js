// 结构化梦境提取 —— 取代 classifyDream 的一次布尔调用，用同一个 LLM 调用产出完整的 DreamForm。
// 下游步骤不再各自重新推断（critique 有实体可对照、动画有 subjects、recallEcho 有稳定的 setting 锚点）。
// 本模块只做两件事：extractDream（一次 LLM 调用 + 校验）、routeDream（纯函数，唯一放阈值/门控的地方）。

let _client = null;
export function initDreamForm(client) { _client = client; }

// —— 提取用的 system prompt（逐字，中文，对齐它取代的 classifyDream）——
export const EXTRACT_PROMPT = `你在为 DreamScope 读取一段梦境记录（中文或英文，常常零碎、口语化）。
只做客观提取：不解读、不美化、不评价、不安慰、不补充梦里没有的东西。
按下列字段严格返回 JSON：
- valence：-1 到 1 的数字。-1 = 极度恐惧或痛苦；0 = 平淡中性；1 = 温暖愉悦。
  【衡量的是做梦的人在梦里的感受，不是事件听起来吓不吓人。】同一件事，梦者身处其中还是在旁边看着，分数完全不同。
  明显为负：梦者自己被追、被困、坠落、失去、被抛下、无法逃脱、被针对，或明确说了害怕、慌、喘不过气。
  【不要因为出现了某个词就判负】：动物打闹、小孩打架、朋友拌嘴、玩笑式的追跑、在旁边看热闹、
  热闹嘈杂的场面 —— 只要梦者是旁观者、语气轻松、没有表达害怕，就不是负的（0 到 0.5 之间）。
  拿不准就靠近 0，不要往负的方向猜：判错成噩梦会让整张画变暗、还会弹出引导对话，代价比判错成平淡大得多。
- intensity：0 到 1 的数字，情绪的强烈程度，与正负无关。
  平静的散步约 0.1；剧烈的恐慌或狂喜约 0.9。
- mood：从这五个词中选一个最贴切的：warm, calm, playful, scary, lonely。
- setting：梦发生的地点，2-6 个英文单词的短语（如 "a forest at night"）。
  梦里没有明确场所时返回 "unclear"。
- entities：0-4 个梦里出现的具体对象。每个包含：
  - name：梦里原本的说法，保留原语言
  - kind：person / animal / creature / object 之一
  - look：1-6 个英文单词描述外形，只写梦里提到或直接暗示的，不要发明
  - count：数量，不确定写 1
  梦者本人不算 entity。纯环境（天空、雾气、光晕）不算 entity。
- language：梦境原文的语言，"zh" 或 "en"。
- confidence：0 到 1，你对以上提取的把握。
  文本极短、含糊、答非所问或无法辨认时给低分。
  句子不完整、前后接不上、明显是语音转文字掉了字的碎片（如以"然后我会的"这类半句收尾），
  也要给低分 —— 读不顺就是读不懂，不要因为认出了几个名词就给高分。
严格只返回 JSON，不要任何解释文字。`;

// —— 结构化输出 schema（API 支持时用 json_schema，比“请返回 JSON”可靠得多）——
export const DREAM_FORM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["valence", "intensity", "mood", "setting", "entities", "language", "confidence"],
  properties: {
    valence: { type: "number" },
    intensity: { type: "number" },
    mood: { type: "string", enum: ["warm", "calm", "playful", "scary", "lonely"] },
    setting: { type: "string" },
    entities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "kind", "look", "count"],
        properties: {
          name: { type: "string" },
          kind: { type: "string", enum: ["person", "animal", "creature", "object"] },
          look: { type: "string" },
          count: { type: "integer" },
        },
      },
    },
    language: { type: "string", enum: ["zh", "en"] },
    confidence: { type: "number" },
  },
};

// confidence:0 => 所有门控关闭：提取失败时退化到“最平静、最安全”的路径，而不是报错。
export const FALLBACK = Object.freeze({
  valence: 0, intensity: 0.3, mood: "calm", setting: "unclear",
  entities: [], language: "zh", confidence: 0,
});

const MOODS = ["warm", "calm", "playful", "scary", "lonely"];
const KINDS = ["person", "animal", "creature", "object"];
const clamp = (x, lo, hi) => (typeof x === "number" && isFinite(x)) ? Math.max(lo, Math.min(hi, x)) : null;

// mood 非法时从 valence 推导（而不是重试）
function moodFromValence(v) {
  if (v <= -0.5) return "scary";
  if (v < -0.1) return "lonely";
  if (v < 0.3) return "calm";
  return "warm";
}

function cleanEntity(e) {
  if (!e || typeof e !== "object") return null;
  const name = (typeof e.name === "string" && e.name.trim()) ? e.name.trim() : null;
  if (!name) return null;   // 没名字的实体丢弃
  const kind = KINDS.includes(e.kind) ? e.kind : "object";
  const look = typeof e.look === "string" ? e.look.trim() : "";
  let count = Number(e.count);
  if (!Number.isFinite(count) || count < 1) count = 1;
  return { name, kind, look, count: Math.round(count) };
}

// 校验 + 归一化。返回 null 表示不可用（触发重试/兜底）。
export function validateForm(raw) {
  if (!raw || typeof raw !== "object") return null;
  const valence = clamp(raw.valence, -1, 1);
  const intensity = clamp(raw.intensity, 0, 1);
  const confidence = clamp(raw.confidence, 0, 1);
  if (valence === null || intensity === null || confidence === null) return null;
  const mood = MOODS.includes(raw.mood) ? raw.mood : moodFromValence(valence);
  const language = (raw.language === "en" || raw.language === "zh") ? raw.language : "zh";
  const setting = (typeof raw.setting === "string" && raw.setting.trim()) ? raw.setting.trim() : "unclear";
  const entities = Array.isArray(raw.entities)
    ? raw.entities.map(cleanEntity).filter(Boolean).slice(0, 4)   // 截断到 4
    : [];
  return { valence, intensity, mood, setting, entities, language, confidence };
}

async function callModel(client, text, useSchema) {
  const response_format = useSchema
    ? { type: "json_schema", json_schema: { name: "dream_form", schema: DREAM_FORM_SCHEMA, strict: true } }
    : { type: "json_object" };
  const r = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [{ role: "system", content: EXTRACT_PROMPT }, { role: "user", content: text }],
    response_format,
    temperature: 0,
  });
  return JSON.parse(r.choices[0].message.content);
}

// 一次 LLM 调用（与被取代的 classifyDream 相同：gpt-4o-mini, temperature 0）。
// 第1次尝试 json_schema；失败则第2次用 json_object（兼容不支持 schema 的中转层）。两次都不行返回兜底，绝不抛。
export async function extractDream(dreamText, client = _client) {
  if (!client) throw new Error("dream-form: client 未初始化（先 initDreamForm(client) 或显式传入）");
  const text = String(dreamText || "");
  if (!text.trim()) return { ...FALLBACK };   // 空输入直接兜底，不浪费一次调用
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await callModel(client, text, attempt === 0);
      const v = validateForm(raw);
      if (v) return v;
      console.error(`extractDream: 第${attempt + 1}次结果不合规，${attempt === 0 ? "重试" : "兜底"}`);
    } catch (e) {
      console.error(`extractDream: 第${attempt + 1}次调用失败 (${e.message})，${attempt === 0 ? "重试" : "兜底"}`);
    }
  }
  return { ...FALLBACK };
}

// —— 唯一做分支决策的地方。纯函数，无 LLM 调用。所有阈值只在这里出现。——
// offer 模式：对话入口对【所有噩梦】显示，用户点了才进（无代价）。因此 offerChatGuide 不再用 intensity 阈值筛，
// 只跟 useNightmareStyle 走。intensity 只剩一个用途——darkness 这个 dial。
// 曾经有过 chatGuideLatched“闩锁”，但 /generate 从不传 session 状态进来，它永远不生效 —— 已删除。
// 门只有这一个来源：前端直接用 /generate 回传的 offerChatGuide，不再靠 opener 字符串是否为空隐式判断。
export function routeDream(form, session = {}) {
  const dark = form.valence < -0.3;
  return {
    // dials —— 进 prompt 的数值（intensity 只在这里用）
    darkness: dark ? form.intensity : 0,
    warmth: form.valence,
    // gates —— 决定“什么存在”的布尔
    useNightmareStyle: dark,
    offerChatGuide: dark,   // 所有噩梦都提供对话入口
    callRecallEcho: (session.galleryCount || 0) >= 2,
  };
}

// ============================================================
//  routeResolve —— 噩梦对话「要不要收尾出解法图」的决策
//
//  为什么要有这个：/nightmare-chat 曾是整个系统里【唯一一处让模型自己拍板开关】
//  的地方。别处都是「模型判断、代码决策」（routeDream / darknessLevel /
//  resolveWarmth 全是纯函数、阈值只写一处、能穷举测试），唯独 resolved 是模型
//  返回什么就是什么。这里把它拉回同一个模式。
//
//  ⚠️ 它【不更新 DreamForm】。梦本身没有变，变的是用户对它说了什么。
//     DreamForm 关于那个梦（算一次，冻结，驱动 darkness）；
//     ResolveForm 关于这场对话（每轮重算，驱动 resolved）。
//     混在一起的话，你越聊那张已经画好的噩梦图的「应有暗度」就越漂。
//
//  ⚠️ 门的主语是【你说过这句话没有】，不是【你的分数够不够】。
//     evidence 必须是用户原话的片段，引不出来就不许 resolved——
//     这把「结局必须来自用户」从 prompt 里的自觉变成代码强制。
//     userValence 只是辅助信号，而且第 5 轮兜底保证没人会卡在门外。
// ============================================================
export const RESOLVE_MIN_EVIDENCE = 4;    // 引用太短不算数（"是啊"不构成重构）
export const RESOLVE_MIN_VALENCE = 0.2;   // 辅助阈值，不是主门
export const RESOLVE_MAX_ROUNDS = 5;

export function validateResolveForm(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const num = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    userValence: num(o.userValence, -1, 1, 0),
    ownResolution: !!o.ownResolution,
    evidence: typeof o.evidence === "string" ? o.evidence.trim().slice(0, 120) : "",
  };
}

/**
 * @param form  validateResolveForm 的输出
 * @param turnsUsed 已经聊了几轮
 * @param userText  这一轮用户说的原话（用来校验 evidence 真的是引用，不是模型编的）
 */
export function routeResolve(form, turnsUsed = 0, userText = "") {
  const f = validateResolveForm(form);
  const ev = f.evidence.replace(/^[「"'“]|[」"'”]$/g, "").trim();
  // evidence 必须【真的出现在用户说过的话里】——不然模型可以自己编一句然后引用自己
  const quotedForReal = ev.length >= RESOLVE_MIN_EVIDENCE &&
    (!userText || String(userText).includes(ev.slice(0, Math.min(ev.length, 8))));
  const byUser = quotedForReal && f.ownResolution && f.userValence > RESOLVE_MIN_VALENCE;
  const byLastRound = turnsUsed >= RESOLVE_MAX_ROUNDS && quotedForReal;   // 最后一轮：引得出就收
  return {
    resolved: byUser || byLastRound,
    quotedForReal,
    reason: byUser ? "user" : (byLastRound ? "lastRound" : (quotedForReal ? "notPositiveYet" : "noEvidence")),
    userValence: f.userValence,
    evidence: ev,
  };
}
