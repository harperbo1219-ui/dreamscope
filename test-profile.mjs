// 画像测试（阶段一）。跑在临时库上，不碰真数据。
//   node test-profile.mjs
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const dir = mkdtempSync(join(tmpdir(), "ds-prof-"));
process.env.DATA_DIR = dir;
process.env.DB_PATH = join(dir, "t.db");
const S = await import("./storage.js");
const P = await import("./profile.js");

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✅ " + m); } else { fail++; console.log("  ❌ " + m); } };
const near = (a, b, e = 0.001) => a != null && Math.abs(a - b) < e;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const U = "guest_p1";

// ---------- 归一化 ----------
console.log("\n=== normMotif 归一化 ===");
ok(P.normMotif("  水  ") === "水", "去空格");
ok(P.normMotif("Ocean") === "ocean", "大小写");
ok(P.normMotif("樹林") === "树林", "繁转简（樹→树）");
ok(P.normMotif("媽媽") === "妈妈", "繁转简（媽→妈）");
ok(P.normMotif("Ｍｏｍ") === "mom", "全角转半角");
ok(P.normMotif("") === "" && P.normMotif(null) === "", "空值不炸");
ok(P.normMotif("森林") !== P.normMotif("树林"), "【v1 已知限制】森林 ≠ 树林，不做 embedding");

// ---------- 造数据 ----------
console.log("\n=== 造 8 个梦 ===");
const mk = (o) => S.insertDream({ userId: U, image: JPEG.toString("base64"), ...o });
const form = (v, i, setting, ents) => ({ valence: v, intensity: i, setting, entities: (ents || []).map(n => ({ name: n, kind: "creature" })) });

// 4 个 geometric：3 个收藏
const a1 = mk({ form: form(0.8, 0.3, "海边", ["猫"]), style: "geometric", series: "s1" });
const a2 = mk({ form: form(0.6, 0.4, "海边", []), style: "geometric", series: "s2" });
const a3 = mk({ form: form(-0.9, 0.8, "森林", ["黑影"]), style: "geometric", series: "s3" });
const a4 = mk({ form: form(0.2, 0.2, "水里", []), style: "geometric", series: "s4" });
for (const x of [a1, a2, a3]) S.markSaved(x.id, U);

// 2 个 doodle：1 个收藏，其中一个用了草图+彩笔
const b1 = mk({ form: form(0.5, 0.3, "海边", ["猫"]), style: "doodle", series: "s5",
  sketchJson: { strokes: [{ c: "#4a7c59", w: 8, p: [[0, 0], [10, 0]] }] }, hasColour: true });
const b2 = mk({ form: form(-0.5, 0.6, "教室", ["黑影"]), style: "doodle", series: "s6", hasColour: false });
S.markSaved(b1.id, U);

// 2 个 softfocus：0 个收藏
mk({ form: form(0.1, 0.1, "unclear", []), style: "softfocus", series: "s7" });
mk({ form: form(0.0, 0.2, "unclear", []), style: "softfocus", series: "s8" });

// s1 这一摞再加两张（模拟改了两次）
mk({ form: null, style: "geometric", series: "s1" });
mk({ form: null, style: "geometric", series: "s1" });

const p = P.updateProfile(U);
console.log("  画像:", JSON.stringify({ ...p, top_motifs: "见下" }));

// ---------- 断言 ----------
console.log("\n=== 计数与比率 ===");
ok(p.dream_count === 10, `dream_count=10（含 s1 那摞的两张改图）实际 ${p.dream_count}`);
ok(p.first_dream_at <= p.last_dream_at, "first/last 时间顺序正确");
ok(near(p.approve_rate_geometric, 3 / 6), `geometric 通过率 3/6=0.5  实际 ${p.approve_rate_geometric}`);
ok(near(p.approve_rate_doodle, 1 / 2), `doodle 通过率 1/2=0.5  实际 ${p.approve_rate_doodle}`);
ok(near(p.approve_rate_softfocus, 0), `softfocus 通过率 0/2=0  实际 ${p.approve_rate_softfocus}`);
ok(near(p.sketch_rate, 1 / 10), `草图比例 1/10  实际 ${p.sketch_rate}`);
ok(near(p.colour_rate, 1 / 2), `彩笔比例 1/2（分母只算「知道用没用」的两条）实际 ${p.colour_rate}`);
ok(near(p.avg_revises, 2 / 8), `平均改图次数 = 总改图2 / 8摞  实际 ${p.avg_revises}`);
ok(p.chat_open_rate === null, "没有任何梦提供过对话入口时 chat_open_rate 是 null，不编数字");

