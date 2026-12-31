/**
 * 纯离线「纯色底」抠图引擎（证件照场景）
 *
 * 1) 从四边取中位数估计背景色（也可由用户取色指定）
 * 2) 从画面四边对"与背景色接近"的像素做泛洪填充，只抠掉与边缘连通的背景，
 *    衣服里同色的区域不会被误删
 * 3) 形态学清理：删除孤立前景噪点、轻收缩边界，去掉人物轮廓外的毛刺
 * 4) 边界带软 alpha：按像素与「局部背景色」的色距生成连续 alpha，保留发丝过渡，
 *    避免硬阈值造成的阶梯锯齿与原底色描边
 * 5) 稳定去溢色：用邻域纯前景色约束反解结果，避免低 alpha 除法放大噪声形成彩色毛边
 *
 * 全过程只在本地 canvas 上完成，不联网、不引入 WASM 模型。
 */

/** 处理时的最长边上限（证件照输出仅数百像素，1800 足够且节省内存） */
export const MAX_WORK = 1800

export function hexToRgb(hex) {
  const s = String(hex || '').replace('#', '')
  const v = s.length === 3 ? s.split('').map((c) => c + c).join('') : s
  if (!/^[0-9a-f]{6}$/i.test(v)) return [255, 255, 255]
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]
}

export function rgbToHex(r, g, b) {
  const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

/** 感知加权距离平方（redmean 近似），比裸 RGB 欧氏距离更贴合人眼 */
function dist2(r1, g1, b1, r2, g2, b2) {
  const rm = (r1 + r2) * 0.5
  const dr = r1 - r2
  const dg = g1 - g2
  const db = b1 - b2
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db
}

/** 从四边采样像素的中位数作为背景色 */
export function estimateBackground(imageData) {
  const { data, width: w, height: h } = imageData
  const rs = []
  const gs = []
  const bs = []
  const band = Math.max(1, Math.floor(Math.min(w, h) * 0.08))
  const stepX = Math.max(1, Math.floor(w / 64))
  const stepY = Math.max(1, Math.floor(h / 64))
  const push = (x, y) => {
    const i = (y * w + x) * 4
    if (data[i + 3] < 128) return
    rs.push(data[i])
    gs.push(data[i + 1])
    bs.push(data[i + 2])
  }
  for (let y = 0; y < band; y += stepY) {
    for (let x = 0; x < w; x += stepX) {
      push(x, y)
      push(x, h - 1 - y)
    }
  }
  for (let x = 0; x < band; x += stepX) {
    for (let y = 0; y < h; y += stepY) {
      push(x, y)
      push(w - 1 - x, y)
    }
  }
  const median = (arr) => {
    if (!arr.length) return 255
    arr.sort((a, b) => a - b)
    return arr[arr.length >> 1]
  }
  return [median(rs), median(gs), median(bs)]
}

/** 从四边泛洪：标记与背景色相近且与边缘连通的像素；1=背景，0=前景 */
function buildBackgroundMask(data, w, h, bg, thresholdSq) {
  const n = w * h
  const visited = new Uint8Array(n)
  const queue = new Int32Array(n)
  let head = 0
  let tail = 0

  const pushIfBg = (idx) => {
    if (visited[idx]) return
    const i = idx << 2
    if (data[i + 3] < 8 || dist2(data[i], data[i + 1], data[i + 2], bg[0], bg[1], bg[2]) <= thresholdSq) {
      visited[idx] = 1
      queue[tail++] = idx
    }
  }
  for (let x = 0; x < w; x++) {
    pushIfBg(x)
    pushIfBg((h - 1) * w + x)
  }
  for (let y = 1; y < h - 1; y++) {
    pushIfBg(y * w)
    pushIfBg(y * w + w - 1)
  }
  while (head < tail) {
    const idx = queue[head++]
    const x = idx % w
    if (x > 0) pushIfBg(idx - 1)
    if (x < w - 1) pushIfBg(idx + 1)
    if (idx >= w) pushIfBg(idx - w)
    if (idx < n - w) pushIfBg(idx + w)
  }
  return visited
}

/** 删除面积小于 minArea 的孤立前景连通域（jpg 噪点 / 背景残留形成的毛刺） */
function removeSpeckles(bgMask, w, h, minArea) {
  const n = w * h
  const visited = new Uint8Array(n)
  const queue = new Int32Array(n)
  for (let start = 0; start < n; start++) {
    if (bgMask[start] || visited[start]) continue
    let head = 0
    let tail = 0
    queue[tail++] = start
    visited[start] = 1
    const comp = []
    while (head < tail) {
      const idx = queue[head++]
      comp.push(idx)
      const x = idx % w
      if (x > 0 && !bgMask[idx - 1] && !visited[idx - 1]) {
        visited[idx - 1] = 1
        queue[tail++] = idx - 1
      }
      if (x < w - 1 && !bgMask[idx + 1] && !visited[idx + 1]) {
        visited[idx + 1] = 1
        queue[tail++] = idx + 1
      }
      if (idx >= w && !bgMask[idx - w] && !visited[idx - w]) {
        visited[idx - w] = 1
        queue[tail++] = idx - w
      }
      if (idx < n - w && !bgMask[idx + w] && !visited[idx + w]) {
        visited[idx + w] = 1
        queue[tail++] = idx + w
      }
    }
    if (comp.length < minArea) {
      for (let k = 0; k < comp.length; k++) bgMask[comp[k]] = 1
    }
  }
  return bgMask
}

/** 矩形膨胀（0/1 掩膜，半径 r） */
function dilate(src, w, h, r) {
  if (r <= 0) return src
  const n = w * h
  const tmp = new Uint8Array(n)
  const out = new Uint8Array(n)
  const clamp = (v, max) => (v < 0 ? 0 : v > max ? max : v)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let k = -r; k <= r; k++) sum += src[row + clamp(k, w - 1)]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum > 0 ? 1 : 0
      sum += src[row + clamp(x + r + 1, w - 1)] - src[row + clamp(x - r, w - 1)]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += tmp[clamp(k, h - 1) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum > 0 ? 1 : 0
      sum += tmp[clamp(y + r + 1, h - 1) * w + x] - tmp[clamp(y - r, h - 1) * w + x]
    }
  }
  return out
}

