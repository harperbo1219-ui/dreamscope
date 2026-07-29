// ============================================================
//  用户画像 · 阶段一：只算、只写表，不显示、不影响任何行为。
//  和 extractDream 先跑影子、critique 的 missing[] 先只记日志是同一个做法。
//
//  ⚠️ 数据来源全部是 dreams 表，【没有碰 metrics】。
//     任务书写的是「approve_rate 从 metrics 算」，但 metrics 表没有 user_id
//     （那是刻意的设计，删号时它才能不受影响）。所以它根本算不出「某个人」的
//     通过率。dreams 有 user_id / style / saved_at，直接从那里算，边界不用破。
//
//  v1 不用 embedding：「森林」和「树林」匹配不上是可以接受的，
//  先看简单计数够不够用。
// ============================================================
import { openDB } from "./storage.js";

export const PROFILE_SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  user_id                TEXT PRIMARY KEY,
  dream_count            INTEGER,
  first_dream_at         INTEGER,
  last_dream_at          INTEGER,
  avg_valence            REAL,
  avg_intensity          REAL,
  approve_rate_geometric REAL,
  approve_rate_doodle    REAL,
  approve_rate_softfocus REAL,
  sketch_rate            REAL,
  colour_rate            REAL,
  chat_open_rate         REAL,
  avg_revises            REAL,
  top_motifs             TEXT,
  updated_at             INTEGER,
  -- 反思文字缓存：不要每次打开页面都生成。梦的数量变化超过 3 个才重算。
  reflection_text        TEXT,
  reflection_at_count    INTEGER
);
`;

// ---------- 归一化：去空格、全角转半角、大小写、繁转简 ----------
// 繁简只覆盖梦境词汇里常见的那些字。这是 v1 的粗糙处，不装作完备。
const T2S = {
  "門":"门","樹":"树","媽":"妈","貓":"猫","車":"车","學":"学","電":"电","龍":"龙","鳥":"鸟","魚":"鱼",
  "頭":"头","個":"个","們":"们","這":"这","裡":"里","麼":"么","過":"过","來":"来","時":"时","間":"间",
  "開":"开","關":"关","見":"见","話":"话","聽":"听","發":"发","現":"现","顏":"颜","邊":"边","遠":"远",
  "對":"对","從":"从","動":"动","場":"场","園":"园","陽":"阳","陰":"阴","雲":"云","雞":"鸡","馬":"马",
  "鐘":"钟","燈":"灯","樓":"楼","橋":"桥","鏡":"镜","臉":"脸","體":"体","醫":"医","藥":"药","蟲":"虫",
  "灣":"湾","島":"岛","風":"风","飛":"飞","驚":"惊","夢":"梦","靈":"灵","獸":"兽","鬧":"闹","歲":"岁",
  "號":"号","課":"课","試":"试","題":"题","書":"书","筆":"笔","紙":"纸","畫":"画","聲":"声","響":"响",
};
export function normMotif(s) {
  let t = String(s || "").trim();
  if (!t) return "";
  // 全角 → 半角
  t = t.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/　/g, " ");
  t = t.replace(/[\s​]+/g, "").toLowerCase();
  t = [...t].map(c => T2S[c] || c).join("");
  return t;
}
// 太泛的词不算意象 —— 它们出现得多只是因为提取器没话说
const MOTIF_STOP = new Set(["unclear", "unknown", "none", "n/a", "", "无", "不清楚", "未知", "梦", "dream"]);

// ---------- 主计算 ----------
/** 全部从 dreams 表算。只读，不写。 */
export function computeProfile(userId) {
  const d = openDB();
  const rows = d.prepare(`SELECT id, created_at, form_json, style, saved_at, sketch_json, has_colour, series
                          , chat_rounds
                          FROM dreams WHERE user_id = ? ORDER BY created_at ASC`).all(userId);
  if (!rows.length) return null;

  const num = (v) => (Number.isFinite(v) ? v : null);
  let vSum = 0, vN = 0, iSum = 0, iN = 0, sketchN = 0, colourKnown = 0, colourN = 0;
  const byStyle = {};                 // style -> {total, approved}
  let chatOffered = 0, chatOpened = 0;   // chat_rounds 非 NULL = 提供过入口；>0 = 点开了
  const motifs = new Map();           // norm -> {text, kind, count, last_at}
  const seriesSize = new Map();       // series -> 这一摞有几张（张数-1 = 改了几次）

  for (const r of rows) {
    let form = null;
    try { form = r.form_json ? JSON.parse(r.form_json) : null; } catch { form = null; }

    if (form) {
      if (Number.isFinite(form.valence)) { vSum += form.valence; vN++; }
      if (Number.isFinite(form.intensity)) { iSum += form.intensity; iN++; }
      // 意象：entities[].name + setting，各按一次计
      const add = (text, kind) => {
        const k = normMotif(text);
        if (!k || MOTIF_STOP.has(k) || k.length > 24) return;
        const cur = motifs.get(k) || { text: String(text).trim(), kind, count: 0, last_at: 0 };
        cur.count++; cur.last_at = Math.max(cur.last_at, r.created_at);
        motifs.set(k, cur);
      };
      for (const e of (Array.isArray(form.entities) ? form.entities : [])) add(e?.name, e?.kind || "entity");
      add(form.setting, "setting");
    }

    const st = r.style || "unknown";
    byStyle[st] = byStyle[st] || { total: 0, approved: 0 };
    byStyle[st].total++;
    if (r.saved_at != null) byStyle[st].approved++;

    if (r.chat_rounds != null) { chatOffered++; if (r.chat_rounds > 0) chatOpened++; }
    if (r.sketch_json) sketchN++;
    if (r.has_colour != null) { colourKnown++; if (r.has_colour === 1) colourN++; }
    if (r.series) seriesSize.set(r.series, (seriesSize.get(r.series) || 0) + 1);
  }

  const rate = (s) => (byStyle[s] && byStyle[s].total) ? byStyle[s].approved / byStyle[s].total : null;
  // 一摞里的张数 - 1 = 这个梦改了几次（/revise 现在也会写行，所以数得出来）
  const revises = [...seriesSize.values()].map(n => n - 1);

  const top = [...motifs.values()]
    .filter(m => m.count >= 2)          // 出现 ≥2 次才算「反复出现」
    .sort((a, b) => b.count - a.count || b.last_at - a.last_at)
    .slice(0, 8);

  return {
    user_id: userId,
    dream_count: rows.length,
    first_dream_at: rows[0].created_at,
    last_dream_at: rows[rows.length - 1].created_at,
    avg_valence: vN ? num(vSum / vN) : null,
    avg_intensity: iN ? num(iSum / iN) : null,
    approve_rate_geometric: rate("geometric"),
    approve_rate_doodle: rate("doodle"),
    approve_rate_softfocus: rate("softfocus"),
    sketch_rate: rows.length ? sketchN / rows.length : null,
    colour_rate: colourKnown ? colourN / colourKnown : null,   // 分母只算「知道用没用彩笔」的
    // 现在算得出来了：dreams.chat_rounds 记着「提供了没点=0 / 聊了几轮=N」。
    // 分母只算【提供过对话入口】的梦（chat_rounds 非 NULL），美梦不参与。
    chat_open_rate: chatOffered ? chatOpened / chatOffered : null,
    avg_revises: revises.length ? revises.reduce((a, b) => a + b, 0) / revises.length : null,
    top_motifs: JSON.stringify(top),
    updated_at: Date.now(),
  };
}

// 注意：reflection_* 不在这里 —— updateProfile 是整行 REPLACE，
// 若把它们列进来会在每次 session 结束时被 null 冲掉。改成单独写。
const COLS = ["user_id","dream_count","first_dream_at","last_dream_at","avg_valence","avg_intensity",
  "approve_rate_geometric","approve_rate_doodle","approve_rate_softfocus","sketch_rate","colour_rate",
  "chat_open_rate","avg_revises","top_motifs","updated_at"];

/** 算好就写进 profiles（整行替换）。返回写进去的那份，没有梦就返回 null。 */
export function updateProfile(userId) {
  const p = computeProfile(userId);
  if (!p) return null;
  const d = openDB();
  const prev = getProfile(userId);          // 整行 REPLACE 会冲掉缓存的反思文字，先留住
  d.prepare(`INSERT OR REPLACE INTO profiles (${COLS.join(",")}) VALUES (${COLS.map(() => "?").join(",")})`)
    .run(...COLS.map(c => p[c] ?? null));
  if (prev && prev.reflection_text) saveReflection(userId, prev.reflection_text, prev.reflection_at_count);
  return { ...p, reflection_text: prev?.reflection_text ?? null, reflection_at_count: prev?.reflection_at_count ?? null };
}
/** 反思文字单独写，不参与 updateProfile 的整行替换 */
export function saveReflection(userId, text, atCount) {
  openDB().prepare("UPDATE profiles SET reflection_text = ?, reflection_at_count = ? WHERE user_id = ?")
    .run(text ?? null, Number.isFinite(atCount) ? atCount : null, userId);
}
/** 少于 5 个梦不生成；数量相对上次生成时变化 >3 才重算 */
export function reflectionStale(profile) {
  if (!profile || (profile.dream_count || 0) < 5) return false;
  if (!profile.reflection_text) return true;
  return Math.abs((profile.dream_count || 0) - (profile.reflection_at_count || 0)) > 3;
}
export const getProfile = (userId) =>
  openDB().prepare("SELECT * FROM profiles WHERE user_id = ?").get(userId) || null;
export const deleteProfile = (userId) =>
  openDB().prepare("DELETE FROM profiles WHERE user_id = ?").run(userId).changes;
