<script setup>
import { onBeforeUnmount, onMounted, ref } from "vue";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import { addBoardFiles, fetchBoard, fetchBoardRevision, saveBoardScene } from "@/components/boardsApi.js";
import { createWorkItem, disciplineLogicalToday } from "@/components/api.js";

// Доска во весь экран. Холст — Excalidraw (components/boards/boardIsland.js),
// здесь — сеть: автосохранение по ревизии, слияние, если доску успели
// поменять в другом месте, и опрос — не дописал ли её Claude.

const SAVE_DELAY = 1200;
const RETRY_DELAY = 5000;
const POLL_INTERVAL = 15000;

const route = useRoute();
const router = useRouter();
const host = ref(null);
const error = ref("");
const loading = ref(true);

const id = route.params.id;
let island = null;
let revision = 0;
const savedFiles = new Set();
let dirty = false;
let saving = null;
let saveTimer = null;
let pollTimer = null;

function setStatus(value) {
  island?.status(value);
}

function scheduleSave(delay = SAVE_DELAY) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, delay);
}

function onChange() {
  dirty = true;
  setStatus("pending");
  scheduleSave();
}

async function pull() {
  const remote = await fetchBoard(id);
  island.merge(remote);
  revision = remote.revision;
  remote.files.forEach((f) => savedFiles.add(f.id));
}

async function uploadFiles(files) {
  for (const f of Object.values(files)) {
    if (savedFiles.has(f.id)) continue;
    await addBoardFiles(id, [{ id: f.id, mimeType: f.mimeType, dataURL: f.dataURL }]);
    savedFiles.add(f.id);
  }
}

async function writeScene() {
  dirty = false;
  const { elements, appState, files } = island.scene();
  // Сначала картинки: сцена без своих картинок на другом устройстве
  // откроется с пустыми рамками.
  await uploadFiles(files);
  try {
    ({ revision } = await saveBoardScene(id, elements, appState, revision));
  } catch (e) {
    if (e.status !== 409) throw e;
    // Доску уже поменяли в другом месте: вписываем чужое и сохраняем общее.
    await pull();
    dirty = true;
  }
}

async function save() {
  if (saving || !dirty) return saving;
  clearTimeout(saveTimer);
  let failed = false;
  saving = writeScene()
    .then(() => setStatus(dirty ? "pending" : "saved"))
    .catch((e) => {
      console.warn("[board] не сохранилось:", e);
      failed = dirty = true;
      setStatus("error");
    })
    .finally(() => {
      saving = null;
      if (dirty && island) scheduleSave(failed ? RETRY_DELAY : SAVE_DELAY);
    });
  return saving;
}

async function poll() {
  if (document.hidden || saving || dirty || !island) return;
  try {
    const { revision: current } = await fetchBoardRevision(id);
    if (current !== revision && !dirty && !saving) await pull();
  } catch (e) {
    console.warn("[board] опрос:", e);
  }
}

async function toToday(texts) {
  const date = disciplineLogicalToday();
  for (const title of texts) await createWorkItem({ date, title });
}

function openLink(link, event) {
  if (!link?.startsWith(window.location.origin)) return;
  event.preventDefault();
  router.push(link.slice(window.location.origin.length));
}

function warnUnsaved(e) {
  if (!dirty && !saving) return;
  e.preventDefault();
  e.returnValue = "";
}

onMounted(async () => {
  try {
    const [board, { mountBoard }] = await Promise.all([fetchBoard(id), import("@/components/boards/boardIsland.js")]);
    document.title = board.title;
    revision = board.revision;
    board.files.forEach((f) => savedFiles.add(f.id));
    loading.value = false;
    island = mountBoard(host.value, board, {
      change: onChange,
      toToday,
      linkOpen: openLink,
      back: () => router.push("/boards"),
    });
    pollTimer = setInterval(poll, POLL_INTERVAL);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("beforeunload", warnUnsaved);
  } catch (e) {
    loading.value = false;
    error.value = e.message;
  }
});

onBeforeRouteLeave(async () => {
  if (dirty) await save();
  await saving;
});

onBeforeUnmount(() => {
  clearTimeout(saveTimer);
  clearInterval(pollTimer);
  document.removeEventListener("visibilitychange", poll);
  window.removeEventListener("beforeunload", warnUnsaved);
  island?.unmount();
  island = null;
});
</script>

<template>
  <div class="board-page">
    <div ref="host" class="board-host" />
    <div v-if="loading" class="board-note">Открываю доску…</div>
    <div v-else-if="error" class="board-note">
      {{ error }}
      <button class="board-btn" @click="router.push('/boards')">← Все доски</button>
    </div>
  </div>
</template>

<style>
/* Без scoped: кнопки рисует React внутри Excalidraw, scoped-атрибутов у них нет. */
.board-page {
  position: fixed;
  inset: 0;
  z-index: 5;
  background: #fff;
}

.board-host {
  width: 100%;
  height: 100%;
}

.board-note {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  justify-content: center;
  color: #555;
  font-size: 15px;
}

.board-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.board-sticky {
  position: relative;
  display: flex;
}

.board-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: var(--island-bg-color, #fff);
  box-shadow: var(--shadow-island, 0 0 0 1px #e0e0e0);
  color: var(--text-primary-color, #1b1b1f);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  white-space: nowrap;
}

.board-btn:hover:not(:disabled) {
  background: var(--button-hover-bg, #f1f0ff);
}

.board-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.board-sticky .board-btn:first-child {
  border-radius: 8px 0 0 8px;
}

.board-more {
  border-radius: 0 8px 8px 0;
  padding: 0 6px;
}

.board-swatch {
  display: inline-block;
  width: 16px;
  height: 16px;
  border-radius: 3px;
  border: 1px solid rgba(0, 0, 0, 0.15);
  padding: 0;
}

.board-swatch.is-big {
  width: 26px;
  height: 26px;
  cursor: pointer;
}

.board-palette {
  position: absolute;
  top: 42px;
  right: 0;
  display: flex;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  background: var(--island-bg-color, #fff);
  box-shadow: var(--shadow-island, 0 0 0 1px #e0e0e0);
  z-index: 10;
}

.board-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--color-gray-50, #888);
  white-space: nowrap;
}

.board-status::before {
  content: "";
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #40c057;
}

.board-status.is-pending::before {
  background: #fab005;
}

.board-status.is-error::before {
  background: #fa5252;
}
</style>
