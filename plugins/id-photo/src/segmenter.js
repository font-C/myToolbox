/**
 * 离线 ML 人像分割（MediaPipe Selfie Segmenter）
 *
 * 模型与 wasm 均随插件打包，运行时不联网；推理结果交给 bgRemove.refineCutout
 * 做与纯色模式一致的边缘细化（去噪点、软过渡、稳定去溢色）。
 */
import { estimateBackground, refineCutout } from './bgRemove'

const BASE = import.meta.env.BASE_URL || './'
let segmenterPromise = null

async function getSegmenter() {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision')
      const vision = await FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`)
      return ImageSegmenter.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: `${BASE}models/selfie_segmenter.tflite`,
          delegate: 'CPU',
        },
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })
    })().catch((e) => {
      segmenterPromise = null // 允许下次重试
      throw e
    })
  }
  return segmenterPromise
}

/** 预热模型（上传照片时后台调用，减少首次点击等待） */
export function warmupSegmenter() {
  return getSegmenter()
}

/** 是否可用（由调用方在失败时降级到纯色模式） */
export async function checkSegmenter() {
  try {
    await getSegmenter()
    return true
  } catch {
    return false
  }
}

/**
 * 分割人物并返回带 alpha 的 canvas。
 * @param {HTMLCanvasElement} source 已缩放好的源画布
 * @param {object} opts 与 cutOut 相同的细化参数
 */
export async function segmentPerson(
  source,
  { tolerance = 45, softness = 1.5, edgeRefine = 2 } = {}
) {
  const w = source.width
  const h = source.height
  if (!w || !h) throw new Error('图片尺寸无效')
  const seg = await getSegmenter()
  const res = seg.segment(source)
  const masks = res?.confidenceMasks || []
  if (!masks.length) throw new Error('人像分割未返回掩膜')
  // selfie_segmenter 输出单通道 person 置信度（0=背景，1=人物）
  const cm = masks[masks.length - 1]
  const prob = cm.getAsFloat32Array()
  const mw = cm.width
  const mh = cm.height
  if (prob.length !== mw * mh) throw new Error('人像掩膜尺寸异常')

  // 把软掩膜以 alpha 通道形式双线性缩放到源图尺寸
  const mk = document.createElement('canvas')
  mk.width = mw
  mk.height = mh
  const mCtx = mk.getContext('2d')
  const mImg = mCtx.createImageData(mw, mh)
  for (let i = 0; i < prob.length; i++) {
    const o = i << 2
    mImg.data[o] = 255
    mImg.data[o + 1] = 255
    mImg.data[o + 2] = 255
    mImg.data[o + 3] = Math.max(0, Math.min(255, Math.round(prob[i] * 255)))
  }
  mCtx.putImageData(mImg, 0, 0)
  const up = document.createElement('canvas')
  up.width = w
  up.height = h
  const uCtx = up.getContext('2d', { willReadFrequently: true })
  uCtx.imageSmoothingEnabled = true
  uCtx.imageSmoothingQuality = 'high'
  uCtx.drawImage(mk, 0, 0, w, h)
  const soft = uCtx.getImageData(0, 0, w, h).data

  const n = w * h
  const baseAlpha = new Uint8Array(n)
  const bgMask = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const a = soft[i * 4 + 3]
    baseAlpha[i] = a
    bgMask[i] = a < 128 ? 1 : 0
  }

  const src = source.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h)
  const bg = estimateBackground(src)
  return refineCutout(src, bgMask, { tolerance, softness, edgeRefine, bg, baseAlpha })
}
