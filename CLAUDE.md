# DreamScope

说出一个梦 → AI 画成图 → 展开成万花筒。噩梦不回避：如实画下来，再由**用户自己说出结局**，
把那张图编辑成解法图。是一件互动装置作品（配 ESP32 陀螺仪/旋钮），不是一个 SaaS。

`server.js` 1772 行是全部后端；`kaleidoscope.html` 1297 行是主界面（原生 JS + WebGL，无框架）。

---

## 跑起来

```bash
cp config.env.example config.env    # 填 key，见文件内注释
npm start                            # → http://localhost:3000
```

`config.env` 里 **`DREAM_EXTRACT=on` 必须有**，否则走的是被取代的旧路径（`classifyDream`），
今天所有基于 `DreamForm` 的东西（连续暗度、分镜影子、逐幕情绪）都不生效。

页面：`/kaleidoscope.html` 装置本体 · `/reflect.html` 回看 · `/collage.html` 全部梦境拼贴。

## 测试

纯函数测试**不发网络请求**，改完随手跑：

```bash
node test-pure.mjs && node test-scenes.mjs && node test-motifs.mjs && node test-resolve.mjs
node --env-file=config.env test-storage.mjs      # 跑在临时库上，不碰真数据
node --env-file=config.env evals/classify.mjs    # 只发文字调用，40 秒，改 prompt 后必跑
```

固定评测集那 15 个梦有**两种跑法，梦一个都不减**（英文、含糊、彩笔那几个正是边界情况）：

```bash
node --env-file=config.env evals/run.mjs --no-image <改了什么>   # 快速：25 秒，约 1 美分
node --env-file=config.env evals/run.mjs <改了什么>              # 完整：出图 + 联系表，十几分钟，要花钱
```

**快速模式跑到 `buildScenePrompt` 为止就返回**（服务端认 `noImage:true` 这一个字段），
只比判定那七格：`valence / intensity / setting / entities / darkness / useNightmareStyle / offerChatGuide`。
改 UI、改路由、改阈值时用它 —— 出图对这七格没有任何影响，跑图纯属烧钱。
它**不写库、不落图片文件**，默认 4 路并发（`--jobs=N` 可调；出图那条路**绝不并发**，见下）。

两种模式的结果文件分开命名（`fast-*` / `eval-*`），各自跟自己那条线 diff ——
一次不出图的快跑要是顶掉了完整基线，下次完整跑会因为 `critique` 这一栏凭空多出一堆假变化。

`evals/*.mjs` 里带出图的（`run`（不加 `--no-image`）/ `doodle` / `resolve`）一次十几分钟、要花钱，
**跑的时候别同时在网页上生成** —— 会和你抢同一条代理，实测把一次出图从 41 秒拖到 115 秒。

交互和链路（点了有没有反应、断网会不会不吭声）脚本管不了，走 **`手动测试清单.md`** 人过一遍。
故意不做自动化 UI 测试：要抓的恰恰是「能点但感觉不对」。

---

## 骨架：模型判断，代码决策

这是整个项目最重要的一条。模型只负责它擅长的（读懂一段话、写一个画面），
**所有分支和阈值都在纯函数里**，可穷举、可测试、不漂移。

| 纯函数 | 在哪 | 决定什么 |
|---|---|---|
| `routeDream` | `dream-form.js` | 是不是噩梦、暗到什么程度、给不给对话入口 |
| `routeResolve` | `dream-form.js` | 对话够不够格收尾出解法图 |
| `routeScenes` | `dream-form.js` | 长梦切几幕、真的画几张（**目前只写日志**） |
| `resolveWarmth` / `resolveLevel` | `server.js` | 这次暖化到哪一档 |
| `darknessLevel` | `server.js` | warm / mild / dark 三档 |
| `cleanMotifs` | `server.js` | 飘散元素只许来自这个梦 |
| `sketchPalette` | `server.js` | 从笔迹算色相 |

**改阈值只改常量，不要在别处再写一个 if。** `NIGHTMARE_VALENCE = -0.3` 被
`routeDream` 和 `routeScenes` 共用，就是为了避免"整体判成噩梦、逐幕却一幕都不是"。

三层 prompt 分工（`server.js` 顶部）：
- `STYLES` 只讲**怎么画**（笔触、媒介）—— 判据：对每个名词问「这东西可能出现在某人的梦里吗？」会 → 是内容，拿掉
- `PALETTE` 只讲**什么颜色**
- `LINE` 只讲**线的松紧**（只有 doodle 有）
- `buildScene` 只讲**发生了什么** —— 它产出的文本三种画风共用，**一旦写"画成黑剪影"就会穿过去把画风层顶掉**

---

## 碰不得的几条

1. **`raw_text` 是用户说出来的原话，永不覆盖。** 补标点存在 `display_text`，画廊显示它，
   `rawDream` 一并回传。任何加工只能放旁边。
2. **`metrics` 表不许有 `user_id`，不许有任何内容字段。** `storage.js` 里 `METRICS_FORBIDDEN`
   会在插入时抛异常，开库时还会自查一遍。