console.log("\n=== chat_open_rate（分母只算提供过入口的梦）===");
{
  const V = "guest_chat1";
  const c = (o) => S.insertDream({ userId: V, image: JPEG.toString("base64"), form: form(-0.9, 0.8, "黑暗", []), style: "doodle", ...o });
  c({ chatRounds: 0 });                       // 提供了没点
  c({ chatRounds: 0 });                       // 提供了没点
  c({ chatRounds: 3, chat: [{ role: "user", content: "x" }] });   // 点开聊了
  c({});                                       // 美梦：没提供过，不该进分母
  const q = P.updateProfile(V);
  ok(near(q.chat_open_rate, 1 / 3), `3 个提供入口的梦里 1 个点开 → 1/3  实际 ${q.chat_open_rate}`);
  ok(q.dream_count === 4, "分母是 3 不是 4 —— 没提供过入口的梦不参与");
  S.deleteUser(V);
}

console.log("\n=== 情绪基线 ===");
ok(near(p.avg_valence, (0.8 + 0.6 - 0.9 + 0.2 + 0.5 - 0.5 + 0.1 + 0.0) / 8),
  `avg_valence 只在有 form 的 8 条上算  实际 ${p.avg_valence}`);
ok(p.avg_intensity > 0 && p.avg_intensity < 1, `avg_intensity 在 [0,1]  实际 ${p.avg_intensity}`);

console.log("\n=== top_motifs ===");
{
  const m = JSON.parse(p.top_motifs);
  console.log("  ", JSON.stringify(m));
  const get = (t) => m.find(x => x.text === t);
  ok(get("海边") && get("海边").count === 3, `「海边」出现 3 次  实际 ${get("海边")?.count}`);
  ok(get("猫") && get("猫").count === 2, `「猫」出现 2 次  实际 ${get("猫")?.count}`);
  ok(get("黑影") && get("黑影").count === 2, "「黑影」出现 2 次");
  ok(!get("森林"), "只出现 1 次的「森林」被滤掉（阈值 ≥2）");
  ok(!m.some(x => x.text === "unclear"), "「unclear」被停用词滤掉——它多只是因为提取器没话说");
  ok(m.every(x => x.count >= 2), "全部 ≥2 次");
  ok(m.length <= 8, "最多 8 个");
  ok(m.every(x => x.last_at > 0 && x.kind), "每项都有 kind 和 last_at");
  for (let i = 1; i < m.length; i++) ok(m[i - 1].count >= m[i].count, `按次数降序（第${i}项）`) && i;
}

console.log("\n=== 边界 ===");
ok(P.computeProfile("guest_不存在") === null, "没有梦的用户返回 null，不写空行");
ok(P.updateProfile("guest_不存在") === null, "同上，也不写表");
{
  const p2 = P.updateProfile(U);
  ok(P.getProfile(U).dream_count === 10 && p2.updated_at >= p.updated_at, "重复更新是整行替换，不会累加");
  ok(S.openDB().prepare("SELECT COUNT(*) n FROM profiles").get().n === 1, "只有一行");
}
console.log("\n=== 删号时画像一起删，metrics 不动 ===");
{
  S.insertMetric({ valence: -0.5, style: "doodle", outcome: "approved" });
  const mBefore = S.openDB().prepare("SELECT COUNT(*) n FROM metrics").get().n;
  S.deleteUser(U);
  ok(P.getProfile(U) === null, "画像行被删掉了");
  ok(S.openDB().prepare("SELECT COUNT(*) n FROM metrics").get().n === mBefore, "metrics 一个字节没动");
}

S.closeDB();
rmSync(dir, { recursive: true, force: true });
console.log(`\n===== 画像：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
