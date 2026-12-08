// Доска — Excalidraw, React-компонент на Vue-сайте. Живёт островом, как
// диаграмма LikeC4: Vue отдаёт узел DOM и обработчики, сеть остаётся во Vue.
import { createElement as h, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  CaptureUpdateAction,
  Excalidraw,
  FONT_FAMILY,
  MainMenu,
  ROUNDNESS,
  convertToExcalidrawElements,
  hashElementsVersion,
  newElementWith,
  reconcileElements,
  restoreElements,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";

// Шрифты лежат в сборке сайта (vite.config.mjs), иначе Excalidraw тянет их
// с esm.sh. В dev их там нет — пусть берёт с CDN.
if (import.meta.env.PROD) window.EXCALIDRAW_ASSET_PATH = "/excalidraw/";

// Те же цвета знает коннектор Claude (back-m boardAssistant.go): по ним он
// пишет «жёлтый стикер» и раскладывает надиктованное.
export const STICKY_COLORS = [
  { key: "yellow", hex: "#ffec99", name: "жёлтый" },
  { key: "green", hex: "#b2f2bb", name: "зелёный" },
  { key: "blue", hex: "#a5d8ff", name: "синий" },
  { key: "pink", hex: "#fcc2d7", name: "розовый" },
  { key: "orange", hex: "#ffd8a8", name: "оранжевый" },
  { key: "violet", hex: "#d0bfff", name: "фиолетовый" },
  { key: "gray", hex: "#e9ecef", name: "серый" },
];
const STICKY_SIZE = 200;
const STICKY_COLOR_KEY = "board.sticky";

// Удалённые элементы хранятся сутки: за это время вкладка на другом
// устройстве узнает, что их стёрли, и не вернёт обратно.
const TOMBSTONE_TTL = 24 * 60 * 60 * 1000;

const VIEW_SAVE_DELAY = 500;

function readView(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch {
    return {};
  }
}

// Текст выделенного: подпись фигуры или сам текстовый блок.
function selectedTexts(api, selectedIds) {
  const elements = api.getSceneElements();
  const byId = new Map(elements.map((el) => [el.id, el]));
  const picked = [];
  for (const el of elements) {
    if (!selectedIds[el.id]) continue;
    if (el.type === "text") {
      const owner = el.containerId ? byId.get(el.containerId) : el;
      if (owner && el.originalText.trim()) picked.push({ owner, text: el.originalText.trim() });
      continue;
    }
    const label = el.boundElements?.find((b) => b.type === "text");
    const text = label && byId.get(label.id)?.originalText.trim();
    if (text) picked.push({ owner: el, text });
  }
  return [...new Map(picked.map((p) => [p.owner.id, p])).values()];
}

function addSticky(api, color, at) {
  const state = api.getAppState();
  const center =
    at ||
    viewportCoordsToSceneCoords(
      { clientX: state.offsetLeft + state.width / 2, clientY: state.offsetTop + state.height / 2 },
      state,
    );
  const elements = api.getSceneElementsIncludingDeleted();
  let x = center.x - STICKY_SIZE / 2;
  let y = center.y - STICKY_SIZE / 2;
  // Второй стикер подряд из той же точки ложится лесенкой, а не ровно поверх.
  while (elements.some((el) => !el.isDeleted && el.x === x && el.y === y)) {
    x += 24;
    y += 24;
  }
  const [sticky] = convertToExcalidrawElements([
    {
      type: "rectangle",
      x,
      y,
      width: STICKY_SIZE,
      height: STICKY_SIZE,
      backgroundColor: color,
      strokeColor: color,
      fillStyle: "solid",
      roughness: 0,
      roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS },
    },
  ]);
  api.updateScene({
    elements: [...elements, sticky],
    appState: { selectedElementIds: { [sticky.id]: true }, activeTool: { ...state.activeTool, type: "selection" } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  // Enter на выделенной фигуре — ввод подписи: стикер сразу ждёт текст.
  requestAnimationFrame(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}

function StickyButton({ api, compact }) {
  const [color, setColor] = useState(localStorage.getItem(STICKY_COLOR_KEY) || STICKY_COLORS[0].hex);
  const [open, setOpen] = useState(false);
  const pick = (hex) => {
    setColor(hex);
    setOpen(false);
    localStorage.setItem(STICKY_COLOR_KEY, hex);
    addSticky(api, hex);
  };
  return h(
    "div",
    { className: "board-sticky" },
    h(
      "button",
      { className: "board-btn", title: "Стикер (N)", onClick: () => addSticky(api, color) },
      h("span", { className: "board-swatch", style: { background: color } }),
      !compact && "Стикер",
    ),
    h("button", { className: "board-btn board-more", title: "Цвет стикера", onClick: () => setOpen(!open) }, "▾"),
    open &&
      h(
        "div",
        { className: "board-palette" },
        STICKY_COLORS.map((c) =>
          h("button", {
            key: c.key,
            className: "board-swatch is-big",
            title: c.name,
            style: { background: c.hex },
            onClick: () => pick(c.hex),
          }),
        ),
      ),
  );
}

function TodayButton({ api, selectedIds, onToToday, todayUrl }) {
  const [busy, setBusy] = useState(false);
  // Уже отправленный стикер несёт ссылку на «Сегодня» — второй раз не предлагаем.
  const picked = selectedTexts(api, selectedIds).filter((p) => p.owner.link !== todayUrl);
  if (!picked.length) return null;

  const send = async () => {
    setBusy(true);
    try {
      await onToToday(picked.map((p) => p.text));
      const marked = new Set(picked.map((p) => p.owner.id));
      api.updateScene({
        elements: api
          .getSceneElementsIncludingDeleted()
          .map((el) => (marked.has(el.id) ? newElementWith(el, { link: todayUrl }) : el)),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      api.setToast({ message: picked.length === 1 ? "Добавлено в «Сегодня»" : `В «Сегодня»: ${picked.length}` });
    } catch (e) {
      api.setToast({ message: e.message, closable: true });
    } finally {
      setBusy(false);
    }
  };
  return h(
    "button",
    { className: "board-btn", disabled: busy, title: "Завести дела на сегодня из выделенного", onClick: send },
    busy ? "…" : picked.length === 1 ? "📅 В Сегодня" : `📅 В Сегодня (${picked.length})`,
  );
}

const STATUS_TEXT = {
  saved: "Сохранено",
  pending: "Сохраняю…",
  error: "Не сохранено — повторю",
};

function Board(props) {
  const [api, setApi] = useState(null);
  const [status, setStatus] = useState("saved");
  useEffect(() => props.onStatusSetter(setStatus), []);
  const latest = useRef(props);
  latest.current = props;
  const pointer = useRef(null);

  useEffect(() => {
    if (!api) return undefined;
    props.onReady(api);
    // N — стикер под курсором. По коду клавиши, чтобы работало и в русской раскладке.
    const onKey = (e) => {
      if (e.code !== "KeyN" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.target.closest?.("input, textarea, [contenteditable]")) return;
      const state = api.getAppState();
      if (state.editingTextElement || state.viewModeEnabled) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      addSticky(api, localStorage.getItem(STICKY_COLOR_KEY) || STICKY_COLORS[0].hex, pointer.current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [api]);

  return h(
    Excalidraw,
    {
      excalidrawAPI: setApi,
      initialData: props.initialData,
      langCode: "ru-RU",
      name: props.title,
      aiEnabled: false,
      handleKeyboardGlobally: true,
      UIOptions: { canvasActions: { loadScene: false, saveToActiveFile: false } },
      onChange: (elements, appState, files) => latest.current.onChange(elements, appState, files),
      onPointerUpdate: ({ pointer: p }) => {
        pointer.current = { x: p.x, y: p.y };
      },
      onLinkOpen: (element, event) => latest.current.onLinkOpen(element.link, event),
      renderTopRightUI: (isMobile, appState) =>
        api &&
        h(
          "div",
          { className: "board-top" },
          h(TodayButton, {
            api,
            selectedIds: appState.selectedElementIds,
            onToToday: latest.current.onToToday,
            todayUrl: latest.current.todayUrl,
          }),
          h(StickyButton, { api, compact: isMobile }),
          h("span", {
            className: `board-status is-${status}`,
            title: STATUS_TEXT[status],
          }, isMobile ? "" : STATUS_TEXT[status]),
        ),
    },
    h(
      MainMenu,
      null,
      h(MainMenu.Item, { onSelect: () => latest.current.onBack() }, "← Все доски"),
      h(MainMenu.Separator),
      h(MainMenu.DefaultItems.SearchMenu),
      h(MainMenu.DefaultItems.SaveAsImage),
      h(MainMenu.DefaultItems.Export),
      h(MainMenu.DefaultItems.ClearCanvas),
      h(MainMenu.Separator),
      h(MainMenu.DefaultItems.ToggleTheme),
      h(MainMenu.DefaultItems.ChangeCanvasBackground),
      h(MainMenu.DefaultItems.Help),
    ),
  );
}

function sceneSignature(elements, appState, files) {
  return [hashElementsVersion(elements), appState.viewBackgroundColor, Object.keys(files).length].join("|");
}

// mountBoard рисует доску в host. board — ответ GET /boards/:id; on.change
// зовётся, только когда поменялась сама доска, а не прокрутка или выделение.
export function mountBoard(host, board, on) {
  const viewKey = `board.view.${board.id}`;
  const view = readView(viewKey);
  const elements = restoreElements(board.elements, null, { refreshDimensions: true, repairBindings: true });
  const initialData = {
    elements,
    files: Object.fromEntries(board.files.map((f) => [f.id, { ...f, created: Date.now() }])),
    appState: {
      ...board.appState,
      ...view,
      // Чистый вид, как у стикерной доски, а не набросок от руки.
      currentItemFontFamily: FONT_FAMILY.Nunito,
      currentItemRoughness: 0,
    },
    scrollToContent: !view.zoom,
  };

  let api = null;
  let signature = null;
  let viewTimer = null;
  let setStatus = () => {};

  const onChange = (els, appState, files) => {
    const next = sceneSignature(els, appState, files);
    // Первый вызов — сама загрузка: запоминаем, ничего не сохраняем.
    if (signature !== null && next !== signature) on.change();
    signature = next;

    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      const { scrollX, scrollY, zoom, theme } = appState;
      localStorage.setItem(viewKey, JSON.stringify({ scrollX, scrollY, zoom, theme }));
    }, VIEW_SAVE_DELAY);
  };

  const root = createRoot(host);
  root.render(
    h(Board, {
      initialData,
      title: board.title,
      todayUrl: `${window.location.origin}/today`,
      onReady: (a) => (api = a),
      onStatusSetter: (set) => (setStatus = set),
      onChange,
      onToToday: on.toToday,
      onLinkOpen: on.linkOpen,
      onBack: on.back,
    }),
  );

  return {
    // scene — что отправить на сервер: элементы с удалёнными за последние
    // сутки, фон доски и картинки.
    scene() {
      const cutoff = Date.now() - TOMBSTONE_TTL;
      const state = api.getAppState();
      return {
        elements: api.getSceneElementsIncludingDeleted().filter((el) => !el.isDeleted || el.updated > cutoff),
        appState: { viewBackgroundColor: state.viewBackgroundColor },
        files: api.getFiles(),
      };
    },
    // merge — вписать сцену с сервера: побеждает более поздняя правка
    // каждого элемента, свои несохранённые правки не теряются.
    merge(remote) {
      const local = api.getSceneElementsIncludingDeleted();
      const restored = restoreElements(remote.elements, null, { refreshDimensions: true, repairBindings: true });
      const merged = reconcileElements(local, restored, api.getAppState());
      const known = api.getFiles();
      const files = remote.files.filter((f) => !known[f.id]).map((f) => ({ ...f, created: Date.now() }));
      if (files.length) api.addFiles(files);
      api.updateScene({
        elements: merged,
        appState: remote.appState?.viewBackgroundColor
          ? { viewBackgroundColor: remote.appState.viewBackgroundColor }
          : undefined,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      // Пришедшее с сервера уже сохранено: onChange не должен считать его правкой.
      signature = sceneSignature(api.getSceneElementsIncludingDeleted(), api.getAppState(), api.getFiles());
    },
    // status — saved | pending | error, кружок в правом верхнем углу.
    status(value) {
      setStatus(value);
    },
    unmount() {
      clearTimeout(viewTimer);
      root.unmount();
    },
  };
}
