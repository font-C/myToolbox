// 浏览器内冒烟测试：合成一张纯色底 + 人像圆形，验证抠图/合成/排版
import { cutOut } from '../src/bgRemove.js'
import { renderPhoto, renderLayout } from '../src/imaging.js'
import { computeLayout, resolvePhotoSize } from '../src/specs.js'

const out = document.getElementById('out')
const results = []
const ok = (name, pass, detail) => results.push({ name, pass: !!pass, detail })

function px(cv, x, y) {
  return Array.from(cv.getContext('2d').getImageData(x, y, 1, 1).data).slice(0, 3)
}
const near = (a, b, tol = 12) => a.every((v, i) => Math.abs(v - b[i]) <= tol)

try {
  // 合成测试图：蓝底 + 肤色椭圆（模拟人像）
  const src = document.createElement('canvas')
  src.width = 300
  src.height = 400
  const ctx = src.getContext('2d')
  ctx.fillStyle = '#438edb'
  ctx.fillRect(0, 0, 300, 400)
  ctx.fillStyle = 'rgb(230,180,150)'
  ctx.beginPath()
  ctx.ellipse(150, 190, 62, 82, 0, 0, Math.PI * 2)
  ctx.fill()

  // 抠图（指定原背景色），换白底
  const { canvas: cut } = cutOut(src, { sampleColor: [67, 142, 219], tolerance: 45, softness: 1 })
  const photo = renderPhoto({
    source: src,
    cutCanvas: cut,
    targetW: 295,
    targetH: 413,
    bgColor: '#ffffff',
    zoom: 1,
    offsetY: 0,
    replaceBg: true,
  })

  const corner = px(photo, 4, 4)
  const face = px(photo, 147, 195)
  ok('背景换成白色', near(corner, [255, 255, 255], 10), corner.join(','))
  ok('人像保留且未被误抠', face[0] > face[1] && face[1] > face[2] && face[0] > 170, face.join(','))

  // 换红底：仅合成层变化，人像仍在
  const red = renderPhoto({
    source: src,
    cutCanvas: cut,
    targetW: 295,
    targetH: 413,
    bgColor: '#d9001b',
    zoom: 1,
    offsetY: 0,
    replaceBg: true,
  })
  ok('可切换红色底', near(px(red, 4, 4), [217, 0, 27], 10), px(red, 4, 4).join(','))

  // 换底关闭：保留原蓝底
  const raw = renderPhoto({
    source: src,
    cutCanvas: cut,
    targetW: 295,
    targetH: 413,
    bgColor: '#ffffff',
    zoom: 1,
    offsetY: 0,
    replaceBg: false,
  })
  ok('关闭换底保留原背景', near(px(raw, 4, 4), [67, 142, 219], 12), px(raw, 4, 4).join(','))

  // 排版渲染
  const layout = computeLayout({ paperW: 152.4, paperH: 101.6, photoW: 25, photoH: 35, gap: 2, margin: 3, orient: 'auto' })
  const sheet = renderLayout({ photos: [photo], layout, dpi: 300 })
  const expectedW = Math.round((layout.paperW / 25.4) * 300)
  const expectedH = Math.round((layout.paperH / 25.4) * 300)
  ok('排版图尺寸正确', sheet.width === expectedW && sheet.height === expectedH, `${sheet.width}x${sheet.height} / 期望 ${expectedW}x${expectedH}`)
  ok('自动选择张数更多的方向', layout.count === 12, `${layout.count} 张（相纸 ${layout.paperW}×${layout.paperH}mm）`)

  // 逐格检查：每个格子中心都应画到照片（人脸肤色），而不是空白/错位
  const sctx = sheet.getContext('2d')
  const toPx = (mm) => Math.round((mm / 25.4) * 300)
  let drawn = 0
  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      const cx = toPx(layout.offsetX + layout.photoW / 2 + c * (layout.photoW + (layout.gap || 0)))
      const cy = toPx(layout.offsetY + layout.photoH / 2 + r * (layout.photoH + (layout.gap || 0)))
      const p = Array.from(sctx.getImageData(cx, cy, 1, 1).data).slice(0, 3)
      if (p[0] > p[2] && p[0] > 170) drawn++
    }
  }
  ok('每格都画出照片（非单张/错位）', drawn === layout.count, `画出 ${drawn}/${layout.count} 格`)

  // —— 边缘细化验证：带抗锯齿轮廓 + 孤立噪点毛刺 ——
  const noisy = document.createElement('canvas')
  noisy.width = 300
  noisy.height = 400
  const nctx = noisy.getContext('2d')
  nctx.fillStyle = '#438edb'
  nctx.fillRect(0, 0, 300, 400)
  nctx.fillStyle = 'rgb(230,180,150)'
  nctx.beginPath()
  nctx.ellipse(150, 190, 62, 82, 0, 0, Math.PI * 2)
  nctx.fill()
  // 轮廓外散布孤立肤色点，模拟毛刺噪点
  for (const [dx, dy] of [[220, 90], [235, 110], [78, 310], [60, 120], [240, 300]]) {
    nctx.fillRect(dx, dy, 2, 2)
  }
  const cutFine = cutOut(noisy, { sampleColor: [67, 142, 219], tolerance: 45, softness: 1, edgeRefine: 3 })
  const redFine = renderPhoto({
    source: noisy, cutCanvas: cutFine.canvas, targetW: 300, targetH: 400,
    bgColor: '#d9001b', replaceBg: true,
  })
  const rctx = redFine.getContext('2d')
  // 孤立噪点应已被清除（变为新底色红）
  const speckleClean = [[221, 91], [236, 111], [79, 311], [61, 121], [241, 301]]
    .every(([x, y]) => near(px(redFine, x, y), [217, 0, 27], 35))
  ok('孤立毛刺噪点被清除', speckleClean, speckleClean ? '5/5 噪点已清除' : '存在残留噪点')

  // 沿轮廓边缘一圈采样，不应出现原蓝底残留（蓝分量明显大于红分量）
  let blueHalo = 0
  for (let a = 0; a < 360; a += 10) {
    const rad = (a * Math.PI) / 180
    const x = Math.round(150 + 62 * Math.cos(rad))
    const y = Math.round(190 + 82 * Math.sin(rad))
    const p = px(redFine, x, y)
    if (p[2] > p[0] + 20) blueHalo++
  }
  ok('轮廓无明显原蓝底描边', blueHalo <= 3, `蓝边采样 ${blueHalo}/36`)

  // 边缘应存在连续 alpha（软过渡），而非纯 0/255 硬边
  const cdata = cutFine.canvas.getContext('2d').getImageData(0, 0, 300, 400).data
  let softPx = 0
  for (let i = 3; i < cdata.length; i += 4) {
    if (cdata[i] > 10 && cdata[i] < 245) softPx++
  }
  ok('边缘具备软 alpha 过渡', softPx > 100, `半透明边缘 ${softPx} px`)

  // 按比例剪裁：比例换算 + 左右/上下构图偏移
  const rSpec = resolvePhotoSize({ specW: 25, specH: 35, ratioId: 'spec' })
  ok('跟随规格保持原尺寸', rSpec.w === 25 && rSpec.h === 35, `${rSpec.w}×${rSpec.h}mm`)
  const r34 = resolvePhotoSize({ specW: 25, specH: 35, ratioId: '3:4' })
  ok('3:4 比例按长边换算', Math.abs(r34.w - 26.25) < 0.01 && r34.h === 35, `${r34.w}×${r34.h}mm`)
  const rSq = resolvePhotoSize({ specW: 25, specH: 35, ratioId: '1:1' })
  ok('1:1 方形换算', rSq.w === 35 && rSq.h === 35, `${rSq.w}×${rSq.h}mm`)
  const rWide = resolvePhotoSize({ specW: 25, specH: 35, ratioId: '4:3' })
  ok('4:3 横版换算', rWide.w === 35 && Math.abs(rWide.h - 26.25) < 0.01, `${rWide.w}×${rWide.h}mm`)
  const rCus = resolvePhotoSize({ specW: 25, specH: 35, ratioId: 'custom', customW: 2, customH: 5 })
  ok('自定义比例生效', rCus.w === 14 && rCus.h === 35, `${rCus.w}×${rCus.h}mm`)

  const split = document.createElement('canvas')
  split.width = 400
  split.height = 300
  const splitCtx = split.getContext('2d')
  splitCtx.fillStyle = '#ff0000'
  splitCtx.fillRect(0, 0, 200, 300)
  splitCtx.fillStyle = '#0000ff'
  splitCtx.fillRect(200, 0, 200, 300)
  const cropLeft = renderPhoto({ source: split, cutCanvas: null, targetW: 150, targetH: 150, bgColor: '#fff', zoom: 1, offsetX: -100, offsetY: 0, replaceBg: false })
  const cropRight = renderPhoto({ source: split, cutCanvas: null, targetW: 150, targetH: 150, bgColor: '#fff', zoom: 1, offsetX: 100, offsetY: 0, replaceBg: false })
  const cropMid = renderPhoto({ source: split, cutCanvas: null, targetW: 150, targetH: 150, bgColor: '#fff', zoom: 1, offsetX: 0, offsetY: 0, replaceBg: false })
  ok('1:1 裁切左移取到左侧画面', near(px(cropLeft, 30, 75), [255, 0, 0], 8), px(cropLeft, 30, 75).join(','))
  ok('1:1 裁切右移取到右侧画面', near(px(cropRight, 120, 75), [0, 0, 255], 8), px(cropRight, 120, 75).join(','))
  ok('1:1 居中裁切跨左右两侧', near(px(cropMid, 30, 75), [255, 0, 0], 8) && near(px(cropMid, 120, 75), [0, 0, 255], 8), `${px(cropMid, 30, 75).join(',')} / ${px(cropMid, 120, 75).join(',')}`)
} catch (e) {
  ok('运行异常', false, String(e && e.stack || e))
}

out.textContent = JSON.stringify(results, null, 2)
window.__testResults = results
