// ============================================================
//  存储层 · 步骤 1（建表）
//
//  数据库：SQLite，走 Node 内置的 node:sqlite —— 不加任何依赖。
//          单文件、零运维、备份就是复制一个文件。
//  图片：  服务端本地磁盘 data/images/<id>.<真实扩展名>
//          装置本来就跑在本机，本地磁盘最简单，也没有链接过期问题。
//          以后要上 OSS，只需换掉 writeImage/readImage/removeImage 三个函数。
//
//  这一轮【只建表和原语，不接进 /generate】——接线是步骤 3。
//
//  ⚠️ 两条不可动摇的设计（不是疏忽，是故意的）：
//   1. metrics 表【没有 user_id，也没有任何内容字段】。它认不出是谁，
//      所以删号时不受影响。insertMetric 会主动拒绝越界的列，见 METRICS_FORBIDDEN。
//   2. 删除是【真删】：整行 DELETE + 磁盘文件 unlink，没有软删标记。
//      梦是极私密的数据，用户说删就是删。
// ============================================================
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, readdirSync } from "fs";
import { dirname, join, basename } from "path";
import { fileURLToPath } from "url";
import { sniffImage } from "./imgtype.js";
import { PROFILE_SCHEMA } from "./profile.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.DATA_DIR || join(HERE, "data");
export const IMAGE_DIR = join(DATA_DIR, "images");
const DB_PATH = process.env.DB_PATH || join(DATA_DIR, "dreamscope.db");

// ---------- 建表 ----------
// 全部 IF NOT EXISTS + 补列，所以可以对已有库反复跑，是幂等的。
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id                TEXT PRIMARY KEY,          -- guest_xxxx
  created_at        INTEGER NOT NULL,
  is_guest          INTEGER NOT NULL DEFAULT 1,
  recovery_contact  TEXT                       -- 留空，以后接账号用
);

-- 删除时整行删掉，不留软删标记
CREATE TABLE IF NOT EXISTS dreams (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  raw_text      TEXT,        -- 梦境原文（只在这张表里出现）
  form_json     TEXT,        -- DreamForm 整个
  scene         TEXT,
  image_path    TEXT,        -- 指向本地文件（相对 DATA_DIR）
  seed          INTEGER,
  style         TEXT,
  tags          TEXT,
  embedding     TEXT,        -- 以后 recurrence 用，先留空
  sketch_json   TEXT,        -- 笔迹：笔画路径 + 颜色 + 粗细
  layout        TEXT,        -- describeSketch 读出来的构图散文
  has_colour    INTEGER,     -- 0/1，用了彩笔没有
  -- 【任务书之外，被「生成即存原图」逼出来的一列】
  -- 出图那一刻就要把 1920 原图落盘，否则每生成一张就丢一张。但用户可能连按五次
  -- 才满意一张，全塞进画廊没法看。所以行在生成时就写，saved_at 只标「收藏了没」。
  -- NULL = 生成了但没收藏。这【不是软删】：删除仍然是整行 DELETE + 文件 unlink。
  saved_at      INTEGER,
  -- 梦与梦之间的关系（画廊要用）：
  series        TEXT,      -- 同一个梦的多张叠成一摞（噩梦图 + 解法图 = 一摞）
  morph_from_id TEXT,      -- 解法图指向它的噩梦首帧，用来重放「噩梦→解法」蜕变
  -- 噩梦对话的完整记录。属于【梦的内容】，所以只存在这张表里，
  -- 跟着 user_id、跟着删除一起消失。metrics 表一个字都不许有。
  chat_json     TEXT,      -- [{role,content},...] 整段对话
  chat_rounds   INTEGER    -- 用户说了几轮。0 = 提供了对话但没点开（chat_open_rate 就靠这个）
);
CREATE INDEX IF NOT EXISTS idx_dreams_user ON dreams(user_id, created_at DESC);

