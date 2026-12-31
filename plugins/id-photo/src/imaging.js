/**
 * canvas 通用工具：缩放、构图裁切、合成、排版渲染、编码
 */
import { MAX_WORK } from './bgRemove'
import { withDpi } from './dpiMeta'
import { mmToPx } from './specs'

export function makeCanvas(w, h) {
  const cv = document.createElement('canvas')
  cv.width = Math.max(1, Math.round(w))
  cv.height = Math.max(1, Math.round(h))
  return cv
}

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = url
  })
}

/** 把原图缩到处理分辨率（证件照输出只有数百像素，缩小不影响质量） */
export function toWorkingCanvas(img, maxSide = MAX_WORK) {
  const sw = img.naturalWidth || img.width
  const sh = img.naturalHeight || img.height
  const scale = Math.min(1, maxSide / Math.max(sw, sh))
  const cv = makeCanvas(sw * scale, sh * scale)
  const ctx = cv.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, cv.width, cv.height)
  return cv
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

/** cover 式裁切：按目标比例裁切，支持缩放与上下/左右构图微调 */
function drawCover(ctx, src, sw, sh, dw, dh, zoom, offsetY, offsetX = 0) {
  const srcRatio = sw / sh
  const dstRatio = dw / dh
  const z = Math.max(1, Number(zoom) || 1)
  let cw
  let ch
  if (srcRatio > dstRatio) {
    ch = sh
    cw = ch * dstRatio
  } else {
    cw = sw
    ch = cw / dstRatio
  }
  cw /= z
  ch /= z
  const cx = sw / 2 + ((Number(offsetX) || 0) / 100) * (sw / 2)
  const cy = sh / 2 + ((Number(offsetY) || 0) / 100) * (sh / 2)
  const sx = clamp(cx - cw / 2, 0, Math.max(0, sw - cw))
  const sy = clamp(cy - ch / 2, 0, Math.max(0, sh - ch))
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, sx, sy, cw, ch, 0, 0, dw, dh)
}

/**
 * 生成单张证件照：底色铺底 + （抠图结果或原图）按目标尺寸裁切绘制
 */
export function renderPhoto({
  source,
  cutCanvas,
  targetW,
  targetH,
  bgColor,
  zoom = 1,
  offsetY = 0,
  offsetX = 0,
  replaceBg = true,
}) {
  const cv = makeCanvas(targetW, targetH)
  const ctx = cv.getContext('2d')
  ctx.fillStyle = bgColor || '#ffffff'
  ctx.fillRect(0, 0, targetW, targetH)
  const useCut = !!(replaceBg && cutCanvas)
  const src = useCut ? cutCanvas : source
  if (!src) return cv
  const sw = useCut ? cutCanvas.width : source.naturalWidth || source.width
  const sh = useCut ? cutCanvas.height : source.naturalHeight || source.height
  drawCover(ctx, src, sw, sh, targetW, targetH, zoom, offsetY, offsetX)
  return cv
}

/**
 * 自动排版渲染：把若干张证件照铺到相纸上，居中排布，支持照片旋转 90°
 */
export function renderLayout({ photos, layout, dpi, paperColor = '#ffffff' }) {
  const toPx = (mm) => Math.round((mm / 25.4) * dpi)
  const pw = mmToPx(layout.paperW, dpi)
  const ph = mmToPx(layout.paperH, dpi)
  const cv = makeCanvas(pw, ph)
  const ctx = cv.getContext('2d')
  ctx.fillStyle = paperColor
  ctx.fillRect(0, 0, pw, ph)
  if (!photos.length || !layout) return cv

  const px = mmToPx(layout.photoW, dpi)
  const py = mmToPx(layout.photoH, dpi)
  // gap 缺失时按 0 处理，避免 NaN 坐标把所有照片叠到同一处
  const gap = Number.isFinite(layout.gap) ? toPx(layout.gap) : 0
  const ox = Number.isFinite(layout.offsetX) ? toPx(layout.offsetX) : 0
  const oy = Number.isFinite(layout.offsetY) ? toPx(layout.offsetY) : 0
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  let k = 0
  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      const photo = photos[k++ % photos.length]
      const x = ox + c * (px + gap)
      const y = oy + r * (py + gap)
      if (layout.rotated) {
        // 旋转 90° 后，局部宽对应画面高、局部高对应画面宽
        ctx.save()
        ctx.translate(x + px / 2, y + py / 2)
        ctx.rotate(Math.PI / 2)
        ctx.drawImage(photo, -py / 2, -px / 2, py, px)
        ctx.restore()
      } else {
        ctx.drawImage(photo, x, y, px, py)
      }
    }
  }
  return cv
}

export async function canvasToBytes(canvas, mime = 'image/png', quality = 0.95) {
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('图片编码失败'))),
      mime,
      mime === 'image/jpeg' ? quality : undefined
    )
  })
  return new Uint8Array(await blob.arrayBuffer())
}

export async function encodeWithDpi(canvas, mime, quality, dpi) {
  const bytes = await canvasToBytes(canvas, mime, quality)
  return withDpi(bytes, mime, dpi)
}
