const DEFAULT_COLOR = "#1767fd";

// Проект дела — задача главной, в которую оно вложено. У карточки дня это
// задача, к которой её привязали; без привязки проекта нет.
export function projectOfSub(sub) {
  return {
    title: sub.parentTitle,
    color: sub.parentColor || sub.color || DEFAULT_COLOR,
    sticker: sub.parentSticker,
  };
}

export function projectOfItem(item) {
  const task = item.tasks?.[0];
  if (!task) return null;
  if (!task.parentId) {
    return { title: task.title, color: task.color || DEFAULT_COLOR, sticker: task.sticker };
  }
  if (!task.parentTitle) return null; // задачу-родителя удалили
  return {
    title: task.parentTitle,
    color: task.parentColor || task.color || DEFAULT_COLOR,
    sticker: task.parentSticker,
  };
}
