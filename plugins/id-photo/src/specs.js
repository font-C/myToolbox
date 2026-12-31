/**
 * 证件照 / 相纸规格与自动排版计算（单位统一为毫米 mm）
 */

/** 常见证件照规格（mm）。可自行在界面里改成自定义宽高。 */
export const PHOTO_PRESETS = [
  { id: 'one-inch', name: '一寸', w: 25, h: 35, desc: '简历 / 常用证件' },
  { id: 'small-one-inch', name: '小一寸', w: 22, h: 32, desc: '部分考试 / 社保' },
  { id: 'big-one-inch', name: '大一寸', w: 33, h: 48, desc: '护照 / 签证' },
  { id: 'two-inch', name: '二寸', w: 35, h: 49, desc: '常用证件' },
  { id: 'small-two-inch', name: '小二寸', w: 35, h: 45, desc: '部分证书' },
  { id: 'big-two-inch', name: '大二寸', w: 35, h: 53, desc: '部分证书' },
  { id: 'id-card', name: '身份证', w: 26, h: 32, desc: '身份证 / 居住证' },
  { id: 'square', name: '方形照', w: 51, h: 51, desc: '美签 / 方形证件' },
]

/** 常见相纸（mm）。6/5/7/8/10 寸按英寸精确换算。 */
export const PAPER_PRESETS = [
  { id: 'a4', name: 'A4 打印纸', w: 210, h: 297 },
  { id: 'a5', name: 'A5 打印纸', w: 148, h: 210 },
  { id: 'letter', name: 'Letter', w: 215.9, h: 279.4 },
  { id: '5r', name: '5 寸 (3R)', w: 127, h: 88.9 },
  { id: '6r', name: '6 寸 (4R)', w: 152.4, h: 101.6 },
  { id: '7r', name: '7 寸 (5R)', w: 177.8, h: 127 },
  { id: '8r', name: '8 寸 (6R)', w: 203.2, h: 152.4 },
  { id: '10r', name: '10 寸 (8R)', w: 254, h: 203.2 },
]

/** 底色预设（value 为 #rrggbb） */
export const BG_PRESETS = [
  { name: '白', value: '#ffffff' },
  { name: '蓝', value: '#438edb' },
  { name: '红', value: '#d9001b' },
  { name: '浅灰', value: '#f0f0f0' },
  { name: '绿', value: '#3b8c4b' },
]

export const mmToPx = (mm, dpi) => Math.max(1, Math.round((mm / 25.4) * dpi))

/** 剪裁比例预设（w : h，决定输出画面的宽高比） */
export const CROP_RATIOS = [
  { id: 'spec', name: '跟随照片规格（默认）' },
  { id: 'original', name: '原图比例' },
  { id: '1:1', name: '1 : 1 方形', w: 1, h: 1 },
  { id: '3:4', name: '3 : 4 竖版', w: 3, h: 4 },
  { id: '4:3', name: '4 : 3 横版', w: 4, h: 3 },
  { id: '2:3', name: '2 : 3 竖版', w: 2, h: 3 },
  { id: '3:2', name: '3 : 2 横版', w: 3, h: 2 },
  { id: '5:7', name: '5 : 7 竖版', w: 5, h: 7 },
  { id: '7:5', name: '7 : 5 横版', w: 7, h: 5 },
  { id: '16:9', name: '16 : 9 横版', w: 16, h: 9 },
  { id: '9:16', name: '9 : 16 竖版', w: 9, h: 16 },
  { id: 'custom', name: '自定义比例…' },
]

/**
 * 按剪裁比例换算照片物理尺寸（mm）。
 * 选定比例时以规格的长边为基准推算另一边；「跟随照片规格」直接返回规格尺寸。
 */
