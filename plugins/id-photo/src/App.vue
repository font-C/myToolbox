<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick, markRaw } from 'vue'
import { toolbox, useNativeFileDrop } from '@toolbox/plugin-sdk'
import CanvasView from './CanvasView.vue'
import { BG_PRESETS, PHOTO_PRESETS, PAPER_PRESETS, CROP_RATIOS, computeLayout, describeLayout, mmToPx, resolvePhotoSize } from './specs'
import { cutOut, rgbToHex } from './bgRemove'
import { segmentPerson, warmupSegmenter } from './segmenter'
import { loadImage, toWorkingCanvas, renderPhoto, renderLayout, encodeWithDpi } from './imaging'

const items = ref([]) // [{ key, name, url, img, working, cut, bg }]
const currentIdx = ref(0)
const current = computed(() => items.value[currentIdx.value] || null)
const fileInput = ref(null)
const singleViewRef = ref(null)
const dragging = ref(false)
const busy = ref(false)
const error = ref('')
const saved = ref('')
const tab = ref('single')
const picking = ref(false)
const aiState = ref('loading') // loading | ready | error
const aiError = ref('')

const settings = reactive({
  replaceBg: true,
  segMode: 'ai', // ai=离线人像分割（真实照片）；color=纯色快速换底
  bgColor: '#438edb',
  sampleColor: null, // null = 自动从四边取样；[r,g,b] = 用户指定原背景色
  tolerance: 45,
  softness: 1.5,
  edgeRefine: 2, // 0=关闭细化；1/2/3=由轻到强的去毛刺与软过渡
  photoId: 'one-inch',
  customPhoto: { w: 25, h: 35 },
  cropRatio: 'spec', // spec=跟随规格；original=原图比例；预设比例如 3:4；custom=自定义
  customRatio: { w: 3, h: 4 },
  paperId: '6r',
  customPaper: { w: 152.4, h: 101.6 },
  dpi: 300,
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
  gap: 2,
  margin: 3,
  orient: 'auto',
  allowRotate: false,
  layoutMode: 'repeat',
  format: 'png',
  quality: 0.95,
})

// —— 配置持久化 ——
const SETTINGS_KEY = 'settings'
let hydrated = false
onMounted(async () => {
  try {
    const s = await toolbox.storageGet(SETTINGS_KEY)
    if (s && typeof s === 'object') {
      Object.assign(settings, s)
      if (!PHOTO_PRESETS.some((p) => p.id === settings.photoId)) settings.photoId = 'one-inch'
      if (!CROP_RATIOS.some((r) => r.id === settings.cropRatio)) settings.cropRatio = 'spec'
      if (!PAPER_PRESETS.some((p) => p.id === settings.paperId)) settings.paperId = '6r'
    }
  } catch {}
  hydrated = true
  if (settings.segMode === 'ai' && settings.replaceBg) {
    warmupSegmenter()
      .then(() => (aiState.value = 'ready'))
      .catch((e) => {
        aiState.value = 'error'
        aiError.value = String(e?.message || e || '加载失败')
        fetch('plugin://localhost/debuglog/AI_MODEL_ERROR ' + aiError.value.slice(0, 300)).catch(() => {})
      })
  }
})
watch(
  settings,
  () => {
    if (hydrated) toolbox.storageSet(SETTINGS_KEY, JSON.parse(JSON.stringify(settings))).catch(() => {})
  },
  { deep: true }
)

