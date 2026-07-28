// 存储层测试（步骤 1）。跑在临时库上，不碰真数据。
//   node test-storage.mjs
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const dir = mkdtempSync(join(tmpdir(), "ds-store-"));
process.env.DATA_DIR = dir;
process.env.DB_PATH = join(dir, "test.db");
const S = await import("./storage.js");

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✅ " + m); } else { fail++; console.log("  ❌ " + m); } };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

// ---------- 表结构 ----------
console.log("\n=== 表结构 ===");
const db = S.openDB();
const cols = (t) => db.prepare(`SELECT name FROM pragma_table_info(?)`).all(t).map(r => r.name);
{
  const u = cols("users"), d = cols("dreams"), m = cols("metrics");
  ok(["id", "created_at", "is_guest", "recovery_contact"].every(c => u.includes(c)), `users 列齐全：${u.join(",")}`);
  ok(["id", "user_id", "created_at", "raw_text", "form_json", "scene", "image_path", "seed", "style", "tags", "embedding"]
    .every(c => d.includes(c)), "dreams 任务书要求的列齐全");
  ok(["sketch_json", "layout", "has_colour"].every(c => d.includes(c)), "dreams 新增三列：sketch_json / layout / has_colour");
  ok(m.includes("has_colour"), "metrics 新增 has_colour");
  ok(!d.includes("deleted") && !d.includes("deleted_at") && !d.includes("is_deleted"), "dreams 没有软删标记（用户说删就是删）");
  ok(!d.includes("palette") && !d.includes("palette_json"), "palette 不单独存（从 sketch_json 现算）");
}
// ---------- 边界：metrics 不认识人、不记内容 ----------
console.log("\n=== 边界（这一条错了就是原则性问题）===");
{
  const m = cols("metrics").map(c => c.toLowerCase());
  ok(!m.includes("user_id"), "metrics 没有 user_id");
  ok(!S.METRICS_FORBIDDEN.some(f => m.includes(f)), `metrics 不含任何内容字段：${m.join(",")}`);
  let threw = false;
  try { S.insertMetric({ valence: -1, user_id: "guest_x" }); } catch { threw = true; }
  ok(threw, "insertMetric 传 user_id → 直接抛，不是静默丢弃");
  threw = false;
  try { S.insertMetric({ valence: -1, raw_text: "我梦见……" }); } catch { threw = true; }
  ok(threw, "insertMetric 传 raw_text → 直接抛");
  const id = S.insertMetric({ valence: -0.7, intensity: 0.8, darkness: 0.8, style: "doodle", seed: 42,
    outcome: "approved", revises: 2, t_image: 42127, critique_pass: true, missing_count: 1, has_colour: 1 });
  const row = db.prepare("SELECT * FROM metrics WHERE id = ?").get(id);
  ok(row.valence === -0.7 && row.critique_pass === 1 && row.has_colour === 1, "合法的数字与枚举正常写入（布尔转 0/1）");
  ok(S.assertMetricsClean().length > 0, "assertMetricsClean 通过");
}
// ---------- users ----------
console.log("\n=== users ===");
{
  const u1 = S.ensureUser("guest_abc");
  const u2 = S.ensureUser("guest_abc");
  ok(u1.id === "guest_abc" && u1.is_guest === 1, "首次见到就建行，is_guest=1");
  ok(u1.created_at === u2.created_at, "再次见到不重复建、不覆盖 created_at");
  ok(u1.recovery_contact === null, "recovery_contact 留空（以后接账号用）");
}
// ---------- dreams + 图片按真实格式落盘 ----------
console.log("\n=== dreams / 图片格式 ===");
let dreamA, dreamB;
{
  dreamA = S.insertDream({
    userId: "guest_abc", rawText: "我梦见在开满花的草地上打滚",
    form: { valence: 1, intensity: 0.7, entities: [] }, scene: "A sunlit meadow",
    image: JPEG.toString("base64"), seed: 20260728, style: "geometric", tags: ["light", "flower"],
    sketchJson: { w: 512, h: 512, strokes: [{ c: "#4a7c59", w: 8, p: [[0, 0], [10, 0]] }] },
    layout: "A large circle in the upper-left", hasColour: true,
  });
  ok(dreamA.image_path.endsWith(".jpg"), `JPEG 字节 → 写成 .jpg（实际 ${dreamA.image_path}）`);
  ok(existsSync(join(dir, dreamA.image_path)), "文件真的落到磁盘上了");
  ok(dreamA.has_colour === 1 && dreamA.layout.includes("upper-left"), "has_colour / layout 存进去了");
  ok(JSON.parse(dreamA.sketch_json).strokes.length === 1, "sketch_json 存的是笔迹");
  ok(dreamA.embedding === null, "embedding 先留空");

  dreamB = S.insertDream({ userId: "guest_abc", rawText: "另一个梦", image: PNG.toString("base64"), hasColour: false });
  ok(dreamB.image_path.endsWith(".png"), `PNG 字节 → 写成 .png（实际 ${dreamB.image_path}）—— 不是一律 .png，也不是一律 .jpg`);
  ok(dreamB.has_colour === 0, "没用彩笔 → has_colour=0");

  const back = S.readImage(dreamA.image_path);
  ok(back.mime === "image/jpeg" && back.buf.equals(JPEG), "读回来字节一致、MIME 正确");
  ok(S.listDreams("guest_abc").length === 2, "按用户列出两条");
  for (const evil of ["../../../etc/passwd", "../dreamscope.db", "images/../../config.env"]) {
    let threw = false; try { S.readImage(evil); } catch { threw = true; }
    ok(threw, `目录穿越被拒绝：${evil}`);
  }
  ok(S.readImage("images/does-not-exist.jpg") === null, "库内但不存在的文件返回 null，不抛");
}
// ---------- 收藏标记 / 所有权 / 废稿清理 ----------
console.log("\n=== saved_at（生成即写行，收藏才进画廊）===");
{
  ok(dreamA.saved_at === null, "刚生成的梦 saved_at 为 NULL（还没收藏）");
  ok(S.listSaved("guest_abc").length === 0, "画廊此刻是空的——废稿不占位");
  const saved = S.markSaved(dreamA.id, "guest_abc", { tags: ["light", "flower"] });
  ok(saved && saved.saved_at > 0, "收藏后 saved_at 有值");
  ok(S.listSaved("guest_abc").length === 1, "画廊里出现一条");
  ok(S.listDreams("guest_abc").length === 2, "listDreams 仍能看到全部（含废稿）");

  ok(S.markSaved(dreamA.id, "guest_别人") === null, "别人不能收藏我的梦");
  ok(S.ownsDream(dreamA.id, "guest_abc") === true && S.ownsDream(dreamA.id, "guest_别人") === false,
    "ownsDream 正确区分归属");
  ok(S.markSaved("dream_不存在", "guest_abc") === null, "不存在的 id 返回 null，不抛");
}
console.log("\n=== purgeUnsaved（1920 原图不清会吃满磁盘）===");
{
  S.markSaved(dreamB.id, "guest_abc");        // 留给后面的删除测试，先收藏免得被当废稿清掉
  const throwaway = S.insertDream({ userId: "guest_abc", rawText: "一张废稿", image: JPEG.toString("base64") });
  const before = S.listDreams("guest_abc").length;
  const r0 = S.purgeUnsaved(24 * 3600 * 1000);
  ok(r0.dreams === 0, "刚生成的废稿还没到期，不清");
  const r1 = S.purgeUnsaved(-1);              // 阈值设成未来 = 全部到期
  ok(r1.dreams === 1 && r1.files === 1, `到期的废稿被清掉（${r1.dreams} 行 + ${r1.files} 文件）`);
  ok(S.getDream(throwaway.id) === null, "废稿那条没了");
  ok(S.listSaved("guest_abc").length === 2, "收藏过的不受影响");
  ok(S.listDreams("guest_abc").length === before - 1, "只少了废稿那条");
}

