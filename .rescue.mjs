// 抢救：磁盘上还有 23 张图，但数据库空了。把图重新登记进库，
// 至少让画面回到画廊里。梦境原文与标签随库一起没了，不编造。
import { readdirSync, statSync } from "fs";
import { openDB, ensureUser } from "./storage.js";
const U = process.argv[2];
if (!/^guest_[A-Za-z0-9_-]{6,64}$/.test(U || "")) { console.log("用法: node .rescue.mjs <guest_id>"); process.exit(1); }
const d = openDB(); ensureUser(U);
const files = readdirSync("data/images").filter(f => /\.(jpg|png|webp|gif)$/i.test(f));
let n = 0;
for (const f of files) {
  const id = f.replace(/\.[^.]+$/, "");
  if (d.prepare("SELECT 1 FROM dreams WHERE id=?").get(id)) continue;
  const at = statSync("data/images/" + f).mtimeMs;
  d.prepare(`INSERT INTO dreams (id,user_id,created_at,image_path,saved_at,raw_text)
             VALUES (?,?,?,?,?,?)`).run(id, U, Math.round(at), "images/" + f, Math.round(at), null);
  n++;
}
console.log(`已重新登记 ${n} 张图（原文与标签无法恢复，留空）`);