// —— 规格 / 排版 ——
const basePhotoSpec = computed(() => {
  const p = PHOTO_PRESETS.find((x) => x.id === settings.photoId)
  return p ? { w: p.w, h: p.h, name: p.name } : { w: Number(settings.customPhoto.w) || 25, h: Number(settings.customPhoto.h) || 35, name: '自定义' }
})
const photoSpec = computed(() => {
  const b = basePhotoSpec.value
  const it = current.value
  const originalAspect = it?.working ? it.working.width / it.working.height : 0
  const r = resolvePhotoSize({
    specW: b.w,
    specH: b.h,
    ratioId: settings.cropRatio,
    customW: settings.customRatio.w,
    customH: settings.customRatio.h,
    originalAspect,
  })
  return { w: r.w, h: r.h, name: b.name }
})
const cropRatioActive = computed(() => settings.cropRatio !== 'spec')
const fmtMm = (v) => String(Math.round(Number(v || 0) * 10) / 10)
const paperSpec = computed(() => {
  const p = PAPER_PRESETS.find((x) => x.id === settings.paperId)
  return p
    ? { w: p.w, h: p.h, name: p.name }
    : { w: Number(settings.customPaper.w) || 152.4, h: Number(settings.customPaper.h) || 101.6, name: '自定义' }
})
const photoPixels = computed(() => ({ w: mmToPx(photoSpec.value.w, settings.dpi), h: mmToPx(photoSpec.value.h, settings.dpi) }))
const layout = computed(() =>
  computeLayout({
    paperW: paperSpec.value.w,
    paperH: paperSpec.value.h,
    photoW: photoSpec.value.w,
    photoH: photoSpec.value.h,
    gap: settings.gap,
    margin: settings.margin,
    orient: settings.orient,
    allowRotate: settings.allowRotate,
  })
)
const layoutText = computed(() => describeLayout(layout.value))

// —— 预览画布 ——
const previewCanvas = computed(() => {
  if (picking.value && current.value) return current.value.working
  return singleCanvas.value
})
const singleCanvas = computed(() => {
  const it = current.value
  if (!it) return null
  return renderPhoto({
    source: it.img,
    cutCanvas: it.cut,
    targetW: photoPixels.value.w,
    targetH: photoPixels.value.h,
    bgColor: settings.bgColor,
    zoom: settings.zoom,
    offsetY: settings.offsetY,
    offsetX: settings.offsetX,
    replaceBg: settings.replaceBg,
  })
})
function photoForItem(it) {
  return renderPhoto({
    source: it.img,
    cutCanvas: it.cut,
    targetW: photoPixels.value.w,
    targetH: photoPixels.value.h,
    bgColor: settings.bgColor,
    zoom: settings.zoom,
    offsetY: settings.offsetY,
    offsetX: settings.offsetX,
    replaceBg: settings.replaceBg,
  })
}
const layoutPhotos = computed(() => {
  if (!current.value) return []
  if (settings.layoutMode === 'sequence' && items.value.length > 1) return items.value.map((it) => photoForItem(it))
  return [singleCanvas.value]
})
const layoutCanvas = computed(() => {
  if (!layout.value || !layoutPhotos.value.length) return null
  return renderLayout({ photos: layoutPhotos.value, layout: layout.value, dpi: settings.dpi })
})

function drawSingle() {
  const el = singleViewRef.value
  const src = previewCanvas.value
  if (!el || !src) return
  if (el.width !== src.width) el.width = src.width
  if (el.height !== src.height) el.height = src.height
  el.getContext('2d').drawImage(src, 0, 0)
}
watch(previewCanvas, () => nextTick(drawSingle), { flush: 'post' })
onMounted(() => nextTick(drawSingle))

// —— 文件导入 ——
let stopDrop = () => {}
onMounted(() => {
  stopDrop = useNativeFileDrop({
    onFiles: (files) => addFiles(files),
    onDragState: (v) => (dragging.value = v),
  })
})
onUnmounted(() => {
  stopDrop()
  items.value.forEach((it) => it.url && URL.revokeObjectURL(it.url))
})

function pickFile() {
  fileInput.value?.click()
}
function onFileChange(e) {
  addFiles(e.target.files)
  e.target.value = ''
}
async function addFiles(list) {
  const imgs = Array.from(list || []).filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name))
  if (!imgs.length) {
    error.value = '请选择图片文件（JPG / PNG / WebP 等）'
    return
  }
  error.value = ''
  saved.value = ''
  const start = items.value.length
  busy.value = true
  try {
    for (const f of imgs) {
      const url = URL.createObjectURL(f)
      try {
        const img = await loadImage(url)
        const working = toWorkingCanvas(img)
        items.value.push({ key: `${Date.now()}-${Math.random()}`, name: f.name, url, img: markRaw(img), working: markRaw(working), cut: null, bg: null })
      } catch (e) {
        URL.revokeObjectURL(url)
        error.value = `${f.name} 解码失败`
      }
    }
  } finally {
    busy.value = false
  }
  if (items.value.length > start) {
    currentIdx.value = start
    await recutCurrent()
    tab.value = 'single'
  }
}

