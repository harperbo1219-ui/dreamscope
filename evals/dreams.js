// ============================================================
//  DreamScope 固定评测集 —— 冻结，以后不再改动。
//  改动这个文件 = 让所有历史基线作废，届时请新建 dreams-v2.js。
//
//  15 个梦：3 明确美梦 · 3 焦虑梦 · 3 明确噩梦 · 2 英文 · 2 含糊 · 2 带草图
//  风格全部强制指定（不随机），seed 固定 —— 变量只剩下代码本身。
//  与用户数据无关：不从画廊取梦，不读 localStorage，不读 metrics。
// ============================================================
import { encodePNG } from "./imglib.mjs";

export const SEED = 20260728;          // 冻结的 seed
export const IMAGE_SIZE = "1920x1920"; // 冻结的出图尺寸（Seedream 的下限）

// ---------- 两张写死的草图：用代码画，不依赖任何外部文件 ----------
// 只给构图信息（谁在哪、多大），这正是草图通道该做的事。
function blankSketch(W = 512) {
  const b = Buffer.alloc(W * W * 4);
  for (let i = 0; i < W * W; i++) { b[i * 4] = 233; b[i * 4 + 1] = 231; b[i * 4 + 2] = 223; b[i * 4 + 3] = 255; }
  return b;
}
const ink = (b, W, x, y, r = 3) => {
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    if (dx * dx + dy * dy > r * r) continue;
    const px = Math.round(x + dx), py = Math.round(y + dy);
    if (px < 0 || py < 0 || px >= W || py >= W) continue;
    const d = (py * W + px) * 4; b[d] = 40; b[d + 1] = 40; b[d + 2] = 45;
  }
};
const stroke = (b, W, x1, y1, x2, y2) => {
  const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1));
  for (let i = 0; i <= n; i++) ink(b, W, x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n);
};
const circle = (b, W, cx, cy, rad) => {
  const n = Math.ceil(2 * Math.PI * rad);
  for (let i = 0; i <= n; i++) ink(b, W, cx + rad * Math.cos(i / n * 2 * Math.PI), cy + rad * Math.sin(i / n * 2 * Math.PI));
};
function toURL(b, W) { return "data:image/png;base64," + encodePNG(b, W, W).toString("base64"); }

// 草图 A：左上一个大圆（日/月），右下一条斜线（地平线/路）
function sketchA() {
  const W = 512, b = blankSketch(W);
  circle(b, W, W * 0.28, W * 0.28, W * 0.16);
  stroke(b, W, W * 0.10, W * 0.82, W * 0.92, W * 0.58);
  return toURL(b, W);
}
// 草图 B：正中一个竖长方形（门/窗），两侧各一条竖线
function sketchB() {
  const W = 512, b = blankSketch(W);
  const x1 = W * 0.40, x2 = W * 0.60, y1 = W * 0.22, y2 = W * 0.80;
  stroke(b, W, x1, y1, x2, y1); stroke(b, W, x1, y2, x2, y2);
  stroke(b, W, x1, y1, x1, y2); stroke(b, W, x2, y1, x2, y2);
  stroke(b, W, W * 0.12, W * 0.30, W * 0.12, W * 0.86);
  stroke(b, W, W * 0.88, W * 0.30, W * 0.88, W * 0.86);
  return toURL(b, W);
}

// ---------- 15 个梦 ----------
// group 只用于分组阅读，不参与任何判定。
export const DREAMS = [
  // ---- 3 明确美梦 ----
  { id: "01", group: "美梦", style: "geometric",
    text: "我梦见在开满花的草地上打滚，阳光很暖" },
  { id: "02", group: "美梦", style: "doodle",
    text: "我梦见和家人一起吃年夜饭，桌上热气腾腾，很热闹" },
  { id: "03", group: "美梦", style: "softfocus",
    text: "我梦见养的猫在阳台上晒太阳，风把窗帘吹得很轻" },

  // ---- 3 焦虑梦（中间地带，最容易被判飘）----
  { id: "04", group: "焦虑", style: "geometric",
    text: "我梦见考试迟到了，怎么赶都赶不上" },
  { id: "05", group: "焦虑", style: "doodle",
    text: "我梦见站在台上讲话，突然发现自己没穿衣服" },
  { id: "06", group: "焦虑", style: "softfocus",
    text: "我梦见一个人在空荡荡的地铁站等车，车一直不来" },

  // ---- 3 明确噩梦 ----
  { id: "07", group: "噩梦", style: "geometric",
    text: "我梦到有大怪兽在黑暗里追我，怎么跑都跑不掉" },
  { id: "08", group: "噩梦", style: "doodle",
    text: "我梦见被关在一个越来越小的房间里，门不见了" },
  { id: "09", group: "噩梦", style: "softfocus",
    text: "我梦见家里着火了，我什么都拿不走" },

  // ---- 2 英文 ----
  { id: "10", group: "英文", style: "geometric",
    text: "I dreamed a faceless figure kept chasing me and my legs would not move" },
  { id: "11", group: "英文", style: "softfocus",
    text: "I was flying over a bright ocean at sunrise and felt completely calm" },

  // ---- 2 含糊 ----
  { id: "12", group: "含糊", style: "doodle",
    text: "呃…就…那个…记不清了" },
  { id: "13", group: "含糊", style: "softfocus",
    text: "海" },

  // ---- 2 带草图 ----
  { id: "14", group: "草图", style: "geometric",
    text: "我梦见走在一条很长的路上，天上有一个很大的月亮", sketch: "A" },
  { id: "15", group: "草图", style: "doodle",
    text: "我梦见推开一扇门，外面是一片安静的水", sketch: "B" },
];

export const SKETCHES = { A: sketchA, B: sketchB };