/** alpha 可分离盒式模糊（半径 r），只在边界带应用，避免整体发虚 */
function boxBlurAlpha(alpha, w, h, r, bandMask) {
  if (r <= 0) return alpha
  const n = w * h
  const tmp = new Float32Array(n)
  const out = new Uint8Array(n)
  const size = 2 * r + 1
  const clamp = (v, max) => (v < 0 ? 0 : v > max ? max : v)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let k = -r; k <= r; k++) sum += alpha[row + clamp(k, w - 1)]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / size
      sum += alpha[row + clamp(x + r + 1, w - 1)] - alpha[row + clamp(x - r, w - 1)]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += tmp[clamp(k, h - 1) * w + x]
    for (let y = 0; y < h; y++) {
      const idx = y * w + x
      out[idx] = !bandMask || bandMask[idx] ? Math.round(sum / size) : alpha[idx]
      sum += tmp[clamp(y + r + 1, h - 1) * w + x] - tmp[clamp(y - r, h - 1) * w + x]
    }
  }
  return out
}

/** 取 5×5 邻域内硬背景像素的颜色中位数，作为局部背景色（应对光照渐变） */
function localBgColor(data, w, h, bgMask, x, y, fallback) {
  const rs = []
  const gs = []
  const bs = []
  for (let dy = -2; dy <= 2; dy++) {
    const yy = y + dy
    if (yy < 0 || yy >= h) continue
    for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx
      if (xx < 0 || xx >= w) continue
      const idx = yy * w + xx
      if (!bgMask[idx]) continue
      const o = idx << 2
      rs.push(data[o])
      gs.push(data[o + 1])
      bs.push(data[o + 2])
    }
  }
  if (rs.length < 4) return fallback
  const med = (arr) => {
    arr.sort((a, b) => a - b)
    return arr[arr.length >> 1]
  }
  return [med(rs), med(gs), med(bs)]
}

/** 取 5×5 邻域内纯前景（alpha=255）的平均色，用于约束去溢色结果 */
function nearbyForeground(data, w, h, alpha, x, y, fallback) {
  let r = 0
  let g = 0
  let b = 0
  let cnt = 0
  for (let dy = -3; dy <= 3 && cnt < 24; dy++) {
    const yy = y + dy
    if (yy < 0 || yy >= h) continue
    for (let dx = -3; dx <= 3; dx++) {
      const xx = x + dx
      if (xx < 0 || xx >= w) continue
      const idx = yy * w + xx
      if (alpha[idx] < 250) continue
      const o = idx << 2
      r += data[o]
      g += data[o + 1]
      b += data[o + 2]
      cnt++
      if (cnt >= 24) break
    }
  }
  return cnt ? [r / cnt, g / cnt, b / cnt] : fallback
}

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v)

/**
 * 由硬背景掩膜生成细化后的 alpha，并做稳定去溢色。
 * 纯色泛洪与 ML 人像分割两种模式共用同一套边缘细化管线。
 * @param {ImageData} src 源图像像素
 * @param {Uint8Array} bgMask 1=背景，0=前景
 * @param {object} opts
 */