let recutSeq = 0
async function recutItem(it) {
  if (!it) return
  if (!settings.replaceBg) {
    it.cut = null
    it.bg = null
    return
  }
  const seq = ++recutSeq
  busy.value = true
  try {
    const opts = {
      tolerance: settings.tolerance,
      softness: settings.softness,
      edgeRefine: settings.edgeRefine,
    }
    let res
    if (settings.segMode === 'ai') {
      try {
        res = await segmentPerson(it.working, opts)
      } catch (e) {
        settings.segMode = 'color'
        error.value = `人像分割不可用（${e.message || e}），已切换为纯色换底`
        res = cutOut(it.working, { ...opts, sampleColor: settings.sampleColor })
      }
    } else {
      res = cutOut(it.working, { ...opts, sampleColor: settings.sampleColor })
    }
    if (seq !== recutSeq) return
    it.cut = markRaw(res.canvas)
    it.bg = res.bg
  } catch (e) {
    if (seq === recutSeq) error.value = `抠图失败：${e.message || e}`
  } finally {
    if (seq === recutSeq) busy.value = false
  }
}
async function recutCurrent() {
  await recutItem(current.value)
}

let recutTimer = null
watch(
  () => [settings.replaceBg, settings.segMode, settings.tolerance, settings.softness, settings.edgeRefine, settings.sampleColor ? settings.sampleColor.join(',') : ''],
  () => {
    clearTimeout(recutTimer)
    recutTimer = setTimeout(() => recutCurrent(), 250)
  }
)

async function selectItem(i) {
  currentIdx.value = i
  picking.value = false
  if (!settings.replaceBg || current.value?.cut) return
  await recutCurrent()
}
function removeItem(i) {
  const it = items.value[i]
  if (it?.url) URL.revokeObjectURL(it.url)
  items.value.splice(i, 1)
  if (currentIdx.value >= items.value.length) currentIdx.value = Math.max(0, items.value.length - 1)
  if (!items.value.length) {
    picking.value = false
    saved.value = ''
  }
}

// —— 从原图取色 ——
function canvasPoint(e, cv) {
  const r = e.currentTarget.getBoundingClientRect()
  const scale = Math.min(r.width / cv.width, r.height / cv.height)
  const dispW = cv.width * scale
  const dispH = cv.height * scale
  const ox = (r.width - dispW) / 2
  const oy = (r.height - dispH) / 2
  const clamp = (v, hi) => Math.max(0, Math.min(hi - 1, Math.round(v)))
  return {
    x: clamp((e.clientX - r.left - ox) / scale, cv.width),
    y: clamp((e.clientY - r.top - oy) / scale, cv.height),
  }
}
function onPreviewClick(e) {
  if (!picking.value || !current.value) return
  const cv = current.value.working
  const pt = canvasPoint(e, cv)
  const d = cv.getContext('2d').getImageData(pt.x, pt.y, 1, 1).data
  settings.sampleColor = [d[0], d[1], d[2]]
  picking.value = false
  recutCurrent()
}