export function resolvePhotoSize({
  specW,
  specH,
  ratioId = 'spec',
  customW = 3,
  customH = 4,
  originalAspect = 0,
}) {
  const sw = Math.max(0.1, Number(specW) || 1)
  const sh = Math.max(0.1, Number(specH) || 1)
  const base = { w: sw, h: sh }
  if (!ratioId || ratioId === 'spec') return base

  let rw = 0
  let rh = 0
  if (ratioId === 'original') {
    const a = Number(originalAspect)
    if (!Number.isFinite(a) || a <= 0) return base
    if (a >= 1) {
      rw = a
      rh = 1
    } else {
      rw = 1
      rh = 1 / a
    }
  } else if (ratioId === 'custom') {
    rw = Math.max(0.01, Number(customW) || 0)
    rh = Math.max(0.01, Number(customH) || 0)
  } else {
    const p = CROP_RATIOS.find((r) => r.id === ratioId)
    if (!p || !p.w || !p.h) return base
    rw = p.w
    rh = p.h
  }
  if (!(rw > 0) || !(rh > 0)) return base

  const longSide = Math.max(sw, sh)
  const round2 = (v) => Math.round(v * 100) / 100
  if (rw >= rh) return { w: round2(longSide), h: round2((longSide * rh) / rw) }
  return { w: round2((longSide * rw) / rh), h: round2(longSide) }
}

/**
 * 计算相纸排版：在相纸的横/竖方向、照片的正/横方向组合中，挑能放下最多张的方案。
 * @returns {null|object} 排版方案；放不下时返回 null
 */
export function computeLayout({
  paperW,
  paperH,
  photoW,
  photoH,
  gap = 2,
  margin = 3,
  orient = 'auto', // auto | portrait | landscape
  allowRotate = false,
}) {
  paperW = Math.max(1, Number(paperW) || 1)
  paperH = Math.max(1, Number(paperH) || 1)
  photoW = Math.max(1, Number(photoW) || 1)
  photoH = Math.max(1, Number(photoH) || 1)
  gap = Math.max(0, Number(gap) || 0)
  margin = Math.max(0, Number(margin) || 0)

  const pOrients =
    orient === 'landscape'
      ? [[Math.max(paperW, paperH), Math.min(paperW, paperH)]]
      : orient === 'portrait'
        ? [[Math.min(paperW, paperH), Math.max(paperW, paperH)]]
        : [
            [paperW, paperH],
            [paperH, paperW],
          ]
  const photoOrients = allowRotate
    ? [
        { w: photoW, h: photoH, rotated: false },
        { w: photoH, h: photoW, rotated: true },
      ]
    : [{ w: photoW, h: photoH, rotated: false }]

  const candidates = []
  for (const [PW, PH] of pOrients) {
    for (const po of photoOrients) {
      const cols = Math.max(0, Math.floor((PW - 2 * margin + gap) / (po.w + gap)))
      const rows = Math.max(0, Math.floor((PH - 2 * margin + gap) / (po.h + gap)))
      if (!cols || !rows) continue
      const usedW = cols * po.w + (cols - 1) * gap
      const usedH = rows * po.h + (rows - 1) * gap
      candidates.push({
        paperW: PW,
        paperH: PH,
        photoW: po.w,
        photoH: po.h,
        rotated: po.rotated,
        cols,
        rows,
        count: cols * rows,
        usedW,
        usedH,
        waste: PW * PH - usedW * usedH,
        offsetX: (PW - usedW) / 2,
        offsetY: (PH - usedH) / 2,
      })
    }
  }
  if (!candidates.length) return null

  // 张数优先；同张数时取留白更少、未旋转的方案
  candidates.sort(
    (a, b) => b.count - a.count || a.waste - b.waste || Number(a.rotated) - Number(b.rotated)
  )
  return { ...candidates[0], candidates, gap, margin }
}

export function describeLayout(layout) {
  if (!layout) return '当前尺寸放不下一张照片'
  const dir = layout.paperW >= layout.paperH ? '横版相纸' : '竖版相纸'
  const rot = layout.rotated ? ' · 照片旋转 90°' : ''
  const alt = layout.candidates.length > 1 ? `（另一方向 ${layout.candidates[1].count} 张）` : ''
  return `${dir} · ${layout.cols} 列 × ${layout.rows} 行 = ${layout.count} 张${rot}${alt}`
}