export function refineCutout(
  src,
  bgMask,
  { tolerance = 45, softness = 1.5, edgeRefine = 2, bg = null, baseAlpha = null } = {}
) {
  const w = src.width
  const h = src.height
  const n = w * h
  const baseBg = bg || estimateBackground(src)
  const refine = Math.max(0, Math.min(3, Math.round(Number(edgeRefine) ?? 2)))

  // 容差 1..100 → 距离阈值 8..98（redmean 距离尺度）
  const threshold = 8 + Math.max(1, Math.min(100, Number(tolerance) || 45)) * 0.9
  let alpha

  if (refine === 0) {
    // 关闭细化：保留原有硬阈值 + 全局羽化行为
    alpha = new Uint8Array(n)
    for (let i = 0; i < n; i++) alpha[i] = bgMask[i] ? 0 : src.data[i * 4 + 3]
    alpha = boxBlurAlpha(alpha, w, h, Math.max(0, Math.min(6, Math.round(Number(softness) || 0))), null)
  } else {
    // 1. 去孤立前景噪点：面积随强度减小（强度 1/2/3 → 24/12/5 px）
    removeSpeckles(bgMask, w, h, [0, 24, 12, 5][refine])

    // 2. 前景核心：背景膨胀 1px 后取反，等价于把前景向内收缩 1px，
    //    去掉紧贴背景的抗锯齿污染像素
    const dilatedBg = dilate(bgMask, w, h, 1)
    const fgCore = new Uint8Array(n)
    for (let i = 0; i < n; i++) fgCore[i] = dilatedBg[i] ? 0 : 1

    // 3. 边界带：纯前景外扩 3px 内、且不是纯前景的区域
    const nearCore = dilate(fgCore, w, h, 1 + refine)
    const band = new Uint8Array(n)
    for (let i = 0; i < n; i++) band[i] = nearCore[i] && !fgCore[i] ? 1 : 0

    alpha = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      alpha[i] = baseAlpha ? baseAlpha[i] : fgCore[i] ? 255 : 0
    }

    // 4. 边界带按色距生成软 alpha（低阈值→全透明，高阈值→不透明）
    const low = threshold * (0.52 + (3 - refine) * 0.06)
    const high = threshold * (1.42 + (3 - refine) * 0.08)
    const span = Math.max(1, high - low)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x
        if (!band[idx]) continue
        const o = idx << 2
        const lbg = localBgColor(src.data, w, h, bgMask, x, y, baseBg)
        const d = Math.sqrt(
          dist2(src.data[o], src.data[o + 1], src.data[o + 2], lbg[0], lbg[1], lbg[2])
        )
        let t = (d - low) / span
        t = t < 0 ? 0 : t > 1 ? 1 : t
        // smoothstep 让过渡更自然，避免硬边
        const soft = t * t * (3 - 2 * t)
        // 硬背景一侧不凭空生成不透明像素，防止把背景带进来
        let a = bgMask[idx] ? Math.round(soft * 90) : Math.round(soft * 255)
        // ML 分割自带软 alpha，与其融合以保住发丝等细软过渡
        if (baseAlpha) a = Math.round(a * 0.6 + baseAlpha[idx] * 0.4)
        alpha[idx] = a
      }
    }

    alpha = boxBlurAlpha(alpha, w, h, Math.max(0, Math.min(2, Math.round(Number(softness) || 0))), band)
  }

  // 稳定去溢色：观测色 = 前景*a + 原背景*(1-a) ⇒ 反解前景，
  // 并用邻域纯前景色限制极端值，避免低 alpha 时的彩色毛边。
  const out = new Uint8ClampedArray(n * 4)
  for (let i = 0; i < n; i++) {
    const o = i * 4
    const a = alpha[i]
    if (a >= 255 || a <= 0) {
      out[o] = src.data[o]
      out[o + 1] = src.data[o + 1]
      out[o + 2] = src.data[o + 2]
    } else {
      const x = i % w
      const y = (i / w) | 0
      const lbg = localBgColor(src.data, w, h, bgMask, x, y, baseBg)
      const near = nearbyForeground(src.data, w, h, alpha, x, y, [src.data[o], src.data[o + 1], src.data[o + 2]])
      const f = Math.max(0.3, a / 255)
      for (let c = 0; c < 3; c++) {
        const fg = (src.data[o + c] - lbg[c] * (1 - f)) / f
        // 与邻域前景色融合，压住反解噪声
        out[o + c] = clamp255(fg * 0.65 + near[c] * 0.35)
      }
    }
    out[o + 3] = a
  }

  const cv = document.createElement('canvas')
  cv.width = w
  cv.height = h
  cv.getContext('2d').putImageData(new ImageData(out, w, h), 0, 0)
  return { canvas: cv, alpha, bg: baseBg }
}

/**
 * 抠掉纯色背景，返回带 alpha 的 canvas。
 * @param {HTMLCanvasElement} source 已缩放好的源画布
 * @param {object} opts
 * @param {number[]} [opts.sampleColor] 背景取样色 [r,g,b]；不传则自动估计
 * @param {number} [opts.tolerance] 1..100，颜色容差
 * @param {number} [opts.softness] 0..6，边缘羽化半径（px）
 * @param {number} [opts.edgeRefine] 0..3，边缘细化强度（去毛刺 / 软过渡）
 */
export function cutOut(
  source,
  { sampleColor = null, tolerance = 45, softness = 1.5, edgeRefine = 2 } = {}
) {
  const w = source.width
  const h = source.height
  if (!w || !h) throw new Error('图片尺寸无效')
  const ctx = source.getContext('2d', { willReadFrequently: true })
  const src = ctx.getImageData(0, 0, w, h)
  const bg = sampleColor || estimateBackground(src)
  const threshold = 8 + Math.max(1, Math.min(100, Number(tolerance) || 45)) * 0.9
  const bgMask = buildBackgroundMask(src.data, w, h, bg, threshold * threshold)
  return refineCutout(src, bgMask, { tolerance, softness, edgeRefine, bg })
}
