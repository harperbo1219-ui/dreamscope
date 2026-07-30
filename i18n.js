// ============================================================
//  中英文词表。一处定义，两个页面共用（kaleidoscope.html / reflect.html）。
//
//  ⚠️ 这个开关只切【界面语言】。向导回复的语言仍然跟着【梦本身的语言】走
//     （currentLang，由 extractDream 判定）—— 用英文讲的梦得到英文回应，
//     这是原来就有的原则，不该被界面语言覆盖。
//     语音音色同理：跟梦走，不跟界面走。
// ============================================================
const DICT = {
  // ---- 顶部输入区 ----
  title:        ["DreamScope · 图片万花筒", "DreamScope · Image Kaleidoscope"],
  dreamPh:      ["描述你的梦…例如：黄昏的海边，一只猫坐在旧木船上看星星",
                 "Describe your dream… e.g. a cat on an old boat at dusk, watching the stars"],
  btnMic:       ["🎤 说", "🎤 Speak"],
  btnSketch:    ["✏️ 画几笔", "✏️ Sketch"],
  btnGen:       ["✦ 生成并展开", "✦ Generate"],
  btnReply:     ["💬 回应", "💬 Reply"],
  styleLabel:   ["画风", "Style"],
  styleRandom:  ["🎲 随机", "🎲 Random"],
  styleGeo:     ["◈ 几何拼贴", "◈ Geometric"],
  styleDoodle:  ["✎ 手绘涂鸦", "✎ Doodle"],
  styleSoft:    ["◍ 柔焦梦雾", "◍ Soft focus"],

  // ---- 草图区 ----
  sketchHint1:  ["画出<b>东西在哪、多大、谁压着谁</b>——语言说不清的那一维。<br>只作<b>构图参考</b>，画风仍由系统决定，不会照抄你的线条。",
                 "Draw <b>where things are, how big, what overlaps what</b> — the dimension words can't carry.<br>Layout reference only; the style stays the system's, your strokes won't be copied."],
  sketchHint2:  ["用<b>墨黑</b>画 = 只说构图，颜色仍由系统决定；换<b>彩笔</b> = 这几个颜色成为画面主色调（明暗仍跟着梦的情绪走）。",
                 "Draw in <b>black</b> = layout only, colour stays the system's. Use <b>coloured pens</b> = those colours become the image's palette (lightness still follows the dream's mood)."],
  sketchClear:  ["清空重画", "Clear"],
  sketchUndo:   ["↶ 撤一笔", "↶ Undo"],
  sketchRedo:   ["🖌 按这张草图重排", "🖌 Rearrange to this sketch"],
  penLabel:     ["笔", "Pen"],

  // ---- 主区 ----
  hintStart:    ["写下梦境，点「生成并展开」——左边是 AI 原图，右边自动展开成万花筒",
                 "Write a dream and press Generate — the raw image on the left, the kaleidoscope on the right"],
  capRaw:       ["梦境底图 · 原图", "Dream image · raw"],
  capMorph:     ["噩梦 → 解法 · 循环播放（点击重播）", "Nightmare → resolution · looping (click to replay)"],
  capKaleido:   ["万花筒效果", "Kaleidoscope"],
  capVideo:     ["梦境动画", "Dream animation"],
  btnTTS:       ["🔊 语音", "🔊 Voice"],
  btnMute:      ["🔇 静音", "🔇 Muted"],
  btnReflect:   ["🪞 你记录过的梦", "🪞 Dreams you've kept"],
  btnSave:      ["💾 收藏", "💾 Keep"],
  btnContinue:  ["🧵 继续这个梦", "🧵 Continue this dream"],
  shakeLabel:   ["摇一摇（无硬件时）", "Shake (no hardware needed)"],
  shakeLight:   ["〰️ 轻晃", "〰️ Light"],
  shakeMid:     ["💫 中等", "💫 Medium"],
  shakeHard:    ["💥 用力", "💥 Hard"],
  hintDrag:     ["也可以把图片<b>拖到右边圆盘</b>里换图 · 在圆盘上<b>左右拖动 = 旋转万花筒</b>",
                 "You can also <b>drag an image onto the disc</b> to replace it · <b>drag left/right on the disc to rotate</b>"],
  galTitle:     ["我的收藏", "Kept dreams"],
  galClear:     ["清空", "Clear all"],

  // ---- 噩梦流程 ----
  nmOffer:      ["🌙 想聊聊这个梦吗？一起把它带向一个好结局",
                 "🌙 Want to talk about this dream? Let's take it somewhere better together"],
  nmSlow:       ["🌙 （网络有点慢，再试一次…）", "🌙 (network is slow, trying again…)"],
  nmRetry:      ["↻ 重试刚才那句", "↻ Retry that message"],
  nmOfferTip:   ["点了才开始；这个梦会由你自己带向结局", "Click to begin; you'll be the one who takes this dream to its ending"],

  // ---- 状态文案 ----
  stEmpty:      ["先写点梦境吧～", "Write a dream first"],
  stEmptyChat:  ["说点什么吧——它在听", "Say something — it's listening"],
  stGen:        ["正在抽风格、生成底图…（约 60 秒）", "Choosing a style and painting… (about 60s)"],
  stGenSketch:  ["正在抽风格、读你的草图、生成底图…（约 60 秒）", "Reading your sketch and painting… (about 60s)"],
  stRevise:     ["正在按你的意见修订…（约 30 秒）", "Revising as you asked… (about 30s)"],
  stReSketch:   ["正在按你画的新构图重排…（约 30 秒）", "Rearranging to your new sketch… (about 30s)"],
  stContinue:   ["正在延续这个梦…（约 30 秒）", "Continuing this dream… (about 30s)"],
  stResolving:  ["✨ 正在把梦引向你说的结局…（约 30 秒）", "✨ Taking the dream toward the ending you described… (about 30s)"],
  stReady:      ["底图已生成 — 满意就点「💾 收藏」批准，右边才展开万花筒",
                 "Image ready — press Keep to approve; only then does the kaleidoscope open"],
  stNightmareMust:["这个梦有点吓人——已把它如实画下（左）。点下面开始，我们一起把它带向一个好结局。",
                 "This one is frightening — it's been drawn as it is. Start below, and we'll take it somewhere better together."],
  stInChat:     ["聊聊吧。结局由你说出来，我只是跟着你走。",
                 "Let's talk. The ending comes from you — I only follow."],
  stSaved:      ["✓ 已批准收藏，万花筒展开", "✓ Kept and approved — the kaleidoscope opens"],
  stMorphing:   ["✨ 解法梦境已生成 —— 左边正在循环播放这个梦的变化。点「💾 收藏」，它就进入万花筒",
                 "✨ The resolution is here — the change is looping on the left. Press Keep and it enters the kaleidoscope"],
  stSavedOnly:  ["✓ 已收藏（点画廊可重新展开）", "✓ Kept (open it again from the gallery)"],

  // ---- 【只用来念的文案】不显示在屏幕上 ----
  // 为什么不直接念 stReady / 修订完成那几句：那些是【状态播报】（"底图已生成"、
  // "第 2/3 次修订完成"），用户明确说过语音不要报这种。语音的职责是让不看字的人
  // 也知道【现在可以做什么选择】—— 所以这里只说选项，一个字都不提图好了没好。
  spCanChange:  ["想改就直接说出来要改什么，满意就收藏它",
                 "Just say what you'd like changed — or keep it if you like it"],
  spChanged:    ["改好了。可以再说一次要改什么，也可以现在收藏",
                 "Changed. Say another change, or keep it now"],
  stNoBase:     ["先生成或载入一张底图，再收藏", "Generate or load an image first"],
  stErr:        ["出错了：", "Something went wrong: "],
  stKeyHint:    ["提醒一次：你的梦挂在这台设备的一串身份字上。点「🪞 你记录过的梦」可以看到并抄走它——换设备或清缓存前记得带上。",
                 "One reminder: your dreams are tied to an ID string on this device. Open “Dreams you've kept” to see and copy it — take it with you before switching devices or clearing your browser."],

  // ---- 反思页 ----
  rTitle:       ["你记录过的梦", "Dreams you've kept"],
  rBack:        ["← 回到装置", "← Back to the installation"],
  rBandH:       ["情绪色带", "Mood band"],
  rBandSub:     ["每一格是一个梦，按时间排列。颜色偏冷或偏暖来自梦本身的情绪，浓淡来自它的强度。",
                 "One cell per dream, in time order. Cool or warm comes from the dream's feeling; depth from its intensity."],
  rMotifH:      ["反复出现的意象", "Recurring imagery"],
  rMotifNone:   ["还没有反复出现的意象。", "Nothing has recurred yet."],
  rMosaicH:     ["全部作品", "Everything"],
  rTlH:         ["时间线", "Timeline"],
  rTlSub:       ["有梦的日子是深色。空白的日子就是空白。", "Days with a dream are dark. Empty days stay empty."],
  rReflectH:    ["一段观察", "An observation"],
  rEmpty:       ["还没有记录过梦。", "No dreams kept yet."],
  rGoSay:       ["去说一个", "Go tell one"],
  rUnsaved:     ["未收藏", "not kept"],
  rRaw:         ["原图", "original"],
  rNth:         ["第 %s 次", "revision %s"],
  rMorphFrom:   ["噩梦首帧", "nightmare frame"],
  rTimesN:      ["出现过 %s 次", "appeared %s times"],
  rLastAt:      ["最近一次 %s", "last seen %s"],
  rChatH:       ["那次对话", "That conversation"],
  rChatNone:    ["提供了对话，但没有点开。", "The conversation was offered, but not opened."],
  rChatRounds:  ["%s 轮", "%s rounds"],
  rChatMe:      ["我", "me"],
  rChatGuide:   ["向导", "guide"],
  rRevisedN:    ["这个梦被改过 %s 次。", "This dream was revised %s times."],
  rCopy:        ["复制", "Copy"],
  rCopied:      ["已复制 ✓", "Copied ✓"],
  rRestore:     ["用它找回", "Restore with this"],
  rRestorePh:   ["在新设备上粘贴那串字，找回你的梦", "Paste that string on a new device to get your dreams back"],
  rKeyWarn:     ["注意：拿到这串字的人就能看到这些梦。它是钥匙，不是用户名。",
                 "Note: anyone with this string can see these dreams. It's a key, not a username."],
  rKeyNote:     ["把它抄在安全的地方。账号功能还没做，这串字暂时就是你的账号。",
                 "Copy it somewhere safe. There are no accounts yet — this string is your account for now."],

  // ---- 相对时间 ----
  tToday:       ["今天", "today"],
  tYesterday:   ["昨天", "yesterday"],
  tDays:        ["%s 天前", "%s days ago"],
  tWeeks:       ["%s 周前", "%s weeks ago"],
  tMonths:      ["%s 个月前", "%s months ago"],
};

