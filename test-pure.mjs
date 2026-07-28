// 纯函数测试：零 API 调用、零费用，一秒跑完。
//   node --env-file=config.env test-pure.mjs
//
// 【不碰 evals/】那是冻结的图像评测集，动它就让历史基线作废。
// 这里只测不需要出图、不需要模型的东西：sketchPalette 与 sniffImage。
//
// 关键：函数从【生产文件本身】导入（NO_LISTEN=1 让 server.js 只导出不起服务）。
// 在测试里重写一份的话，重写的那份能过、线上照样是坏的。
process.env.NO_LISTEN = "1";
const S = await import("./server.js");

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✅ " + m); } else { fail++; console.log("  ❌ " + m); } };
// 只在失败时打明细，通过时保持一行
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b),
  JSON.stringify(a) === JSON.stringify(b) ? m : `${m}\n       实际 ${JSON.stringify(a)}\n       期望 ${JSON.stringify(b)}`);

// 造笔画：一条 n 段的直线，每段 10px，所以长度 = (n-1)*10
const line = (n) => Array.from({ length: n }, (_, i) => [i * 10, 0]);
const st = (c, w, p) => ({ c, w, p });
const sk = (...strokes) => ({ w: 512, h: 512, bg: "#e9e7df", strokes });
const names = (r) => r.palette.map(p => `${p.name}:${p.share}`);

// ================= sketchPalette =================
console.log("\n=== sketchPalette（占比 = 长度×笔宽 / 全部墨迹；分母含黑色）===");

{ // 1. 只有黑 —— 黑是弃权，不表达颜色意见
  const r = S.sketchPalette(sk(st("#15171f", 8, line(20))));
  eq([names(r), r.hasColour], [[], false], "只有黑 → 调色板为空、hasColour=false（颜色仍归九宫格）");
}
{ // 2. 绿一大笔 + 琥珀一小笔
  const r = S.sketchPalette(sk(st("#4a7c59", 8, line(30)), st("#e8a33d", 8, line(12))));
  ok(r.hasColour === true, "绿大笔+琥珀小笔 → hasColour=true");
  ok(r.palette[0].name === "deep green" && r.palette[1].name === "amber", "顺序按占比：deep green 在前，amber 在后");
  ok(r.palette[0].share > r.palette[1].share && Math.abs(r.palette[0].share + r.palette[1].share - 1) < 0.02,
    `占比之和≈1 且主色更大  实际 ${JSON.stringify(names(r))}`);
}
{ // 3. 大片黑 + 手滑一个绿点 —— 这条是 5% 规则存在的理由
  const r = S.sketchPalette(sk(st("#15171f", 8, line(200)), st("#4a7c59", 8, [[5, 5]])));
  eq([names(r), r.hasColour], [[], false],
    "大片黑 + 手滑一个绿点 → 绿点被丢弃（分母含黑色，所以它只占极小比例）");
}
{ // 4. 橡皮 + 蓝笔 —— 橡皮不是墨迹
  const r = S.sketchPalette(sk(st("#e9e7df", 30, line(100)), st("#3b6ea5", 8, line(20))));
  eq([names(r), r.hasColour], [["deep blue:1"], true],
    "橡皮涂一大片 + 蓝一笔 → 橡皮完全不算，deep blue 占满");
}
{ // 5. 未知 hex —— 前端画笔表漂移时，颜色意见必须被忽略而不是乱认
  const r = S.sketchPalette(sk(st("#123456", 8, line(30))));
  eq([names(r), r.hasColour], [[], false], "未知 hex（前端表漂移）→ 忽略，不猜名字");
}

