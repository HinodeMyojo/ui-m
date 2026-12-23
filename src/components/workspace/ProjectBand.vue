<script setup>
// Шапка дела на доске дня: из какой оно задачи с главной. Справа — место под
// срок и пометки (slot).
defineProps({
  project: { type: Object, required: true }, // { title, color, sticker }
});
</script>

<template>
  <div class="pb" :style="{ '--project': project.color }">
    <span v-if="project.sticker" class="pb-sticker">{{ project.sticker }}</span>
    <span class="pb-title" :title="project.title">{{ project.title }}</span>
    <slot />
  </div>
</template>

<style scoped>
.pb {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px 5px 14px;
  background: color-mix(in srgb, var(--project) 26%, #191b22);
  border-bottom: 1px solid color-mix(in srgb, var(--project) 38%, transparent);
  color: color-mix(in srgb, var(--project) 35%, #fff);
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.3;
}

.pb-sticker {
  font-size: 13px;
}

.pb-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
