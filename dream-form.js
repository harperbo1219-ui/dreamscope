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

// 一幕的校验。整条丢弃比留一条半残的好 —— 半残的幕会变成一张没人看得懂的图。
export function cleanScene(x) {
  if (!x || typeof x !== "object") return null;
  const valence = clamp(x.valence, -1, 1), intensity = clamp(x.intensity, 0, 1);
  if (valence === null || intensity === null) return null;
  const setting = (typeof x.setting === "string" && x.setting.trim()) ? x.setting.trim() : "unclear";
  const gist = typeof x.gist === "string" ? x.gist.trim() : "";
  const entities = Array.isArray(x.entities) ? x.entities.map(cleanEntity).filter(Boolean).slice(0, 3) : [];
  return { setting, entities, valence, intensity, gist };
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

// 「多负才算噩梦」这条线【只写一处】—— routeDream 和 routeScenes 共用。
// 分成两处的话，总体判成噩梦、逐幕却一幕都不是（或反过来）迟早会发生。
export const NIGHTMARE_VALENCE = -0.3;

// —— 唯一做分支决策的地方。纯函数，无 LLM 调用。所有阈值只在这里出现。——
// offer 模式：对话入口对【所有噩梦】显示，用户点了才进（无代价）。因此 offerChatGuide 不再用 intensity 阈值筛，
// 只跟 useNightmareStyle 走。intensity 只剩一个用途——darkness 这个 dial。
// 曾经有过 chatGuideLatched“闩锁”，但 /generate 从不传 session 状态进来，它永远不生效 —— 已删除。
// 门只有这一个来源：前端直接用 /generate 回传的 offerChatGuide，不再靠 opener 字符串是否为空隐式判断。
export function routeDream(form, session = {}) {
  const dark = form.valence < NIGHTMARE_VALENCE;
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
//  routeScenes —— 长梦分镜：模型提议怎么分，【这里裁定真的画几张】
//
//  为什么要拆成两半：分镜是纯粹的成本决策。模型多切一幕，就是多 40 秒、多一次
//  出图费用。让模型自己决定画几张，等于把预算交给一个没有预算概念的东西。
//  所以模型只产出 scenes[]（它擅长的：哪里换了画面），这里用纯函数裁定
//  ——和 routeDream / routeResolve / resolveWarmth 一个待遇：阈值只出现在这里、能穷举测试。
//
//  ⚠️【当前是影子模式】routeScenes 的结果只写日志，不驱动任何东西。
//     出图路径一个字没改，仍然是"一个梦一张图"。
//     先攒真实数据回答三个问题，再决定值不值得建：
//       一、多画面的梦到底占多少？（占比太低就不值得这套机器）
//       二、平均几幕？（决定 SCENE_MAX_DRAWN 定几）
//       三、"只有一幕是噩梦"的比例？（这个数直接决定 per-scene darkness 值不值得做）
// ============================================================
export const SCENE_MAX_PROPOSED = 5;    // 模型最多允许提议几幕（再多就是在凑数）
export const SCENE_MAX_DRAWN = 3;       // 【真的会画几张】—— 成本闸门，一次全出时墙钟 = 最慢那张
export const SCENE_MIN_CONFIDENCE = 0.5; // 读不懂的梦不许分镜：切出来的每一幕都是瞎猜
export const SCENE_MIN_GIST = 6;        // gist 太短 = 没说清这一幕在讲什么，画不出来

export function routeScenes(form) {
  const f = form || {};
  const proposed = Array.isArray(f.scenes) ? f.scenes : [];
  const out = (multi, scenes, reason) => ({
    multi, drawn: multi ? scenes.length : 1, proposed: proposed.length, reason, scenes,
    // 逐幕的暗度，和 routeDream 同一条线。这是分镜最有价值的一条：
    // 四幕温馨 + 一幕可怕的梦，现在只能一刀切压暗整张。
    nightmareScenes: scenes.filter(s => s.valence < NIGHTMARE_VALENCE).length,
  });
  if (!proposed.length) return out(false, [], "模型没给 scenes");
  if ((f.confidence ?? 0) < SCENE_MIN_CONFIDENCE) return out(false, [], "confidence 太低，不敢分");

  // 说不清地点、或没说清这一幕在讲什么的，画不出来 —— 丢掉
  const usable = proposed.filter(s => s.setting && s.setting !== "unclear" && (s.gist || "").length >= SCENE_MIN_GIST);
  if (usable.length < 2) return out(false, [], `可画的幕只有 ${usable.length} 个`);

  // 连着两幕在同一个地点 = 画面没换，合并。
  // （模型很爱把"在同一个房间里先后发生的两件事"切成两幕，那出来会是两张几乎一样的图。）
  const merged = [];
  for (const s of usable) {
    const prev = merged[merged.length - 1];
    if (prev && prev.setting.toLowerCase() === s.setting.toLowerCase()) continue;
    merged.push(s);
  }
  if (merged.length < 2) return out(false, [], "合并同地点之后只剩一幕");
  return out(true, merged.slice(0, SCENE_MAX_DRAWN), "分镜");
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

// ============================================================
//  extractScenes —— 分镜提取，【独立一次调用】
//
//  ⚠️ 为什么不塞进 extractDream 那一次调用里（我先那么做了，然后测出问题）：
//     只是在同一个 schema 上多加一个 scenes 字段，就把固定集 06
//    「一个人在空荡荡的地铁站等车」从 valence -0.5 推到 -0.2，
//     跨过 -0.3 那条线，噩梦变成了平常 —— 连跑三次都一样，是稳定漂移不是噪声。
//     影子模式的全部前提是【行为一个字不改】，这就已经违反了。
//     所以拆成独立调用：主表单的 prompt 和 schema 一个字节没动，永远不会被影响。
//  代价（实测，不是估的）：多一次 gpt-4o-mini 调用，和 extractDream 并发跑，
//     所以墙钟取两者的 max 而不是和。t_extract 从 2.5 秒变成 5.5 秒 —— 分镜那次
//     输出更长所以更慢。整条 /generate 87 秒里多了约 3 秒，3.4%。
//     不是"基本不变"，但也远不是加一次串行调用的代价。
// ============================================================
export const SCENES_PROMPT = `你在读一段梦境记录，只做一件事：把它切成【几个能各自画成一张画的场面】，按梦里发生的先后顺序。

切的依据是【画面会不会换】：换了地方、时间跳了、出现了完全不同的人或事、情绪明显转折 —— 才算新的一幕。
【绝大多数梦只有一幕】同一个地方发生的连续的事，不管说了多少句，都是一幕。宁可少切，不要凑数。

每一幕：
- setting：这一幕的地点，2-6 个英文单词；说不清就 "unclear"
- entities：这一幕里出现的具体对象，最多 3 个。每个含 name（保留原语言）、kind（person/animal/creature/object）、look（1-6 个英文单词，只写梦里提到的）、count
- valence：-1 到 1，【这一幕自己的】情绪。衡量的是梦者在这一幕里的感受，不是词面吓不吓人。
  一个梦完全可能前四幕温馨、只有第五幕可怕 —— 那就只有第五幕是负的。
- intensity：0 到 1，这一幕的情绪强度
- gist：这一幕在讲什么，一句话，用梦境原文的语言

只有一幕时也要返回，数组里放一个元素。最多 5 幕。
严格只返回 JSON：{"scenes":[...]}`;

const SCENE_ITEM = {
  type: "object", additionalProperties: false,
  required: ["setting", "entities", "valence", "intensity", "gist"],
  properties: {
    setting: { type: "string" },
    entities: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["name", "kind", "look", "count"],
        properties: {
          name: { type: "string" },
          kind: { type: "string", enum: ["person", "animal", "creature", "object"] },
          look: { type: "string" },
          count: { type: "integer" },
        },
      },
    },
    valence: { type: "number" },
    intensity: { type: "number" },
    gist: { type: "string" },
  },
};
export const SCENES_SCHEMA = {
  type: "object", additionalProperties: false, required: ["scenes"],
  properties: { scenes: { type: "array", items: SCENE_ITEM } },
};

/** 失败一律返回 []，绝不抛 —— 影子功能不许拖累主流程。 */
export async function extractScenes(text, client = _client) {
  if (!client || !String(text || "").trim()) return [];
  try {
    const r = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "system", content: SCENES_PROMPT }, { role: "user", content: String(text).slice(0, 1200) }],
      response_format: { type: "json_schema", json_schema: { name: "dream_scenes", schema: SCENES_SCHEMA, strict: true } },
      temperature: 0,
    });
    const raw = JSON.parse(r.choices[0].message.content);
    return Array.isArray(raw.scenes) ? raw.scenes.map(cleanScene).filter(Boolean).slice(0, SCENE_MAX_PROPOSED) : [];
  } catch (e) {
    console.error("extractScenes 失败（影子功能，静默）:", e.message);
    return [];
  }
}
