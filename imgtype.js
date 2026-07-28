// 图片格式：按实际字节判断，不按扩展名、不按我们自己贴的标签。
// 独立成模块是因为 storage.js 和 server.js 都要用；storage 引 server 会循环依赖。
//
// 【实测】doubao-seedream-5-0 通过 b64_json 返回的一直是 JPEG（ff d8 ff），
// 但旧代码四处硬贴 data:image/png —— 浏览器和 sips 会自己嗅探所以一直没出事，
// 存储层按格式写文件就会踩到。供应商换格式也不该要我们改代码，所以这里只看字节。
// 同时要能认出真 PNG：草图是浏览器 toDataURL('image/png') 出来的，那是货真价实的 PNG。
const MAGIC = [
  { mime: "image/png",  ext: "png",  b64: "iVBORw0KGgo", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: "image/jpeg", ext: "jpg",  b64: "/9j/",        bytes: [0xff, 0xd8, 0xff] },
  { mime: "image/gif",  ext: "gif",  b64: "R0lGOD",      bytes: [0x47, 0x49, 0x46, 0x38] },
  { mime: "image/webp", ext: "webp", b64: "UklGR",       bytes: [0x52, 0x49, 0x46, 0x46], at8: [0x57, 0x45, 0x42, 0x50] },
];

/** 输入 Buffer / base64 字符串 / data URL，返回 {mime, ext, guessed}；认不出就当 JPEG（供应商现状）并标记 guessed */
export function sniffImage(input) {
  let buf = null, b64 = null;
  if (Buffer.isBuffer(input)) buf = input;
  else if (typeof input === "string") {
    b64 = input.startsWith("data:") ? input.slice(input.indexOf(",") + 1) : input;
    try { buf = Buffer.from(b64.slice(0, 32), "base64"); } catch { buf = null; }
  }
  for (const m of MAGIC) {
    if (buf && buf.length >= m.bytes.length && m.bytes.every((v, i) => buf[i] === v)) {
      if (m.at8 && !(buf.length >= 12 && m.at8.every((v, i) => buf[8 + i] === v))) continue;  // RIFF 还要看 WEBP
      return { mime: m.mime, ext: m.ext, guessed: false };
    }
    if (b64 && b64.startsWith(m.b64)) return { mime: m.mime, ext: m.ext, guessed: false };
  }
  return { mime: "image/jpeg", ext: "jpg", guessed: true };
}

/** base64 -> 带正确 MIME 的 data URL（唯一的拼装入口，别再手写 data:image/png） */
export const dataURL = (b64) => `data:${sniffImage(b64).mime};base64,${b64}`;
