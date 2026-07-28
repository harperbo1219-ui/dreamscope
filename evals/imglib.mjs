// 零依赖的最小图像工具：BMP 解码 + PNG 编码 + 5x7 点阵字。
// 为什么自己写：这台机器没有 ImageMagick，只有 sips（能转格式、不能拼图）。
// 路线是 PNG --sips--> BMP（无压缩，好解）--> 拼进 RGBA 缓冲 --> 自己编码成 PNG。
import { deflateSync } from "zlib";
import { execFileSync } from "child_process";
import { readFileSync, writeFileSync, unlinkSync } from "fs";

// ---------- CRC32 / PNG 编码 ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c; }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** RGBA 缓冲 -> PNG Buffer（8 位、非隔行、每行 filter=0） */
export function encodePNG(rgba, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- BMP 解码（sips 产出的是无压缩 24/32 位，自下而上）----------
export function decodeBMP(buf) {
  if (buf[0] !== 0x42 || buf[1] !== 0x4d) throw new Error("不是 BMP");
  const off = buf.readUInt32LE(10);
  const w = buf.readInt32LE(18), hSigned = buf.readInt32LE(22);
  const h = Math.abs(hSigned), topDown = hSigned < 0;
  const bpp = buf.readUInt16LE(28);
  if (bpp !== 24 && bpp !== 32) throw new Error("只支持 24/32 位 BMP，实际 " + bpp);
  const bytes = bpp / 8, stride = Math.ceil(w * bytes / 4) * 4;
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcY = topDown ? y : h - 1 - y;
    for (let x = 0; x < w; x++) {
      const s = off + srcY * stride + x * bytes, d = (y * w + x) * 4;
      out[d] = buf[s + 2]; out[d + 1] = buf[s + 1]; out[d + 2] = buf[s]; out[d + 3] = 255;  // BGR -> RGBA
    }
  }
  return { data: out, width: w, height: h };
}

/** 用 sips 把任意图缩到 size 见方并解码成 RGBA（sips 只负责缩放与转格式） */
export function loadScaled(pngPath, size, tmpBmp) {
  execFileSync("sips", ["-s", "format", "bmp", "-Z", String(size), pngPath, "--out", tmpBmp], { stdio: "ignore" });
  const img = decodeBMP(readFileSync(tmpBmp));
  try { unlinkSync(tmpBmp); } catch {}
  return img;
}

// ---------- 5x7 点阵字（只为标编号和风格名；不需要中文）----------
const FONT = {
  "0":[0x3E,0x51,0x49,0x45,0x3E],"1":[0x00,0x42,0x7F,0x40,0x00],"2":[0x42,0x61,0x51,0x49,0x46],
  "3":[0x21,0x41,0x45,0x4B,0x31],"4":[0x18,0x14,0x12,0x7F,0x10],"5":[0x27,0x45,0x45,0x45,0x39],
  "6":[0x3C,0x4A,0x49,0x49,0x30],"7":[0x01,0x71,0x09,0x05,0x03],"8":[0x36,0x49,0x49,0x49,0x36],
  "9":[0x06,0x49,0x49,0x29,0x1E],
  "a":[0x20,0x54,0x54,0x54,0x78],"b":[0x7F,0x48,0x44,0x44,0x38],"c":[0x38,0x44,0x44,0x44,0x20],
  "d":[0x38,0x44,0x44,0x48,0x7F],"e":[0x38,0x54,0x54,0x54,0x18],"f":[0x08,0x7E,0x09,0x01,0x02],
  "g":[0x0C,0x52,0x52,0x52,0x3E],"h":[0x7F,0x08,0x04,0x04,0x78],"i":[0x00,0x44,0x7D,0x40,0x00],
  "j":[0x20,0x40,0x44,0x3D,0x00],"k":[0x7F,0x10,0x28,0x44,0x00],"l":[0x00,0x41,0x7F,0x40,0x00],
  "m":[0x7C,0x04,0x18,0x04,0x78],"n":[0x7C,0x08,0x04,0x04,0x78],"o":[0x38,0x44,0x44,0x44,0x38],
  "p":[0x7C,0x14,0x14,0x14,0x08],"q":[0x08,0x14,0x14,0x18,0x7C],"r":[0x7C,0x08,0x04,0x04,0x08],
  "s":[0x48,0x54,0x54,0x54,0x20],"t":[0x04,0x3F,0x44,0x40,0x20],"u":[0x3C,0x40,0x40,0x20,0x7C],
  "v":[0x1C,0x20,0x40,0x20,0x1C],"w":[0x3C,0x40,0x30,0x40,0x3C],"x":[0x44,0x28,0x10,0x28,0x44],
  "y":[0x0C,0x50,0x50,0x50,0x3C],"z":[0x44,0x64,0x54,0x4C,0x44],
  " ":[0,0,0,0,0],"-":[0x08,0x08,0x08,0x08,0x08],".":[0x00,0x60,0x60,0x00,0x00],
  "/":[0x20,0x10,0x08,0x04,0x02],"_":[0x40,0x40,0x40,0x40,0x40],"#":[0x14,0x7F,0x14,0x7F,0x14],
  ":":[0x00,0x36,0x36,0x00,0x00],"+":[0x08,0x08,0x3E,0x08,0x08],"!":[0x00,0x00,0x5F,0x00,0x00],
};
export function drawText(buf, W, H, text, x0, y0, scale, rgb) {
  let x = x0;
  for (const ch of String(text).toLowerCase()) {
    const g = FONT[ch] || FONT["#"];
    for (let col = 0; col < 5; col++) for (let row = 0; row < 7; row++) {
      if (!(g[col] >> row & 1)) continue;
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
        const px = x + col * scale + sx, py = y0 + row * scale + sy;
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        const d = (py * W + px) * 4;
        buf[d] = rgb[0]; buf[d + 1] = rgb[1]; buf[d + 2] = rgb[2]; buf[d + 3] = 255;
      }
    }
    x += 6 * scale;
  }
  return x;
}
export function fillRect(buf, W, H, x0, y0, w, h, rgb) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const d = (y * W + x) * 4;
    buf[d] = rgb[0]; buf[d + 1] = rgb[1]; buf[d + 2] = rgb[2]; buf[d + 3] = 255;
  }
}
export function blit(dst, DW, DH, src, SW, SH, x0, y0) {
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
    const dx = x0 + x, dy = y0 + y;
    if (dx < 0 || dy < 0 || dx >= DW || dy >= DH) continue;
    const s = (y * SW + x) * 4, d = (dy * DW + dx) * 4;
    dst[d] = src[s]; dst[d + 1] = src[s + 1]; dst[d + 2] = src[s + 2]; dst[d + 3] = 255;
  }
}
export const savePNG = (path, rgba, w, h) => writeFileSync(path, encodePNG(rgba, w, h));
