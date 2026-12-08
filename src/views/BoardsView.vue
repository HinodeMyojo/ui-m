<script setup>
import { nextTick, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { createBoard, deleteBoard, fetchBoards, renameBoard } from "@/components/boardsApi.js";

// Раздел «Доски»: бесконечные холсты для раскладки мыслей. Claude с
// коннектором кладёт на них стикеры сам (инструменты board_*).

const router = useRouter();
const list = ref([]);
const loading = ref(true);
const error = ref("");
const busy = ref(false);
const renaming = ref(null);
const draft = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  try {
    list.value = (await fetchBoards()) || [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

async function create() {
  busy.value = true;
  try {
    const board = await createBoard("");
    router.push(`/boards/${board.id}`);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}

async function startRename(board) {
  renaming.value = board.id;
  draft.value = board.title;
  await nextTick();
  document.querySelector(".brd-rename")?.select();
}

async function finishRename(board) {
  if (renaming.value !== board.id) return;
  renaming.value = null;
  const title = draft.value.trim();
  if (!title || title === board.title) return;
  try {
    await renameBoard(board.id, title);
    board.title = title;
  } catch (e) {
    error.value = e.message;
  }
}

async function remove(board) {
  if (!confirm(`Удалить доску «${board.title}» со всем, что на ней? Вернуть будет нельзя.`)) return;
  try {
    await deleteBoard(board.id);
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

function when(iso) {
  return new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

onMounted(load);
</script>

<template>
  <div class="brd">
    <div class="brd-head">
      <h1>🗒️ Доски</h1>
      <button class="brd-btn is-primary" :disabled="busy" @click="create">＋ Новая доска</button>
    </div>

    <div v-if="error" class="brd-error">{{ error }}</div>

    <div v-if="loading" class="brd-empty">Загружаю…</div>
    <template v-else>
      <div v-if="!list.length" class="brd-card brd-hello">
        <div class="brd-hello-emoji">🗒️</div>
        <b>Досок пока нет</b>
        <p class="brd-muted">
          Доска — бесконечный холст: стикеры (клавиша N), рамки, стрелки, текст, рисунки от руки и картинки.
          Выделенные стикеры одной кнопкой становятся делами в «Сегодня». Claude с коннектором сайта
          раскладывает надиктованное сам: «накидай на доску „Отпуск“ всё, что я сейчас скажу».
        </p>
        <button class="brd-btn is-primary" :disabled="busy" @click="create">＋ Первая доска</button>
      </div>

      <section
        v-for="b in list"
        :key="b.id"
        class="brd-card brd-item"
        role="link"
        tabindex="0"
        @click="renaming !== b.id && router.push(`/boards/${b.id}`)"
        @keyup.enter="renaming !== b.id && router.push(`/boards/${b.id}`)"
      >
        <input
          v-if="renaming === b.id"
          v-model="draft"
          class="brd-rename"
          maxlength="200"
          @click.stop
          @keyup.enter.stop="finishRename(b)"
          @keyup.esc="renaming = null"
          @blur="finishRename(b)"
        />
        <span v-else class="brd-title">{{ b.title }}</span>
        <div class="brd-row">
          <span class="brd-muted">
            {{ b.elementCount ? `элементов ${b.elementCount}` : "пустая" }} · {{ when(b.updatedAt) }}
          </span>
          <span class="brd-actions" @click.stop>
            <button class="brd-btn is-small is-ghost" title="Переименовать" @click="startRename(b)">✏️</button>
            <button class="brd-btn is-small is-ghost" title="Удалить" @click="remove(b)">🗑</button>
          </span>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.brd {
  --brd-card: #1c1e27;
  --brd-card-2: #242733;
  --brd-line: #2c303c;
  --brd-text: #eef0f6;
  --brd-muted: #8a8fa3;
  --brd-accent: #8b7cff;

  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  min-height: 100vh;
  padding: 14px 14px 90px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--brd-text);
  box-sizing: border-box;
}

.brd-head,
.brd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.brd-head h1 {
  margin: 0;
  font-size: 24px;
}

.brd-actions {
  display: flex;
  gap: 4px;
}

.brd-card {
  border-radius: 16px;
  border: 1px solid var(--brd-line);
  background: var(--brd-card);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.brd-item {
  cursor: pointer;
}

.brd-item:hover {
  border-color: var(--brd-accent);
}

.brd-title {
  font-size: 16px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.brd-rename {
  font: inherit;
  font-size: 16px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid var(--brd-accent);
  background: var(--brd-card-2);
  color: var(--brd-text);
}

.brd-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 40px;
  padding: 0 14px;
  border-radius: 12px;
  border: 1px solid var(--brd-line);
  background: var(--brd-card-2);
  color: var(--brd-text);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  white-space: nowrap;
}

.brd-btn:hover:not(:disabled) {
  border-color: var(--brd-accent);
}

.brd-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.brd-btn.is-primary {
  background: var(--brd-accent);
  border-color: var(--brd-accent);
  color: #fff;
}

.brd-btn.is-small {
  min-height: 32px;
  padding: 0 10px;
  font-size: 13px;
}

.brd-btn.is-ghost {
  background: transparent;
  border-color: transparent;
}

.brd-muted,
.brd-empty {
  color: var(--brd-muted);
  font-size: 14px;
  line-height: 1.5;
  margin: 0;
}

.brd-empty {
  text-align: center;
  padding: 20px 0;
}

.brd-hello {
  align-items: center;
  text-align: center;
  padding: 28px 18px;
}

.brd-hello-emoji {
  font-size: 40px;
}

.brd-error {
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(239, 91, 91, 0.45);
  background: rgba(239, 91, 91, 0.1);
  color: #ffb4b4;
  font-size: 14px;
}
</style>