// —— 边界（这些都真实发生过或很容易发生）——
console.log("\n--- sketchPalette 边界 ---");
eq(S.sketchPalette(null).palette, [], "null 输入不抛");
eq(S.sketchPalette(undefined).palette, [], "undefined 输入不抛");
eq(S.sketchPalette({}).palette, [], "没有 strokes 字段不抛");
eq(S.sketchPalette({ strokes: "不是数组" }).palette, [], "strokes 不是数组不抛");
eq(S.sketchPalette(sk(st("#4a7c59", 8, []))).palette, [], "空点列不抛，也不算墨迹");
{
  const r = S.sketchPalette(sk(st("#4a7c59", 8, [[10, 10]])));
  ok(r.hasColour === true && r.palette[0].share === 1, "单点也算一笔（按一个笔头的量），不当成 0 长度");
}
{ // 最多三种
  const r = S.sketchPalette(sk(
    st("#4a7c59", 8, line(40)), st("#e8a33d", 8, line(30)),
    st("#c25b4e", 8, line(20)), st("#8c6bb1", 8, line(10))));
  ok(r.palette.length === 3, `四种颜色只取前三  实际 ${r.palette.length} 种：${names(r)}`);
  ok(!names(r).some(n => n.startsWith("muted purple")), "被截掉的是占比最小的那一种");
}
{ // 大小写：前端可能送大写 hex
  const r = S.sketchPalette(sk(st("#4A7C59", 8, line(30))));
  ok(r.hasColour === true && r.palette[0].name === "deep green", "hex 大小写不敏感");
}
{ // 笔宽参与占比：细长笔 vs 粗短笔
  const thin = S.sketchPalette(sk(st("#4a7c59", 2, line(50)), st("#e8a33d", 20, line(11))));
  ok(thin.palette[0].name === "amber", `笔宽计入占比：粗短的 amber 压过细长的 green  实际 ${names(thin)}`);
}
ok(S.PENS.filter(p => p.name).length === 7, `有名字的彩笔 7 支（墨黑与橡皮弃权）  实际 ${S.PENS.filter(p => p.name).length}`);
ok(new Set(S.PENS.map(p => p.hex.toLowerCase())).size === S.PENS.length, "画笔 hex 无重复");

// ================= sniffImage =================
console.log("\n=== sniffImage（按实际字节判断，不信扩展名、不信我们贴的标签）===");
const b64of = (bytes) => Buffer.from(bytes).toString("base64");
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
const RIFF_WAV = [0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45];

eq(S.sniffImage(Buffer.from(JPEG)).ext, "jpg", "JPEG 字节 → jpg");
eq(S.sniffImage(Buffer.from(PNG)).ext, "png", "PNG 字节 → png");
eq(S.sniffImage(Buffer.from(GIF)).ext, "gif", "GIF 字节 → gif");
eq(S.sniffImage(Buffer.from(WEBP)).ext, "webp", "RIFF+WEBP → webp");
eq(S.sniffImage(Buffer.from(RIFF_WAV)).ext, "jpg", "RIFF 但不是 WEBP（如 WAV）→ 不误判成 webp");
eq(S.sniffImage(b64of(JPEG)).mime, "image/jpeg", "base64 字符串也能嗅探");
eq(S.sniffImage(b64of(PNG)).mime, "image/png", "base64 的 PNG");
eq(S.sniffImage("data:image/png;base64," + b64of(JPEG)).mime, "image/jpeg",
  "【核心】贴着 png 标签的 JPEG → 按字节判为 jpeg，不信标签");
ok(S.sniffImage(b64of([1, 2, 3, 4, 5, 6])).guessed === true, "认不出时 guessed=true（回退 jpeg，供应商现状）");
ok(S.sniffImage(null).guessed === true && S.sniffImage(undefined).guessed === true, "null/undefined 不抛");
ok(S.sniffImage("").guessed === true, "空字符串不抛");
eq(S.dataURL(b64of(JPEG)).slice(0, 22), "data:image/jpeg;base64", "dataURL() 贴的是嗅探出来的 MIME");
eq(S.dataURL(b64of(PNG)).slice(0, 21), "data:image/png;base64", "dataURL() 对真 PNG 贴 png");

// 真实样本：拿仓库里实际生成过的图来验（有就验，没有就跳过）
{
  const { existsSync, readFileSync, readdirSync } = await import("fs");
  const dir = "evals/results/shots";
  if (existsSync(dir)) {
    const files = readdirSync(dir).filter(f => /\.(png|jpg|jpeg|webp|gif)$/i.test(f));
    if (files.length) {
      const got = files.map(f => S.sniffImage(readFileSync(`${dir}/${f}`)).ext);
      const uniq = [...new Set(got)];
      ok(uniq.length >= 1 && !uniq.includes(undefined),
        `真实样本 ${files.length} 张全部识别成功：${uniq.join("/")}（文件名后缀是 ${[...new Set(files.map(f => f.split(".").pop()))].join("/")}）`);
    }
  }
}

console.log(`\n===== 纯函数：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