// ---------- 删除是真删 ----------
console.log("\n=== 删除（真删，不留软删）===");
{
  const before = readdirSync(join(dir, "images")).length;
  const r = S.deleteDream(dreamB.id);
  ok(r.deleted === 1 && r.files === 1, "删一个梦：行删掉 + 图片文件删掉");
  ok(S.getDream(dreamB.id) === null, "查不到了");
  ok(readdirSync(join(dir, "images")).length === before - 1, "磁盘上少了一个文件");

  S.insertDream({ userId: "guest_abc", rawText: "第三个梦", image: JPEG.toString("base64") });
  const metricsBefore = db.prepare("SELECT COUNT(*) n FROM metrics").get().n;
  const del = S.deleteUser("guest_abc");
  ok(del.users === 1 && del.dreams === 2 && del.files === 2, `删用户：${del.dreams} 个梦 + ${del.files} 个文件 + users 行`);
  ok(S.listDreams("guest_abc").length === 0, "该用户名下没有梦了");
  ok(db.prepare("SELECT COUNT(*) n FROM metrics").get().n === metricsBefore, "metrics 一个字节都没动（它不认识这个人）");
  ok(readdirSync(join(dir, "images")).length === 0, "没有留下孤儿图片");
  ok(S.findOrphanImages().length === 0, "findOrphanImages 也确认没有孤儿");
}
// ---------- 删除后 grep 不到原文 ----------
console.log("\n=== 删除后数据库里 grep 不到梦境原文 ===");
{
  S.closeDB();
  const raw = readFileSync(process.env.DB_PATH);
  const wal = existsSync(process.env.DB_PATH + "-wal") ? readFileSync(process.env.DB_PATH + "-wal") : Buffer.alloc(0);
  const hay = Buffer.concat([raw, wal]).toString("utf8");
  for (const s of ["我梦见在开满花的草地上打滚", "另一个梦", "第三个梦", "A sunlit meadow"]) {
    ok(!hay.includes(s), `库文件里搜不到「${s}」`);
  }
}
// ---------- 幂等：对已有库反复开 ----------
console.log("\n=== 幂等 ===");
{
  const d2 = S.openDB();
  const cols2 = (t) => d2.prepare(`SELECT name FROM pragma_table_info(?)`).all(t).map(r => r.name);
  ok(cols2("dreams").filter(c => c === "sketch_json").length === 1, "重复开库不会把列加两次");
  S.closeDB();
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n===== 存储层：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