-- ⚠️ 没有 user_id，没有任何内容字段。认不出是谁 = 删号时不用动它。
CREATE TABLE IF NOT EXISTS metrics (
  id             TEXT PRIMARY KEY,
  created_at     INTEGER NOT NULL,
  valence        REAL,
  intensity      REAL,
  darkness       REAL,
  style          TEXT,
  seed           INTEGER,
  outcome        TEXT,
  revises        INTEGER,
  rounds         INTEGER,
  t_extract      INTEGER,
  t_scene        INTEGER,
  t_echo         INTEGER,
  t_image        INTEGER,
  t_critique     INTEGER,
  t_redo         INTEGER,
  t_server_total INTEGER,
  t_visitor      INTEGER,
  critique_pass  INTEGER,
  missing_count  INTEGER,
  has_colour     INTEGER
);
`;

// 已有库补列用：老库没有这些列时逐个 ALTER（SQLite 不支持 IF NOT EXISTS 加列）
const ADDED_COLUMNS = [
  ["dreams", "sketch_json", "TEXT"],
  ["dreams", "layout", "TEXT"],
  ["dreams", "has_colour", "INTEGER"],
  ["dreams", "saved_at", "INTEGER"],
  ["dreams", "series", "TEXT"],
  ["dreams", "morph_from_id", "TEXT"],
  ["dreams", "chat_json", "TEXT"],
  ["dreams", "chat_rounds", "INTEGER"],
  // 语音输入的梦没有标点，读起来很累。收藏时补一版带标点的【另存一列】，
  // 【绝不覆盖 raw_text】—— 那是用户自己说出来的原话，是这个作品的底本，
  // 任何加工都只能放旁边。NULL = 没加工过（打字输入的梦本来就有标点）。
  ["dreams", "display_text", "TEXT"],
  ["metrics", "has_colour", "INTEGER"],
];

// metrics 里【绝对不许出现】的东西。加错列时要在写入那一刻就炸，而不是几个月后被发现。
export const METRICS_FORBIDDEN = [
  "user_id", "guest_id", "uid",
  "raw_text", "dream", "text", "scene", "entities", "setting", "form_json",
  "tags", "opener", "echo", "layout", "sketch", "sketch_json", "image_path",
  "chat", "chat_json", "reply", "history", "transcript",
];

let db = null;

export function openDB(path = DB_PATH) {
  if (db) return db;
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(IMAGE_DIR, { recursive: true });
  db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");   // 断电不容易毁库
  db.exec("PRAGMA foreign_keys = ON");
  // 【必须】SQLite 默认的 DELETE 只把页标成空闲，原文仍然躺在文件里 grep 得到。
  // 实测：删完之后还能从 .db / .db-wal 里搜到梦境原文。secure_delete 会把释放的页填零。
  // 梦是极私密的数据，"删了但还在磁盘上"不叫删。
  db.exec("PRAGMA secure_delete = ON");
  db.exec(SCHEMA);
  db.exec(PROFILE_SCHEMA);   // 画像表：只算不显示，见 profile.js
  for (const [table, col, type] of ADDED_COLUMNS) {
    const has = db.prepare(`SELECT COUNT(*) n FROM pragma_table_info(?) WHERE name = ?`).get(table, col).n;
    if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }
  assertMetricsClean();   // 每次开库都自查一遍边界，加错列当场就知道
  healthCheck();          // 库坏了/空了要当场喊出来，不要等用户发现图没了
  snapshot();             // 每天留一份快照：服务端只有一份就等于没有备份
  return db;
}
export function closeDB() { if (db) { db.close(); db = null; } }

// ---------- 启动自检 ----------
// 教训：曾经出现过「磁盘上 23 张图还在、库却是 0 字节」。当时没有任何提示，
// 是用户发现画廊全裂了才知道。库和图对不上必须在启动时就喊出来。
export function healthCheck() {
  const out = { ok: true, dreams: 0, files: 0, notes: [] };
  try {
    const bad = db.prepare("PRAGMA integrity_check").get();
    const verdict = bad && (bad.integrity_check || Object.values(bad)[0]);
    if (verdict !== "ok") { out.ok = false; out.notes.push("integrity_check: " + verdict); }
    out.dreams = db.prepare("SELECT COUNT(*) n FROM dreams").get().n;
    out.files = existsSync(IMAGE_DIR) ? readdirSync(IMAGE_DIR).filter(f => /\.(jpg|png|webp|gif)$/i.test(f)).length : 0;
    // 图比行多得多 = 库丢了行。这正是那次事故的形状。
    if (out.files > 0 && out.dreams === 0) {
      out.ok = false;
      out.notes.push(`磁盘上有 ${out.files} 张图，库里却一条记录都没有 —— 库可能被清空或损坏`);
    } else if (out.files > out.dreams + 5) {
      out.notes.push(`磁盘 ${out.files} 张图 / 库里 ${out.dreams} 条记录，对不上（孤儿图片？）`);
    }
  } catch (e) { out.ok = false; out.notes.push("自检本身失败: " + e.message); }
  if (!out.ok) {
    console.error("\n" + "!".repeat(64));
    console.error("⚠️  数据库自检未通过");
    for (const n of out.notes) console.error("   · " + n);
    console.error(`   快照在 ${join(DATA_DIR, "backups")}，可用于恢复`);
    console.error("!".repeat(64) + "\n");
  } else if (out.notes.length) {
    for (const n of out.notes) console.log("数据库提示: " + n);
  } else {
    console.log(`数据库自检通过：${out.dreams} 条梦 / ${out.files} 张图`);
  }
  return out;
}

// ---------- 每日快照 ----------
// VACUUM INTO 是 SQLite 自带的原子备份，可以对着正在用的库做，不会读到半截状态。
// 一天一份，留最近 14 份。服务端只有一份文件 = 没有备份，出事就是终点。
const KEEP_SNAPSHOTS = 14;
export function snapshot() {
  try {
    if (db.prepare("SELECT COUNT(*) n FROM dreams").get().n === 0) return null;   // 空库不值得存
    const dir = join(DATA_DIR, "backups");
    mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const file = join(dir, `dreamscope-${day}.db`);
    if (!existsSync(file)) {
      db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      console.log("已留快照:", file);
    }
    const old = readdirSync(dir).filter(f => /^dreamscope-\d{8}\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - KEEP_SNAPSHOTS))) unlinkSync(join(dir, f));
    return file;
  } catch (e) { console.error("快照失败（不影响运行）:", e.message); return null; }
}

/** 边界自查：metrics 不许有 user_id、不许有任何内容字段 */
export function assertMetricsClean(d = db) {
  const cols = d.prepare(`SELECT name FROM pragma_table_info('metrics')`).all().map(r => r.name.toLowerCase());
  const bad = cols.filter(c => METRICS_FORBIDDEN.includes(c));
  if (bad.length) throw new Error(`metrics 表混进了不该有的列：${bad.join(", ")}。它必须认不出是谁、也不含梦的内容。`);
  return cols;
}

const nowMs = () => Date.now();
const rid = (prefix) => `${prefix}_${nowMs().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

// ---------- users ----------
/** 第一次见到这个 guest id 就建一行；已存在则原样返回。 */
export function ensureUser(userId) {
  if (!userId || typeof userId !== "string") throw new Error("缺少 userId");
  const d = openDB();
  const row = d.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  if (row) return row;
  d.prepare("INSERT INTO users (id, created_at, is_guest, recovery_contact) VALUES (?, ?, 1, NULL)")
    .run(userId, nowMs());
  return d.prepare("SELECT * FROM users WHERE id = ?").get(userId);
}
export const getUser = (userId) => openDB().prepare("SELECT * FROM users WHERE id = ?").get(userId) || null;

// ---------- 图片：按真实格式落盘 ----------
/** 收 base64 或 Buffer，按魔数决定扩展名，返回相对 DATA_DIR 的路径 */
export function writeImage(dreamId, imageData) {
  const buf = Buffer.isBuffer(imageData)
    ? imageData
    : Buffer.from(String(imageData).startsWith("data:")
        ? String(imageData).slice(String(imageData).indexOf(",") + 1)
        : String(imageData), "base64");
  const { ext } = sniffImage(buf);            // JPEG 就写 .jpg，不一律写 .png
  const rel = join("images", `${dreamId}.${ext}`);
  mkdirSync(IMAGE_DIR, { recursive: true });
  writeFileSync(join(DATA_DIR, rel), buf);
  return rel;
}
export function readImage(relPath) {
  const abs = join(DATA_DIR, relPath);
  if (!abs.startsWith(join(DATA_DIR, "images"))) throw new Error("非法图片路径");   // 防目录穿越
  if (!existsSync(abs)) return null;
  const buf = readFileSync(abs);
  return { buf, mime: sniffImage(buf).mime };
}
export function removeImage(relPath) {
  if (!relPath) return false;
  const abs = join(DATA_DIR, relPath);
  if (!abs.startsWith(join(DATA_DIR, "images"))) return false;
  if (!existsSync(abs)) return false;
  unlinkSync(abs);
  return true;
}

// ---------- dreams ----------
/**
 * 写入一个梦。image 传 base64/Buffer 就顺手落盘；不传就只写行。
 * palette 不存 —— 它是从 sketch_json 算出来的，读的时候现算。
 * has_colour 要存，因为以后要查「用了彩笔的梦是不是更少被重做」。
 */
export function insertDream({ userId, rawText, form, scene, image, seed, style, tags,
                              sketchJson, layout, hasColour, embedding, series, morphFromId, chat, chatRounds }) {
  const d = openDB();
  ensureUser(userId);
  const id = rid("dream");
  const imagePath = image ? writeImage(id, image) : null;
  d.prepare(`INSERT INTO dreams
    (id, user_id, created_at, raw_text, form_json, scene, image_path, seed, style, tags, embedding, sketch_json, layout, has_colour, series, morph_from_id, chat_json, chat_rounds)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, userId, nowMs(),
    rawText ?? null,
    form ? JSON.stringify(form) : null,
    scene ?? null,
    imagePath,
    Number.isInteger(seed) ? seed : null,
    style ?? null,
    Array.isArray(tags) ? JSON.stringify(tags) : (tags ?? null),
    embedding ? JSON.stringify(embedding) : null,     // 先留空，以后 recurrence 用
    sketchJson ? (typeof sketchJson === "string" ? sketchJson : JSON.stringify(sketchJson)) : null,
    layout ?? null,
    hasColour == null ? null : (hasColour ? 1 : 0),
    series ?? null,
    morphFromId ?? null,
    chat ? (typeof chat === "string" ? chat : JSON.stringify(chat)) : null,
    Number.isFinite(chatRounds) ? chatRounds : null,
  );
  return getDream(id);
}
export const getDream = (id) => openDB().prepare("SELECT * FROM dreams WHERE id = ?").get(id) || null;
export const listDreams = (userId, limit = 100) =>
  openDB().prepare("SELECT * FROM dreams WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, limit);

/** 画廊只看收藏过的。废稿留在库里但不出现在这里。 */
export const listSaved = (userId, limit = 200) =>
  openDB().prepare("SELECT * FROM dreams WHERE user_id = ? AND saved_at IS NOT NULL ORDER BY saved_at DESC LIMIT ?")
    .all(userId, limit);

/** 收藏：只有本人能标自己的梦。返回 null 表示不存在或不属于这个人。 */
export function markSaved(id, userId, extra = {}) {
  const d = openDB();
  const row = d.prepare("SELECT * FROM dreams WHERE id = ? AND user_id = ?").get(id, userId);
  if (!row) return null;
  // 收藏时可能带上生成之后才产生的东西（修订史、噩梦系列的首帧等）
  d.prepare("UPDATE dreams SET saved_at = ?, tags = COALESCE(?, tags), scene = COALESCE(?, scene), display_text = COALESCE(?, display_text) WHERE id = ?")
    .run(nowMs(),
      extra.tags ? (Array.isArray(extra.tags) ? JSON.stringify(extra.tags) : String(extra.tags)) : null,
      extra.scene ?? null, extra.displayText ?? null, id);
  return getDream(id);
}
/** 所有权校验：跨用户读图/删图一律当作不存在，不泄露「这个 id 存在」这件事 */
export const ownsDream = (id, userId) =>
  !!openDB().prepare("SELECT 1 FROM dreams WHERE id = ? AND user_id = ?").get(id, userId);

/**
 * 清理废稿：生成了但一直没收藏的。原图是 1920，不清会把磁盘吃满。
 * 【只提供原语，不自动调度】—— 什么时候清、留多久，由调用方决定。
 */
export function purgeUnsaved(olderThanMs = 24 * 3600 * 1000) {
  const d = openDB();
  const cutoff = nowMs() - olderThanMs;
  const rows = d.prepare("SELECT id, image_path FROM dreams WHERE saved_at IS NULL AND created_at < ?").all(cutoff);
  let files = 0;
  for (const r of rows) if (removeImage(r.image_path)) files++;
  const dreams = d.prepare("DELETE FROM dreams WHERE saved_at IS NULL AND created_at < ?").run(cutoff).changes;
  if (dreams) scrub();
  return { dreams, files };
}

// ---------- 删除：真删，没有软删 ----------
// secure_delete 负责把释放的页填零，但删掉的内容还可能留在 WAL 里，
// 所以每次删完都把 WAL 收干净。deleteUser 再补一次 VACUUM 重建文件，
// 确保「删号之后 grep 不到他的任何一句梦境原文」是真的成立。
function scrub({ vacuum = false } = {}) {
  try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch (e) { console.error("WAL 收尾失败:", e.message); }
  if (vacuum) { try { db.exec("VACUUM"); } catch (e) { console.error("VACUUM 失败:", e.message); } }
}

/** 删一个梦：整行 DELETE + 磁盘文件 unlink */
export function deleteDream(id) {
  const d = openDB();
  const row = getDream(id);
  if (!row) return { deleted: 0, files: 0 };
  const files = removeImage(row.image_path) ? 1 : 0;
  d.prepare("DELETE FROM dreams WHERE id = ?").run(id);
  scrub();
  return { deleted: 1, files };
}
/** 删一个用户：他名下所有梦 + 所有图片文件 + users 那行。metrics 一个字节都不动。 */
export function deleteUser(userId) {
  const d = openDB();
  const rows = d.prepare("SELECT id, image_path FROM dreams WHERE user_id = ?").all(userId);
  let files = 0;
  for (const r of rows) if (removeImage(r.image_path)) files++;
  const dreams = d.prepare("DELETE FROM dreams WHERE user_id = ?").run(userId).changes;
  d.prepare("DELETE FROM profiles WHERE user_id = ?").run(userId);   // 画像是这个人的东西，一起删
  const users = d.prepare("DELETE FROM users WHERE id = ?").run(userId).changes;
  scrub({ vacuum: true });   // 删号是彻底的：重建文件，不留残页
  return { dreams, users, files };
}

// ---------- metrics ----------
/** 只收白名单里的数字与枚举。传进来任何内容字段都直接抛，不是静默丢弃。 */
const METRIC_COLUMNS = ["valence", "intensity", "darkness", "style", "seed", "outcome", "revises", "rounds",
  "t_extract", "t_scene", "t_echo", "t_image", "t_critique", "t_redo", "t_server_total", "t_visitor",
  "critique_pass", "missing_count", "has_colour"];
export function insertMetric(row = {}) {
  const offending = Object.keys(row).filter(k => METRICS_FORBIDDEN.includes(k.toLowerCase()));
  if (offending.length) throw new Error(`metrics 不接受这些字段：${offending.join(", ")}（它不认识用户，也不记梦的内容）`);
  const d = openDB();
  const id = rid("m");
  const vals = METRIC_COLUMNS.map(c => {
    const v = row[c];
    if (v == null) return null;
    if (c === "style" || c === "outcome") return String(v).slice(0, 24);
    if (typeof v === "boolean") return v ? 1 : 0;
    return Number.isFinite(Number(v)) ? Number(v) : null;
  });
  d.prepare(`INSERT INTO metrics (id, created_at, ${METRIC_COLUMNS.join(", ")})
             VALUES (?, ?, ${METRIC_COLUMNS.map(() => "?").join(", ")})`).run(id, nowMs(), ...vals);
  return id;
}

// ---------- 孤儿文件（步骤 5 会用到，这里先提供原语）----------
/** 磁盘上有、但没有任何 dreams 行指向它的图片 */
export function findOrphanImages() {
  const d = openDB();
  const referenced = new Set(d.prepare("SELECT image_path FROM dreams WHERE image_path IS NOT NULL")
    .all().map(r => basename(r.image_path)));
  if (!existsSync(IMAGE_DIR)) return [];
  return readdirSync(IMAGE_DIR).filter(f => !referenced.has(f));
}