// —— 预览图拖动构图：把拖拽位移换算成裁切窗口的偏移百分比 ——
const panning = ref(false)
// 当前裁切几何：源图尺寸、裁切窗口在源图中的尺寸、可移动的偏移上限
const cropGeo = computed(() => {
  const it = current.value
  if (!it) return null
  const src = it.cut || it.working
  if (!src) return null
  const sw = src.width
  const sh = src.height
  const dw = photoPixels.value.w
  const dh = photoPixels.value.h
  if (!sw || !sh || !dw || !dh) return null
  const zoom = Math.max(1, Number(settings.zoom) || 1)
  const srcRatio = sw / sh
  const dstRatio = dw / dh
  let cw
  let ch
  if (srcRatio > dstRatio) {
    ch = sh
    cw = ch * dstRatio
  } else {
    cw = sw
    ch = cw / dstRatio
  }
  cw /= zoom
  ch /= zoom
  return {
    sw,
    sh,
    cw,
    ch,
    dw,
    dh,
    maxOX: 100 * Math.max(0, 1 - cw / sw),
    maxOY: 100 * Math.max(0, 1 - ch / sh),
  }
})
let panStart = null
function onPanStart(e) {
  if (picking.value || !current.value) return
  if (e.button !== undefined && e.button !== 0) return
  const el = singleViewRef.value
  const geo = cropGeo.value
  if (!el || !geo) return
  const rect = el.getBoundingClientRect()
  const scale = Math.min(rect.width / el.width, rect.height / el.height)
  if (!(scale > 0)) return
  panStart = {
    x: e.clientX,
    y: e.clientY,
    ox: Number(settings.offsetX) || 0,
    oy: Number(settings.offsetY) || 0,
    scale,
    geo,
  }
  panning.value = true
  try {
    el.setPointerCapture(e.pointerId)
  } catch {}
  e.preventDefault()
}
function onPanMove(e) {
  if (!panning.value || !panStart) return
  const { x, y, ox, oy, scale, geo } = panStart
  // 屏幕位移 → 画布像素 → 源图像素
  const dxSrc = ((e.clientX - x) / scale) * (geo.cw / geo.dw)
  const dySrc = ((e.clientY - y) / scale) * (geo.ch / geo.dh)
  // 向右拖动画面 ⇒ 裁切窗口左移，offsetX 减小；向下同理 offsetY 减小
  const nx = ox - (dxSrc / (geo.sw / 2)) * 100
  const ny = oy - (dySrc / (geo.sh / 2)) * 100
  const clamp = (v, lim) => Math.max(-lim, Math.min(lim, v))
  settings.offsetX = Math.round(clamp(nx, geo.maxOX))
  settings.offsetY = Math.round(clamp(ny, geo.maxOY))
}
function onPanEnd(e) {
  if (!panning.value) return
  panning.value = false
  panStart = null
  try {
    singleViewRef.value?.releasePointerCapture(e.pointerId)
  } catch {}
}
function useAutoSample() {
  settings.sampleColor = null
  recutCurrent()
}

// —— 导出 ——
const mimeOf = computed(() => (settings.format === 'jpeg' ? 'image/jpeg' : 'image/png'))
const extOf = computed(() => (settings.format === 'jpeg' ? 'jpg' : 'png'))
async function downloadSingle() {
  if (!singleCanvas.value) return
  error.value = ''
  try {
    const bytes = await encodeWithDpi(singleCanvas.value, mimeOf.value, settings.quality, settings.dpi)
    const base = (current.value?.name || '证件照').replace(/\.[^.]+$/, '')
    const path = await toolbox.pickSaveFile({
      defaultName: `${base}_${photoSpec.value.name}.${extOf.value}`,
      filters: [{ name: extOf.value.toUpperCase(), extensions: [extOf.value] }],
      bytes,
    })
    if (path) saved.value = path
  } catch (e) {
    error.value = `保存失败：${e.message || e}`
  }
}
async function downloadLayout() {
  if (!layoutCanvas.value) return
  error.value = ''
  try {
    const bytes = await encodeWithDpi(layoutCanvas.value, mimeOf.value, settings.quality, settings.dpi)
    const path = await toolbox.pickSaveFile({
      defaultName: `证件照排版_${paperSpec.value.name}_${layout.value.count}张.${extOf.value}`,
      filters: [{ name: extOf.value.toUpperCase(), extensions: [extOf.value] }],
      bytes,
    })
    if (path) saved.value = path
  } catch (e) {
    error.value = `保存失败：${e.message || e}`
  }
}
</script>

