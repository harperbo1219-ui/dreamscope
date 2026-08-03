// 把「代码之外的那两样东西」打包，交接给另一台机器。
//
//   node pack-for-handoff.mjs            → 生成 handoff/ 目录
//
// 代码走 git，这个脚本只管 git 里【故意没有】的两样：
//   一、data/          用户的梦和图片（.gitignore 里写着「绝不入库」）
//   二、config.env     密钥（同上）—— 单独打，别和 data 混在一个压缩包里发
//
// ⚠️【必须先 checkpoint】data/dreamscope.db 主文件几乎是空的，数据全在 -wal 里。
//    直接拷 .db 过去，对方打开是一个空画廊 —— CLAUDE.md 里记着这次事故。
import { DatabaseSync } from "node:sqlite";
import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const OUT = "handoff";
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 1 · 把 WAL 压回主库，再数一遍
const db = new DatabaseSync("data/dreamscope.db");
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
const n = db.prepare("select count(*) c from dreams").get().c;
const users = db.prepare("select count(distinct user_id) c from dreams").get().c;
db.close();
const files = fs.readdirSync("data/images").length;
console.log(`checkpoint 完成 · ${n} 个梦 / ${files} 张图 / ${users} 个身份`);
if (n !== files) console.log(`⚠️ 梦数和图数对不上（${n} vs ${files}）—— 有孤儿，先查清楚再发`);

// 2 · data 打包（图片占大头，压缩基本没用，但一个文件好传）
const dataZip = path.join(OUT, "dreamscope-data.tar.gz");
execSync(`tar -czf ${dataZip} data`, { stdio: "inherit" });
const mb = (fs.statSync(dataZip).size / 1048576).toFixed(0);
console.log(`data → ${dataZip}（${mb} MB）`);

// 3 · 密钥【单独一个文件】，不进上面那个包
fs.copyFileSync("config.env", path.join(OUT, "config.env"));
console.log(`密钥 → ${OUT}/config.env`);

fs.writeFileSync(path.join(OUT, "README.txt"),
`这两个文件【都不在 GitHub 上】，是故意的。

  config.env            密钥。单独发，别和下面那个压缩包走同一个渠道。
  dreamscope-data.tar.gz  ${n} 个梦 + ${files} 张图（${mb} MB）

对方拿到之后：
  1. git clone <仓库地址> && cd dreamscope && npm install
  2. 把 config.env 放进项目根目录
  3. tar -xzf dreamscope-data.tar.gz    （解出来是 data/，放在项目根目录）
  4. npm start
  5. 开 http://localhost:3000/app.html → 我 → 隐私，把身份串换成你给他的那一串

详细步骤和会踩的坑，见仓库里的「给朋友的说明.md」。
`);
console.log(`\n都在 ${OUT}/ 里了。密钥和数据【分开两个渠道发】。`);
