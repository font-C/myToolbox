/**
 * 图片 DPI（物理尺寸）元数据读写——纯字节操作，不重新编码。
 * - JPEG：JFIF APP0 段的 units/Xdensity/Ydensity
 * - PNG：pHYs chunk（每米像素数）
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function jpegSetDpi(bytes, dpi) {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 4 < bytes.length) {
    if (bytes[i] !== 0xff) return null
    const marker = bytes[i + 1]
    if (marker === 0xda) return null
    if (marker === 0xe0) {
      const jfif =
        bytes[i + 4] === 0x4a && bytes[i + 5] === 0x46 && bytes[i + 6] === 0x49 && bytes[i + 7] === 0x46 && bytes[i + 8] === 0x00
      if (!jfif) {
        const len = (bytes[i + 2] << 8) | bytes[i + 3]
        i += 2 + len
        continue
      }
      const out = bytes.slice()
      out[i + 11] = 1
      out[i + 12] = (dpi >> 8) & 0xff
      out[i + 13] = dpi & 0xff
      out[i + 14] = (dpi >> 8) & 0xff
      out[i + 15] = dpi & 0xff
      return out
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3]
    if (len < 2) return null
    i += 2 + len
  }
  return null
}

function be32(b, i) {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
}
function setBe32(b, i, v) {
  b[i] = (v >>> 24) & 0xff
  b[i + 1] = (v >>> 16) & 0xff
  b[i + 2] = (v >>> 8) & 0xff
  b[i + 3] = v & 0xff
}
function chunkType(b, i) {
  return String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
}

export function pngSetDpi(bytes, dpi) {
  if (bytes.length < 57 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null
  const ppm = Math.round(dpi / 0.0254)
  const IHDR_END = 8 + 25
  let i = 8
  while (i + 8 <= bytes.length) {
    const len = be32(bytes, i)
    const type = chunkType(bytes, i + 4)
    if (type === 'pHYs') {
      const out = bytes.slice()
      setBe32(out, i + 8, ppm)
      setBe32(out, i + 12, ppm)
      out[i + 16] = 1
      const body = out.slice(i + 4, i + 8 + 9)
      setBe32(out, i + 17, crc32(body))
      return out
    }
    if (type === 'IDAT' || type === 'IEND') break
    i += 12 + len
  }
  const chunk = new Uint8Array(21)
  setBe32(chunk, 0, 9)
  chunk.set([0x70, 0x48, 0x59, 0x73], 4)
  setBe32(chunk, 8, ppm)
  setBe32(chunk, 12, ppm)
  chunk[16] = 1
  setBe32(chunk, 17, crc32(chunk.subarray(4, 17)))
  const out = new Uint8Array(bytes.length + 21)
  out.set(bytes.subarray(0, IHDR_END), 0)
  out.set(chunk, IHDR_END)
  out.set(bytes.subarray(IHDR_END), IHDR_END + 21)
  return out
}

/** 在编码后的字节上写入物理分辨率 */
export function withDpi(bytes, mime, dpi) {
  if (!dpi || dpi <= 0) return bytes
  const patched = mime === 'image/jpeg' ? jpegSetDpi(bytes, dpi) : mime === 'image/png' ? pngSetDpi(bytes, dpi) : null
  return patched || bytes
}
