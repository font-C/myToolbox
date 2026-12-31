<script setup>
import { ref, watch, onMounted } from 'vue'

const props = defineProps({ canvas: { type: Object, default: null } })
const el = ref(null)

function draw() {
  const target = el.value
  const src = props.canvas
  if (!target || !src) return
  if (target.width !== src.width) target.width = src.width
  if (target.height !== src.height) target.height = src.height
  target.getContext('2d').drawImage(src, 0, 0)
}

watch(() => props.canvas, draw, { flush: 'post' })
onMounted(draw)
defineExpose({ el })
</script>

<template>
  <canvas ref="el" class="cv" />
</template>

<style scoped>
.cv {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
</style>