<template>
  <div class="page">
    <header class="topbar">
      <button type="button" class="btn" @click="pickFile">
        <input ref="fileInput" type="file" accept="image/*" multiple class="hidden" @change="onFileChange" />
        ＋ 上传照片
      </button>
      <strong class="brand">证件照</strong>
      <span v-if="busy" class="spinner" />
      <span class="spacer" />
      <button type="button" class="btn btn--primary" :disabled="!singleCanvas || busy" @click="downloadSingle">下载单张</button>
      <button type="button" class="btn btn--primary" :disabled="!layoutCanvas || busy" @click="downloadLayout">下载排版图</button>
    </header>
    <p v-if="error" class="bar bar--err">{{ error }}</p>
    <p v-else-if="saved" class="bar bar--ok">已保存到 {{ saved }}</p>

    <div class="body">
      <aside class="panel">
        <section class="sect">
          <h3><i>1</i> 背景颜色</h3>
          <label class="row check"><input v-model="settings.replaceBg" type="checkbox" /> 自动更换背景</label>
          <div class="swatches">
            <button
              v-for="p in BG_PRESETS"
              :key="p.value"
              type="button"
              class="sw"
              :class="{ 'sw--on': settings.bgColor.toLowerCase() === p.value }"
              :style="{ background: p.value }"
              :title="p.name"
              @click="settings.bgColor = p.value"
            />
            <label class="sw sw--custom" title="自定义底色">
              <input v-model="settings.bgColor" type="color" />
            </label>
          </div>
          <div class="row muted small">
            输出底色 <code>{{ settings.bgColor }}</code>
          </div>
          <div v-if="settings.replaceBg" class="adv">
            <div class="row">
              <span class="lbl">抠图方式</span>
              <div class="seg">
                <button type="button" :class="{ on: settings.segMode === 'ai' }" @click="settings.segMode = 'ai'; picking = false">智能人像</button>
                <button type="button" :class="{ on: settings.segMode === 'color' }" @click="settings.segMode = 'color'">纯色换底</button>
              </div>
            </div>
            <div v-if="settings.segMode === 'ai'" class="row muted small">
              {{ aiState === 'ready' ? '✓ 离线人像模型已就绪' : aiState === 'loading' ? '正在加载离线人像模型…' : '⚠ 人像模型不可用，已回退纯色换底：' + aiError }}
            </div>
            <template v-if="settings.segMode === 'color'">
              <div class="row wrap">
                <span class="lbl">原图背景</span>
                <span v-if="current && current.bg" class="dot" :style="{ background: rgbToHex(...current.bg) }" :title="rgbToHex(...current.bg)" />
                <button type="button" class="mini" :class="{ 'mini--on': picking }" @click="picking = !picking">
                  {{ picking ? '点击照片上的背景…' : '从照片取色' }}
                </button>
                <button type="button" class="mini" @click="useAutoSample">自动</button>
              </div>
              <div class="row"><span class="lbl">容差 {{ settings.tolerance }}</span><input v-model.number="settings.tolerance" type="range" min="1" max="100" class="grow" /></div>
            </template>
            <div class="row"><span class="lbl">边缘细化</span><div class="seg"><button v-for="o in [{ v: 0, n: '关闭' }, { v: 1, n: '轻' }, { v: 2, n: '中' }, { v: 3, n: '强' }]" :key="o.v" type="button" :class="{ on: settings.edgeRefine === o.v }" @click="settings.edgeRefine = o.v">{{ o.n }}</button></div></div>
            <div class="row"><span class="lbl">羽化 {{ settings.softness }} px</span><input v-model.number="settings.softness" type="range" min="0" max="6" step="1" class="grow" /></div>
            <p v-if="settings.segMode === 'ai'" class="hint">离线人像分割，适合真实生活照 / 复杂背景，自动识别人物轮廓。边缘细化可去掉轮廓毛刺与原底色描边；若发丝被误删可调低档位。</p>
            <p v-else class="hint">适合白 / 蓝 / 红等纯色背景。边缘细化可去掉人物轮廓毛刺与原底色描边；若发丝被误删，可调低细化或容差。换底不干净时点「从照片取色」再微调容差。</p>
          </div>
        </section>

        <section class="sect">
          <h3><i>2</i> 照片尺寸</h3>
          <div class="row">
            <span class="lbl">规格</span>
            <select v-model="settings.photoId" class="input grow">
              <option v-for="p in PHOTO_PRESETS" :key="p.id" :value="p.id">{{ p.name }}（{{ p.w }}×{{ p.h }}mm）</option>
              <option value="custom">自定义…</option>
            </select>
          </div>
          <div v-if="settings.photoId === 'custom'" class="row">
            <span class="lbl">尺寸</span>
            <input v-model.number="settings.customPhoto.w" type="number" min="1" step="0.5" class="input num" />
            <span>×</span>
            <input v-model.number="settings.customPhoto.h" type="number" min="1" step="0.5" class="input num" />
            <span class="muted small">mm</span>
          </div>
          <div class="row">
            <span class="lbl">剪裁比例</span>
            <select v-model="settings.cropRatio" class="input grow">
              <option v-for="r in CROP_RATIOS" :key="r.id" :value="r.id">{{ r.name }}</option>
            </select>
          </div>
          <div v-if="settings.cropRatio === 'custom'" class="row">
            <span class="lbl">比例</span>
            <input v-model.number="settings.customRatio.w" type="number" min="1" step="1" class="input num" />
            <span>:</span>
            <input v-model.number="settings.customRatio.h" type="number" min="1" step="1" class="input num" />
            <span class="muted small">宽 : 高</span>
          </div>
          <p v-if="cropRatioActive" class="hint">已按所选比例裁切，输出 {{ fmtMm(photoSpec.w) }}×{{ fmtMm(photoSpec.h) }} mm（长边沿用规格尺寸），相纸排版会自动按此尺寸计算。</p>
          <div class="row">
            <span class="lbl">分辨率</span>
            <input v-model.number="settings.dpi" type="number" min="72" max="1200" step="1" class="input num" />
            <span class="muted small">DPI · 输出 {{ photoPixels.w }}×{{ photoPixels.h }} px</span>
          </div>
          <div class="row"><span class="lbl">缩放 {{ settings.zoom.toFixed(2) }}×</span><input v-model.number="settings.zoom" type="range" min="1" max="3" step="0.05" class="grow" /></div>
          <div class="row"><span class="lbl">左右 {{ settings.offsetX }}%</span><input v-model.number="settings.offsetX" type="range" min="-100" max="100" class="grow" /></div>
          <div class="row"><span class="lbl">上下 {{ settings.offsetY }}%</span><input v-model.number="settings.offsetY" type="range" min="-100" max="100" class="grow" /></div>
          <p class="hint">也可以直接在右侧预览图上按住拖动，选择人物在画面中的位置。</p>
        </section>

        <section class="sect">
          <h3><i>3</i> 相纸排版</h3>
          <div class="row">
            <span class="lbl">相纸</span>
            <select v-model="settings.paperId" class="input grow">
              <option v-for="p in PAPER_PRESETS" :key="p.id" :value="p.id">{{ p.name }}（{{ p.w }}×{{ p.h }}mm）</option>
              <option value="custom">自定义…</option>
            </select>
          </div>
          <div v-if="settings.paperId === 'custom'" class="row">
            <span class="lbl">尺寸</span>
            <input v-model.number="settings.customPaper.w" type="number" min="1" step="0.1" class="input num" />
            <span>×</span>
            <input v-model.number="settings.customPaper.h" type="number" min="1" step="0.1" class="input num" />
            <span class="muted small">mm</span>
          </div>
          <div class="row">
            <span class="lbl">方向</span>
            <div class="seg">
              <button v-for="o in [{ v: 'auto', n: '自动' }, { v: 'portrait', n: '竖版' }, { v: 'landscape', n: '横版' }]" :key="o.v" type="button" :class="{ on: settings.orient === o.v }" @click="settings.orient = o.v">{{ o.n }}</button>
            </div>
          </div>
          <label class="row check"><input v-model="settings.allowRotate" type="checkbox" /> 允许旋转照片以放下更多（打印为横向）</label>
          <div class="row"><span class="lbl">照片间距 {{ settings.gap }} mm</span><input v-model.number="settings.gap" type="range" min="0" max="10" step="0.5" class="grow" /></div>
          <div class="row"><span class="lbl">页边距 {{ settings.margin }} mm</span><input v-model.number="settings.margin" type="range" min="0" max="20" step="0.5" class="grow" /></div>
          <div class="row">
            <span class="lbl">填充</span>
            <select v-model="settings.layoutMode" class="input grow">
              <option value="repeat">当前照片重复铺满</option>
              <option value="sequence">多张照片轮流铺满</option>
            </select>
          </div>
          <p class="result">{{ layoutText }}</p>
        </section>

        <section class="sect">
          <h3><i>4</i> 导出格式</h3>
          <div class="row">
            <span class="lbl">格式</span>
            <div class="seg">
              <button type="button" :class="{ on: settings.format === 'png' }" @click="settings.format = 'png'">PNG</button>
              <button type="button" :class="{ on: settings.format === 'jpeg' }" @click="settings.format = 'jpeg'">JPG</button>
            </div>
          </div>
          <div v-if="settings.format === 'jpeg'" class="row"><span class="lbl">质量 {{ Math.round(settings.quality * 100) }}%</span><input v-model.number="settings.quality" type="range" min="0.6" max="1" step="0.05" class="grow" /></div>
          <p class="hint">导出文件已写入 {{ settings.dpi }} DPI 物理尺寸信息。</p>
        </section>
      </aside>

      <main class="stage">
        <div class="tabs">
          <button type="button" :class="{ on: tab === 'single' }" @click="tab = 'single'">单张效果</button>
          <button type="button" :class="{ on: tab === 'layout' }" @click="tab = 'layout'">排版预览</button>
        </div>

        <div v-if="!items.length" class="empty" :class="{ 'empty--drag': dragging }" @click="pickFile">
          <p class="empty__icon">🪪</p>
          <p class="empty__title">上传一张照片开始</p>
          <p class="empty__hint">拖入图片或点击选择 · 换底色 / 定尺寸 / 自动排版，全部本地处理</p>
        </div>
        <template v-else>
          <div v-show="tab === 'single'" class="view">
            <canvas
              ref="singleViewRef"
              class="cv"
              :class="{ 'cv--pick': picking, 'cv--grab': !picking && !panning && !!current, 'cv--grabbing': panning }"
              @click="onPreviewClick"
              @pointerdown="onPanStart"
              @pointermove="onPanMove"
              @pointerup="onPanEnd"
              @pointercancel="onPanEnd"
            />
            <p class="cap">{{ current?.name }} · {{ fmtMm(photoSpec.w) }}×{{ fmtMm(photoSpec.h) }} mm · {{ photoPixels.w }}×{{ photoPixels.h }} px</p>
          </div>
          <div v-show="tab === 'layout'" class="view">
            <CanvasView :canvas="layoutCanvas" />
            <p class="cap">{{ layoutText }} · 排版面 {{ layout?.paperW }}×{{ layout?.paperH }} mm · {{ settings.dpi }} DPI</p>
          </div>
          <div class="thumbs">
            <div v-for="(it, i) in items" :key="it.key" class="thumb" :class="{ 'thumb--on': i === currentIdx }" @click="selectItem(i)">
              <img :src="it.url" alt="" />
              <button type="button" class="thumb__x" title="移除" @click.stop="removeItem(i)">×</button>
            </div>
          </div>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.page { height: 100%; display: flex; flex-direction: column; background: var(--c-bg); color: var(--c-text); }