const LANG_KEY = "ds_lang";
// 默认跟浏览器：中文环境用中文，其余一律英文
let LANG = localStorage.getItem(LANG_KEY) || (/^zh/i.test(navigator.language || "") ? "zh" : "en");

function T(key, ...args) {
  const e = DICT[key];
  if (!e) return key;                       // 缺词条就把 key 显出来，宁可难看也别静默
  let s = e[LANG === "en" ? 1 : 0] ?? e[0];
  for (const a of args) s = s.replace("%s", a);
  return s;
}
const getLang = () => LANG;
function setLang(l) {
  LANG = (l === "en") ? "en" : "zh";
  localStorage.setItem(LANG_KEY, LANG);
  applyI18n();
  document.dispatchEvent(new CustomEvent("langchange", { detail: LANG }));
}
/** 把所有带 data-i18n 的静态节点刷一遍 */
function applyI18n() {
  document.documentElement.lang = LANG === "en" ? "en" : "zh";
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const k = el.dataset.i18n;
    if (el.dataset.i18nHtml !== undefined) el.innerHTML = T(k); else el.textContent = T(k);
  }
  for (const el of document.querySelectorAll("[data-i18n-ph]")) el.placeholder = T(el.dataset.i18nPh);
  for (const el of document.querySelectorAll("[data-i18n-title]")) el.title = T(el.dataset.i18nTitle);
}
/** 语言切换按钮：插到指定容器里 */
function mountLangToggle(container) {
  const b = document.createElement("button");
  b.id = "bLang";
  const render = () => { b.textContent = getLang() === "en" ? "中文" : "EN"; b.title = getLang() === "en" ? "切换到中文" : "Switch to English"; };
  b.onclick = () => { setLang(getLang() === "en" ? "zh" : "en"); render(); };
  render();
  container.appendChild(b);
  return b;
}

/**
 * 按【指定语言】取词条。
 *
 * 为什么需要它：这个开关只切界面语言，但【向导对做梦的人说的话】始终跟着
 * 梦本身的语言走（见文件顶部那条原则）。用中文讲的梦，哪怕界面切成英文，
 * 「想聊聊这个梦吗」也该是中文——它是说给梦者听的，不是界面装饰。
 * 语音同理：音色按念的内容挑，所以文字先对了，语音自然就对。
 *
 * T() 仍然管界面；TL() 只用在向导的话上。
 */
function TL(lang, key, ...args) {
  const e = DICT[key];
  if (!e) return key;
  let s = e[lang === "en" ? 1 : 0] ?? e[0];
  for (const a of args) s = s.replace("%s", a);
  return s;
}
