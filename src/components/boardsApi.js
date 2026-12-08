// API досок — back-m api/handler/board.go.

import { API_BASE_URL, authorizedFetch } from "@/components/api.js";

const BOARDS = `${API_BASE_URL}/api/v1/boards`;

// Ошибка несёт код и тело: на 409 вызывающему нужна ревизия из ответа.
async function request(url, options = {}) {
  const response = await authorizedFetch(url, options);
  const text = response.status === 204 ? "" : await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const error = new Error(data?.error || `ошибка запроса (${response.status})`);
    error.status = response.status;
    error.body = data;
    throw error;
  }
  return data;
}

export const fetchBoards = () => request(BOARDS);
export const createBoard = (title) => request(BOARDS, { method: "POST", body: JSON.stringify({ title }) });
export const fetchBoard = (id) => request(`${BOARDS}/${id}`);
export const fetchBoardRevision = (id) => request(`${BOARDS}/${id}/revision`);
export const renameBoard = (id, title) =>
  request(`${BOARDS}/${id}`, { method: "PATCH", body: JSON.stringify({ title }) });
export const deleteBoard = (id) => request(`${BOARDS}/${id}`, { method: "DELETE" });
export const saveBoardScene = (id, elements, appState, revision) =>
  request(`${BOARDS}/${id}/scene`, { method: "PUT", body: JSON.stringify({ elements, appState, revision }) });
export const addBoardFiles = (id, files) =>
  request(`${BOARDS}/${id}/files`, { method: "POST", body: JSON.stringify({ files }) });