.hidden { display: none; }
.spacer { flex: 1; }

.topbar {
  display: flex; align-items: center; gap: 10px;
  padding: 9px 14px; background: var(--c-surface); border-bottom: 1px solid var(--c-border);
}
.brand { font-size: 15px; }
.bar { margin: 0; padding: 6px 14px; font-size: 12.5px; }
.bar--err { color: var(--c-danger); background: rgba(220, 38, 38, 0.06); }
.bar--ok { color: var(--c-text-muted); }

.body { flex: 1; display: flex; min-height: 0; }
.panel { width: 348px; flex: 0 0 348px; overflow-y: auto; border-right: 1px solid var(--c-border); background: var(--c-surface); }
.sect { padding: 12px 14px; border-bottom: 1px solid var(--c-border); }
.sect h3 { margin: 0 0 10px; font-size: 13.5px; display: flex; align-items: center; gap: 7px; }
.sect h3 i { width: 19px; height: 19px; border-radius: 6px; background: var(--c-primary); color: #fff; font-style: normal; font-size: 11px; display: inline-flex; align-items: center; justify-content: center; }

.row { display: flex; align-items: center; gap: 8px; min-height: 30px; font-size: 12.5px; }
.row.wrap { flex-wrap: wrap; }
.row.check { gap: 6px; cursor: pointer; }
.lbl { flex: 0 0 auto; min-width: 62px; color: var(--c-text-muted); }
.grow { flex: 1; min-width: 0; }
.small { font-size: 11.5px; }
.muted { color: var(--c-text-muted); }
.num { width: 74px; }
.input { padding: 6px 8px; border: 1px solid var(--c-border); border-radius: 7px; background: var(--c-bg); color: var(--c-text); font-size: 12.5px; font-family: inherit; }
.input:focus { outline: 2px solid var(--c-primary); outline-offset: -1px; }
code { background: var(--c-bg); border-radius: 4px; padding: 1px 5px; font-size: 11.5px; }
.hint { margin: 6px 0 0; font-size: 11.5px; line-height: 1.55; color: var(--c-text-muted); }
.adv { border-top: 1px dashed var(--c-border); margin-top: 9px; padding-top: 8px; }
.result { margin: 9px 0 0; padding: 7px 9px; border-radius: 7px; background: rgba(59, 130, 246, 0.08); color: var(--c-primary); font-size: 12px; font-weight: 600; }

.swatches { display: flex; gap: 8px; margin: 4px 0 6px; }
.sw { width: 32px; height: 32px; border-radius: 9px; border: 2px solid var(--c-border); cursor: pointer; padding: 0; }
.sw--on { border-color: var(--c-primary); box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.25); }
.sw--custom { position: relative; overflow: hidden; display: grid; place-items: center; background: linear-gradient(135deg, #f00, #0f0, #00f); }
.sw--custom input { position: absolute; inset: -8px; width: 200%; height: 200%; border: none; padding: 0; cursor: pointer; opacity: 0; }
.dot { width: 14px; height: 14px; border-radius: 50%; border: 1px solid var(--c-border); display: inline-block; }
.mini { border: 1px solid var(--c-border); background: var(--c-bg); color: var(--c-text); border-radius: 6px; padding: 4px 8px; font-size: 11.5px; cursor: pointer; }
.mini--on { border-color: var(--c-primary); color: var(--c-primary); }

.seg { display: flex; gap: 3px; background: var(--c-bg); border-radius: 7px; padding: 3px; }
.seg button { border: none; background: transparent; color: var(--c-text-muted); border-radius: 5px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
.seg button.on { background: var(--c-primary); color: #fff; }

.stage { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.tabs { display: flex; gap: 4px; padding: 8px 14px 0; }
.tabs button { border: 1px solid transparent; background: transparent; color: var(--c-text-muted); border-radius: 8px 8px 0 0; padding: 7px 16px; font-size: 13px; cursor: pointer; }
.tabs button.on { background: var(--c-surface); border-color: var(--c-border); border-bottom-color: transparent; color: var(--c-primary); font-weight: 600; }
.view { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 0; padding: 12px 18px 4px; gap: 8px; }
.view > :first-child { flex: 1; min-height: 0; width: 100%; }
.cv { display: block; width: 100%; height: 100%; object-fit: contain; touch-action: none; user-select: none; }
.cv--grab { cursor: grab; }
.cv--grabbing { cursor: grabbing; }
.cv--pick { cursor: crosshair; outline: 2px dashed var(--c-primary); outline-offset: -2px; }
.cap { margin: 0; font-size: 12px; color: var(--c-text-muted); text-align: center; }

.empty {
  flex: 1; margin: 18px; border: 2px dashed var(--c-border); border-radius: 16px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; cursor: pointer;
}
.empty:hover, .empty--drag { border-color: var(--c-primary); background: rgba(59, 130, 246, 0.05); }
.empty__icon { font-size: 46px; margin: 0; }
.empty__title { margin: 0; font-size: 16px; font-weight: 600; }
.empty__hint { margin: 0; font-size: 12.5px; color: var(--c-text-muted); }

.thumbs { display: flex; gap: 8px; padding: 9px 14px; overflow-x: auto; border-top: 1px solid var(--c-border); background: var(--c-surface); }
.thumb { position: relative; flex: 0 0 auto; width: 62px; height: 62px; border-radius: 7px; overflow: hidden; border: 2px solid transparent; padding: 0; cursor: pointer; background: none; }
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb--on { border-color: var(--c-primary); }
.thumb__x { position: absolute; top: 1px; right: 1px; width: 17px; height: 17px; line-height: 15px; border: none; border-radius: 5px; background: rgba(15, 23, 42, 0.6); color: #fff; font-size: 12px; cursor: pointer; padding: 0; }
</style>