3. **删除就是真删。** 整行 DELETE + `unlink` 图片文件，`PRAGMA secure_delete=ON`。
   没有软删。绕过 `deleteDream` 用裸 SQL 删行会留下孤儿图片（自检会报"梦数 ≠ 图数"）。
4. **解法图的结局必须来自用户原话。** `routeResolve` 要求 `evidence` 能在用户说过的话里
   找得到，引不出来就不许 resolved —— 这把"结局来自用户"从 prompt 里的自觉变成了代码强制。
5. **换图必先撤蜕变遮罩。** `hideMorphInPlace()` 在 `setBoth()` 里，所有换左格图片的路径都经过它。

---

## 供应商的实测限制（别再试一遍）

火山方舟 Seedream（`doubao-seedream-5-0`）：

- **忽略 `seed`** —— 同 seed 两次出图不一样，不要指望复现
- **忽略 `negative_prompt` 的内容** —— 未知参数会被静默吞掉（塞 `__nonsense__` 也返回 200）
- **没有 `strength` / `denoise`** —— img2img 的力度只能靠措辞分档（`SHAKE_PROMPT` / `RESOLVE_PROMPT` 就是这么做的）
- **`watermark` 必须显式设 `false`** —— 不给就在右下角烧「AI生成」，而这张图接着进 shader，水印会被镜像成一圈字
- **img2img 改得动颜色，改不动结构** —— "把火灭掉""让怪兽消失"做不到；"形状留着但不许是黑的"做得到

Edge TTS（`edge-tts.js`，非官方接口）：
- GEC token 必须用 **BigInt** 算（超过 JS 安全整数）
- `Sec-MS-GEC-Version` 有最低要求，实测 130/131 被拒、135/140 通过。哪天 403 了先来这里调高版本号

`temperature: 0` **不保证可复现** —— 实测同一段文字 `intensity` 会在 0.5/0.6 之间跳。

---

## 踩过的坑（每一个都花了真金白银才找到）

- **改动看着无害，副作用在别处。** 给 `extractDream` 的 schema 多加一个 `scenes` 字段，
  就把固定集 06 的 valence 从 −0.5 推到 −0.2、跨过噩梦线。所以分镜走**独立调用**。
  → 动 prompt / schema 之后**必跑 `evals/classify.mjs`**。
- **点名反而召唤。** `buildScene` 规则里写 `Name them plainly ("a friend", "a large dog")`，
  内容空的梦 5/5 次凭空多出一条狗和一个朋友。禁令要写进 `Avoid` 从句，不要出现在正面描述里。
- **截断处静默吃掉内容。** `buildScene` 曾只喂梦的前 200 字 —— 语音输入一说就上千字，
  后面全丢，模型没东西可画就自己编。现在 `DREAM_FOR_SCENE = 4000`。
- **守卫可能把功能悄悄关掉。** 补标点发出去 800 字却拿全文校验，
  于是长梦"逐字相同"永远不成立、静默丢弃。截断和校验必须对着同一段。
- **A/B 测错了条件等于没测。** 上面那条狗，我第一次 A/B 用「有内容的梦」测，0/6，
  就排除了例子的嫌疑 —— 实际它只在**内容空**时发作。
- **`<img>` 带不上自定义 header。** 画廊缩略图走的是浏览器原生请求，所以身份要**同时**写 cookie。
- **前端 `window.fetch` 被打了补丁自动注入 `X-Guest-Id`。** 在页面控制台里手写 header 会被覆盖 ——
  别在控制台跑 `/generate`，它一定挂在当前用户名下（我因此把测试梦存进了用户的真实画廊）。

---

## 数据

`data/dreamscope.db`（`node:sqlite`，零依赖）+ `data/images/`。**都不在 git 里。**
克隆下来是空画廊，要带数据得手动拷 `data/`。

身份是 `guest_xxxx` 存在 localStorage + cookie，**没有账号系统**——那串字就是钥匙。
反思页底部可以复制/换身份/新建。

库里有两批**我造的种子数据**（不是用户真实的梦），`series` 前缀可识别：
- `eval_*` —— 固定评测集补进去的，日期人为摊到 2/28–7/30，为了让反思页的色带/时间线有东西可看
- `demo_*` —— 补特性覆盖用的（草图/彩笔/改多次/噩梦→解法）。**其中三段对话是编的。**

想清掉：`DELETE FROM dreams WHERE series LIKE 'eval_%' OR series LIKE 'demo_%'`
（记得同时删图片文件，或者走 `deleteDream`）。

---

## 还没做完的

- **分镜（长梦多画面）只有影子层**：`extractScenes` + `routeScenes` 在记 `scene-shadow.jsonl`，
  **不驱动任何东西**，出图仍是一个梦一张图。等真实数据攒够再决定要不要建。
  已知待定：`SCENE_MAX_DRAWN=3` 会截掉第 4 幕，而结局常常正在最后一幕，
  届时可能该改成「首 + 尾 + 最强的一幕」。
- **`purgeUnsaved` 没有调度器** —— 没收藏的 1920 原图会一直堆在磁盘上。
- **WAL 不 checkpoint** —— 主库文件几乎是空的，数据全在 `-wal` 里。曾经出过 0 字节丢数据的事故。
- **画廊分组按时间+画风**，标签已停用（`tags` 列还在，只是不再写不再读）。
