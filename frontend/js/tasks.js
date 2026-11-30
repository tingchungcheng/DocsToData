// Tasks board, beside the Projects board on the same page.
//
// Signed-in tasks live in data/tasks.db via /tasks. Guest mode keeps them in
// memory for this visit only. Hovering a card opens its details; clicking
// keeps that panel open. Motion follows the reduced-motion setting through
// motion.js (and the global CSS rule).

import { api } from "./api.js";
import { isGuest } from "./guest.js";
import { applyI18n, getLanguage, t } from "./i18n.js";
import { popIn } from "./motion.js";
import { onSettingsChange } from "./settings.js";
import { activateProjects, ensureProjectsLoaded, listProjects } from "./projects.js";
import { showToast } from "./toast.js";

const MODE_KEY = "d2d.board.v1";
const STATUSES = ["todo", "in_progress", "review", "done"];
const COLORS = ["teal", "blue", "amber", "rose", "violet", "slate"];

const projectsPane = document.getElementById("projectsPane");
const tasksPane = document.getElementById("tasksPane");
const boardEl = document.getElementById("tasksBoard");
const countEl = document.getElementById("tasksCount");
const guestNote = document.getElementById("tasksGuestNote");
const switchEl = document.getElementById("boardSwitch");

const panel = document.createElement("aside");
panel.className = "task-panel hidden";
panel.setAttribute("role", "dialog");
panel.setAttribute("aria-label", "Task");
document.body.appendChild(panel);

let tasks = [];
let guestTasks = null;
let loaded = false;
let dragId = null;
let panelTaskId = null;
let pinned = false;
let calField = null;
let calMonth = new Date();
let hoverTimer = 0;
let closeTimer = 0;
let saveTimer = 0;
const pending = new Map();

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function byId(id) {
  return tasks.find((task) => task.id === id) || null;
}

function isoOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function seedGuest() {
  const now = new Date().toISOString();
  return [
    {
      id: "guest-brief",
      ticket: "TASK-001",
      title: "Confirm the quotation terms",
      description: "Check the payment schedule and validity date before it goes out.",
      status: "todo",
      start_date: isoOffset(0),
      due_date: isoOffset(4),
      labels: [{ name: "Finance", color: "amber" }],
      project_id: null,
      project_name: null,
      order: 0,
      created_at: now,
      updated_at: now,
    },
    {
      id: "guest-review",
      ticket: "TASK-002",
      title: "Review the UI against the request form",
      description: "Match the screens to the requirements in the project request.",
      status: "in_progress",
      start_date: isoOffset(-2),
      due_date: isoOffset(2),
      labels: [{ name: "Design", color: "violet" }],
      project_id: null,
      project_name: null,
      order: 0,
      created_at: now,
      updated_at: now,
    },
    {
      id: "guest-blocked",
      ticket: "TASK-003",
      title: "Waiting on the client's sign-off",
      description: "",
      status: "review",
      start_date: null,
      due_date: isoOffset(7),
      labels: [{ name: "Blocked", color: "rose" }],
      project_id: null,
      project_name: null,
      order: 0,
      created_at: now,
      updated_at: now,
    },
  ];
}

function parseDate(value) {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
}

function isoDate(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function formatDate(value) {
  const date = parseDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat(getLanguage(), { month: "short", day: "numeric" }).format(date);
}

function nextTicket() {
  let highest = 0;
  for (const task of tasks) {
    const number = Number(String(task.ticket || "").replace(/^TASK-/, ""));
    if (number > highest) highest = number;
  }
  return `TASK-${String(highest + 1).padStart(3, "0")}`;
}

function nextOrder(status) {
  const orders = tasks.filter((task) => task.status === status).map((task) => task.order || 0);
  return orders.length ? Math.max(...orders) + 1 : 0;
}

function savedMode() {
  return window.localStorage.getItem(MODE_KEY) === "tasks" ? "tasks" : "projects";
}

function rememberMode(mode) {
  try {
    window.localStorage.setItem(MODE_KEY, mode);
  } catch {
    // Private windows can refuse storage; the choice still applies this visit.
  }
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

function renderBoard() {
  if (!boardEl) return;
  boardEl.replaceChildren();
  const total = tasks.length;
  countEl.textContent = t(total === 1 ? "tasks.countOne" : "tasks.count", { count: total });
  guestNote.classList.toggle("hidden", !isGuest());

  for (const status of STATUSES) {
    const cards = tasks.filter((task) => task.status === status).sort((a, b) => (a.order || 0) - (b.order || 0));
    const col = el("section", `board-col board-col-${status}`);
    col.dataset.status = status;
    col.setAttribute("aria-label", t(`tasks.col.${status}`));

    const head = el("header", "board-col-head");
    const titles = el("div", "board-col-titles");
    titles.append(el("h2", "board-col-title", t(`tasks.col.${status}`)), el("p", "board-col-sub", t(`tasks.col.${status}.sub`)));
    head.append(titles, el("span", "board-col-count", String(cards.length)));

    const list = el("div", "board-col-list");
    list.dataset.status = status;
    for (const task of cards) list.appendChild(renderCard(task));

    const add = el("form", "task-add");
    const input = el("input", "task-add-input");
    input.type = "text";
    input.maxLength = 200;
    input.placeholder = t("tasks.add");
    input.setAttribute("aria-label", `${t("tasks.add")} · ${t(`tasks.col.${status}`)}`);
    add.appendChild(input);
    add.addEventListener("submit", (event) => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      input.value = "";
      createTask(title, status);
    });

    wireDropZone(list);
    col.append(head, list, add);
    boardEl.appendChild(col);
  }
  placePanel();
}

function renderCard(task) {
  const node = el("article", "board-card task-card");
  node.dataset.id = task.id;
  node.draggable = true;
  if (task.id === panelTaskId) node.classList.add("is-open");

  const kicker = el("div", "task-card-kicker");
  if (task.ticket) kicker.appendChild(el("span", "task-ticket", task.ticket));
  if (task.project_name) kicker.appendChild(el("span", "task-card-project", task.project_name));
  if (kicker.childNodes.length) node.appendChild(kicker);
  node.appendChild(el("h3", "task-card-title", task.title));

  if (task.labels?.length) {
    const row = el("div", "task-card-labels");
    for (const label of task.labels) row.appendChild(el("span", `task-label task-label-${label.color}`, label.name));
    node.appendChild(row);
  }

  if (task.start_date || task.due_date) {
    const dates = el("p", "task-card-dates");
    if (task.start_date) dates.appendChild(el("span", "", `${t("tasks.start")} ${formatDate(task.start_date)}`));
    if (task.due_date) {
      const due = el("span", overdue(task) ? "is-overdue" : "", `${t("tasks.due")} ${formatDate(task.due_date)}`);
      dates.appendChild(due);
    }
    node.appendChild(dates);
  }

  let suppressClick = false;
  node.addEventListener("pointerenter", () => armHover(task.id));
  node.addEventListener("pointerleave", armClose);
  node.addEventListener("click", () => {
    if (suppressClick) return;
    pinned = true;
    openPanel(task.id);
  });
  node.addEventListener("dragstart", (event) => {
    dragId = task.id;
    node.classList.add("is-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", task.id);
    pinned = false;
    closePanel();
  });
  node.addEventListener("dragend", () => {
    dragId = null;
    suppressClick = true;
    window.setTimeout(() => {
      suppressClick = false;
    }, 0);
    node.classList.remove("is-dragging");
    for (const zone of boardEl.querySelectorAll(".is-over")) zone.classList.remove("is-over");
  });
  return node;
}

function overdue(task) {
  if (!task.due_date || task.status === "done") return false;
  const due = parseDate(task.due_date);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return due < today;
}

function cardAfterPointer(list, y) {
  const cards = [...list.querySelectorAll(".task-card:not(.is-dragging)")];
  return cards.find((card) => {
    const box = card.getBoundingClientRect();
    return y < box.top + box.height / 2;
  });
}

function wireDropZone(list) {
  list.addEventListener("dragover", (event) => {
    if (!dragId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    list.classList.add("is-over");
  });
  list.addEventListener("dragleave", (event) => {
    if (!list.contains(event.relatedTarget)) list.classList.remove("is-over");
  });
  list.addEventListener("drop", (event) => {
    event.preventDefault();
    list.classList.remove("is-over");
    const id = dragId || event.dataTransfer.getData("text/plain");
    if (!id) return;
    const before = cardAfterPointer(list, event.clientY);
    moveTask(id, list.dataset.status, before?.dataset.id || null);
  });
}

// ---------------------------------------------------------------------------
// Details panel
// ---------------------------------------------------------------------------

function armHover(id) {
  if (pinned && panelTaskId && panelTaskId !== id) return;
  window.clearTimeout(closeTimer);
  window.clearTimeout(hoverTimer);
  hoverTimer = window.setTimeout(() => openPanel(id), pinned ? 0 : 160);
}

function armClose() {
  window.clearTimeout(hoverTimer);
  if (pinned) return;
  closeTimer = window.setTimeout(() => closePanel(), 400);
}

function closePanel() {
  window.clearTimeout(hoverTimer);
  window.clearTimeout(closeTimer);
  panel.classList.add("hidden");
  panelTaskId = null;
  calField = null;
  pinned = false;
  for (const card of boardEl?.querySelectorAll(".task-card.is-open") || []) card.classList.remove("is-open");
}

function openPanel(id) {
  const task = byId(id);
  if (!task) return;
  window.clearTimeout(closeTimer);
  const same = panelTaskId === id && !panel.classList.contains("hidden");
  panelTaskId = id;
  for (const card of boardEl.querySelectorAll(".task-card")) {
    card.classList.toggle("is-open", card.dataset.id === id);
  }
  if (!same) buildPanel(task);
  const wasHidden = panel.classList.contains("hidden");
  panel.classList.remove("hidden");
  if (wasHidden) popIn(panel);
  placePanel();
}

function placePanel() {
  if (panel.classList.contains("hidden") || !panelTaskId) return;
  const card = boardEl.querySelector(`.task-card[data-id="${CSS.escape(panelTaskId)}"]`);
  if (!card) return;
  const rect = card.getBoundingClientRect();
  const width = Math.min(320, window.innerWidth - 16);
  const gap = 8;
  panel.style.width = `${width}px`;
  let left = rect.left;
  if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
  panel.style.left = `${Math.max(8, left)}px`;
  const height = panel.offsetHeight;
  let top = rect.bottom + gap;
  if (top + height > window.innerHeight - 8) top = rect.top - height - gap;
  panel.style.top = `${Math.max(8, top)}px`;
}

function buildPanel(task) {
  const keepCal = calField;
  panel.replaceChildren();
  calField = null;
  panel.dataset.id = task.id;

  const ticket = el("p", "task-ticket", task.ticket || "");

  const title = el("input", "task-panel-title");
  title.type = "text";
  title.maxLength = 200;
  title.value = task.title;
  title.setAttribute("aria-label", t("tasks.title"));
  title.addEventListener("input", () => {
    const value = title.value.trim();
    if (value) scheduleSave(task.id, { title: value });
  });

  const dates = el("div", "task-panel-dates");
  dates.append(dateButton(task, "start_date"), dateButton(task, "due_date"));

  const calendar = el("div", "task-cal-wrap hidden");
  calendar.dataset.cal = "1";

  const descLabel = el("label", "task-panel-field");
  descLabel.append(el("span", "board-card-label", t("tasks.description")));
  const desc = el("textarea", "task-panel-desc");
  desc.rows = 4;
  desc.maxLength = 4000;
  desc.value = task.description || "";
  desc.addEventListener("input", () => scheduleSave(task.id, { description: desc.value }));
  descLabel.appendChild(desc);

  const projectField = projectSelect(task);

  const labelsLabel = el("div", "task-panel-field");
  labelsLabel.append(el("span", "board-card-label", t("tasks.labels")), renderLabels(task));

  const addLabel = el("form", "task-label-add");
  const name = el("input", "task-label-name");
  name.type = "text";
  name.maxLength = 32;
  name.placeholder = t("tasks.addLabel");
  name.setAttribute("aria-label", t("tasks.addLabel"));
  const colors = el("div", "task-label-colors");
  let picked = "teal";
  for (const color of COLORS) {
    const dot = el("button", `task-color task-label-${color}${color === picked ? " is-picked" : ""}`);
    dot.type = "button";
    dot.dataset.color = color;
    dot.setAttribute("aria-label", color);
    dot.addEventListener("click", () => {
      picked = color;
      for (const other of colors.children) other.classList.toggle("is-picked", other.dataset.color === color);
    });
    colors.appendChild(dot);
  }
  addLabel.append(name, colors);
  addLabel.addEventListener("submit", (event) => {
    event.preventDefault();
    const labelName = name.value.trim();
    if (!labelName) return;
    const labels = [...(task.labels || [])];
    if (labels.some((label) => label.name.toLowerCase() === labelName.toLowerCase())) {
      name.value = "";
      return;
    }
    if (labels.length >= 12) return;
    labels.push({ name: labelName, color: picked });
    name.value = "";
    saveNow(task.id, { labels });
  });
  labelsLabel.appendChild(addLabel);

  const remove = el("button", "btn btn-danger btn-sm task-panel-delete", t("tasks.delete"));
  remove.type = "button";
  remove.addEventListener("click", () => deleteTask(task.id));

  panel.append(ticket, title, dates, calendar, descLabel, projectField, labelsLabel, remove);
  if (keepCal) toggleCalendar(byId(task.id) || task, keepCal);
}

function projectSelect(task) {
  const field = el("label", "task-panel-field");
  field.appendChild(el("span", "board-card-label", t("tasks.project")));
  const select = el("select", "task-project-select");
  select.setAttribute("aria-label", t("tasks.project"));
  const none = el("option", "", t("tasks.noProject"));
  none.value = "";
  select.appendChild(none);
  const projects = listProjects();
  const known = new Set(projects.map((project) => project.id));
  if (task.project_id && !known.has(task.project_id)) {
    const stale = el("option", "", task.project_name || task.project_id);
    stale.value = task.project_id;
    select.appendChild(stale);
  }
  for (const project of projects) {
    const option = el("option", "", project.name);
    option.value = project.id;
    select.appendChild(option);
  }
  select.value = task.project_id || "";
  select.addEventListener("change", () => {
    const project = listProjects().find((item) => item.id === select.value);
    saveNow(task.id, { project_id: select.value || null, project_name: project ? project.name : null });
  });
  field.appendChild(select);
  return field;
}

function dateButton(task, field) {
  const which = field === "start_date" ? "start" : "due";
  const button = el("button", "task-date-btn");
  button.type = "button";
  button.dataset.field = field;
  const value = task[field];
  button.textContent = value ? `${t(`tasks.${which}`)} · ${formatDate(value)}` : `${t(`tasks.${which}`)} · ${t("tasks.noDate")}`;
  button.addEventListener("click", () => toggleCalendar(task, field));
  return button;
}

function renderLabels(task) {
  const row = el("div", "task-panel-labels");
  for (const label of task.labels || []) {
    const chip = el("button", `task-label task-label-${label.color}`, label.name);
    chip.type = "button";
    chip.title = t("tasks.delete");
    chip.addEventListener("click", () => {
      const labels = (task.labels || []).filter((item) => item.name !== label.name);
      saveNow(task.id, { labels });
    });
    row.appendChild(chip);
  }
  return row;
}

function toggleCalendar(task, field) {
  const wrap = panel.querySelector(".task-cal-wrap");
  if (calField === field) {
    calField = null;
    wrap.classList.add("hidden");
    placePanel();
    return;
  }
  calField = field;
  const selected = parseDate(task[field]) || new Date();
  calMonth = new Date(selected.getFullYear(), selected.getMonth(), 1);
  wrap.classList.remove("hidden");
  drawCalendar(task, wrap);
  placePanel();
}

function drawCalendar(task, wrap) {
  wrap.replaceChildren();
  const selected = task[calField];
  const today = isoDate(new Date());
  const head = el("div", "task-cal-head");
  const prev = el("button", "task-cal-nav", "‹");
  prev.type = "button";
  prev.addEventListener("click", () => {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1);
    drawCalendar(byId(task.id), wrap);
  });
  const next = el("button", "task-cal-nav", "›");
  next.type = "button";
  next.addEventListener("click", () => {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1);
    drawCalendar(byId(task.id), wrap);
  });
  const caption = new Intl.DateTimeFormat(getLanguage(), { month: "long", year: "numeric" }).format(calMonth);
  head.append(prev, el("span", "task-cal-caption", caption), next);

  const grid = el("div", "task-cal");
  const weekday = new Date(2024, 0, 1); // Monday
  for (let i = 0; i < 7; i += 1) {
    const name = new Intl.DateTimeFormat(getLanguage(), { weekday: "narrow" }).format(weekday);
    grid.appendChild(el("span", "task-cal-dow", name));
    weekday.setDate(weekday.getDate() + 1);
  }
  const first = new Date(calMonth.getFullYear(), calMonth.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 0).getDate();
  for (let i = 0; i < lead; i += 1) grid.appendChild(el("span", "task-cal-pad"));
  for (let day = 1; day <= days; day += 1) {
    const date = new Date(calMonth.getFullYear(), calMonth.getMonth(), day);
    const iso = isoDate(date);
    const button = el("button", "task-cal-day", String(day));
    button.type = "button";
    if (iso === selected) button.classList.add("is-selected");
    if (iso === today) button.classList.add("is-today");
    button.addEventListener("click", () => {
      saveNow(task.id, { [calField]: iso });
    });
    grid.appendChild(button);
  }

  const actions = el("div", "task-cal-actions");
  const clear = el("button", "task-cal-text", t("cal.clear"));
  clear.type = "button";
  clear.addEventListener("click", () => saveNow(task.id, { [calField]: null }));
  const jump = el("button", "task-cal-text", t("cal.today"));
  jump.type = "button";
  jump.addEventListener("click", () => saveNow(task.id, { [calField]: today }));
  actions.append(clear, jump);
  wrap.append(head, grid, actions);
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

function replaceTask(next) {
  const index = tasks.findIndex((task) => task.id === next.id);
  if (index >= 0) tasks[index] = next;
}

function scheduleSave(id, patch) {
  const task = byId(id);
  if (!task) return;
  if (patch.title != null) task.title = patch.title;
  if (patch.description != null) task.description = patch.description;
  pending.set(id, { ...(pending.get(id) || {}), ...patch });
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushSaves, 280);
  renderBoard();
  if (panelTaskId === id) {
    const title = panel.querySelector(".task-panel-title");
    if (title && document.activeElement !== title && patch.title != null) title.value = task.title;
  }
}

async function flushSaves() {
  const batch = [...pending.entries()];
  pending.clear();
  for (const [id, patch] of batch) {
    const clean = { ...patch };
    if ("title" in clean) clean.title = String(clean.title || "").trim();
    if (!clean.title) delete clean.title;
    if (!Object.keys(clean).length) continue;
    if (isGuest()) continue;
    try {
      const data = await api.patch(`/tasks/${encodeURIComponent(id)}`, clean);
      replaceTask(data.task);
    } catch (err) {
      showToast(err.message || t("tasks.saveFailed"), "error");
      await loadTasks();
      return;
    }
  }
}

async function saveNow(id, patch) {
  const task = byId(id);
  if (!task) return;
  Object.assign(task, patch);
  const merged = { ...(pending.get(id) || {}), ...patch };
  pending.delete(id);
  if (isGuest()) {
    refreshOpen(id);
    return;
  }
  try {
    const data = await api.patch(`/tasks/${encodeURIComponent(id)}`, merged);
    replaceTask(data.task);
    refreshOpen(id);
  } catch (err) {
    showToast(err.message || t("tasks.saveFailed"), "error");
    await loadTasks();
  }
}

function refreshOpen(id) {
  renderBoard();
  if (panelTaskId === id) buildPanel(byId(id));
  placePanel();
}

async function createTask(title, status) {
  if (isGuest()) {
    const task = {
      id: `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      ticket: nextTicket(),
      title,
      description: "",
      status,
      start_date: null,
      due_date: null,
      labels: [],
      project_id: null,
      project_name: null,
      order: nextOrder(status),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    tasks.push(task);
    if (isGuest()) guestTasks = tasks;
    renderBoard();
    return task;
  }
  try {
    const data = await api.post("/tasks", { title, status });
    tasks.push(data.task);
    renderBoard();
    return data.task;
  } catch (err) {
    showToast(err.message || t("tasks.saveFailed"), "error");
    return null;
  }
}

async function moveTask(id, status, beforeId, { toast = true } = {}) {
  const task = byId(id);
  if (!task || !STATUSES.includes(status)) return;
  const moved = task.status !== status;
  const column = tasks
    .filter((item) => item.status === status && item.id !== id)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  const at = beforeId ? column.findIndex((item) => item.id === beforeId) : -1;
  column.splice(at < 0 ? column.length : at, 0, task);
  task.status = status;
  column.forEach((item, index) => (item.order = index));
  renderBoard();
  if (moved && toast) showToast(t("tasks.moved", { name: task.title, column: t(`tasks.col.${status}`) }), "success");
  if (isGuest()) return;
  try {
    const data = await api.patch(`/tasks/${encodeURIComponent(id)}`, { status, before_id: beforeId });
    replaceTask(data.task);
  } catch (err) {
    showToast(err.message || t("tasks.saveFailed"), "error");
    await loadTasks();
  }
}

let confirmOverlay = null;

function askDelete(task) {
  if (confirmOverlay) return Promise.resolve(false);
  return new Promise((resolve) => {
    const overlay = el("div", "task-confirm-overlay");
    const modal = el("div", "task-confirm");
    modal.setAttribute("role", "alertdialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "taskConfirmTitle");
    modal.setAttribute("aria-describedby", "taskConfirmBody");
    const title = el("h2", "task-confirm-title", t("tasks.delete"));
    title.id = "taskConfirmTitle";
    const body = el("p", "task-confirm-body", t("tasks.deleteConfirm", { name: task.title }));
    body.id = "taskConfirmBody";
    const actions = el("div", "task-confirm-actions");
    const cancel = el("button", "btn btn-ghost", t("tasks.cancel"));
    const ok = el("button", "btn btn-danger", t("tasks.delete"));
    cancel.type = "button";
    ok.type = "button";
    actions.append(cancel, ok);
    modal.append(title, body, actions);
    overlay.appendChild(modal);

    const finish = (yes) => {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      document.body.classList.remove("doc-report-open");
      confirmOverlay = null;
      resolve(yes);
    };
    const onKey = (event) => {
      if (event.key === "Escape") finish(false);
    };
    cancel.addEventListener("click", () => finish(false));
    ok.addEventListener("click", () => finish(true));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(false);
    });
    document.addEventListener("keydown", onKey);
    confirmOverlay = overlay;
    document.body.classList.add("doc-report-open");
    document.body.appendChild(overlay);
    cancel.focus();
  });
}

async function deleteTask(id) {
  const task = byId(id);
  if (!task) return "missing";
  if (!(await askDelete(task))) return "cancelled";
  tasks = tasks.filter((item) => item.id !== id);
  if (isGuest() && guestTasks) guestTasks = tasks;
  closePanel();
  renderBoard();
  if (isGuest()) return "deleted";
  try {
    await api.del(`/tasks/${encodeURIComponent(id)}`);
    return "deleted";
  } catch (err) {
    showToast(err.message || t("tasks.saveFailed"), "error");
    await loadTasks();
    return "failed";
  }
}

/** Compact board for the chat router. Does not include descriptions. */
export async function taskBoardSnapshot() {
  try {
    await loadTasks();
  } catch {
    return [];
  }
  return tasks.map((task) => ({
    ticket: task.ticket,
    title: task.title,
    status: task.status,
    project_name: task.project_name,
    due_date: task.due_date,
  }));
}

async function loadTasks() {
  if (isGuest()) {
    if (!guestTasks) guestTasks = seedGuest();
    tasks = guestTasks;
    renderBoard();
    return;
  }
  guestTasks = null;
  await ensureProjectsLoaded();
  const data = await api.get("/tasks");
  tasks = data.tasks || [];
  renderBoard();
}

// ---------------------------------------------------------------------------
// Page toggle
// ---------------------------------------------------------------------------

function applyHeader(mode) {
  const tasksMode = mode === "tasks";
  document.getElementById("boardEyebrow").dataset.i18n = tasksMode ? "tasks.eyebrow" : "projects.eyebrow";
  document.getElementById("boardTitle").dataset.i18n = tasksMode ? "tasks.title" : "projects.title";
  document.getElementById("boardSub").dataset.i18n = tasksMode ? "tasks.sub" : "projects.sub";
  applyI18n(document.querySelector(".board-page-header"));
  for (const button of switchEl.querySelectorAll("[data-board]")) {
    const on = button.dataset.board === mode;
    button.classList.toggle("active", on);
    button.setAttribute("aria-selected", String(on));
  }
}

async function setMode(mode, { remember = true } = {}) {
  if (remember) rememberMode(mode);
  const tasksMode = mode === "tasks";
  projectsPane.classList.toggle("hidden", tasksMode);
  tasksPane.classList.toggle("hidden", !tasksMode);
  applyHeader(mode);
  closePanel();
  if (tasksMode) {
    try {
      await loadTasks();
    } catch (err) {
      if (err?.status !== 401) showToast(err.message || t("tasks.loadFailed"), "error");
    }
    return;
  }
  await activateProjects();
}

function norm(value) {
  return String(value || "").trim().toLowerCase();
}

function matchTasks(action) {
  if (action.ticket) return tasks.filter((task) => norm(task.ticket) === norm(action.ticket));
  const query = norm(action.title);
  if (!query) return [];
  const exact = tasks.filter((task) => norm(task.title) === query);
  if (exact.length) return exact;
  return tasks.filter((task) => norm(task.title).includes(query));
}

function resolveProject(name) {
  if (!name) return null;
  const projects = listProjects();
  const exact = projects.find((project) => norm(project.name) === norm(name));
  if (exact) return exact;
  const hits = projects.filter((project) => norm(project.name).includes(norm(name)));
  return hits.length === 1 ? hits[0] : null;
}

function isoToday(offset = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return isoDate(date);
}

function filterListed(action) {
  let rows = [...tasks];
  if (action.overdue) {
    const today = isoToday();
    rows = rows.filter((task) => task.due_date && task.due_date < today && task.status !== "done");
  } else if (action.due_within_days) {
    const today = isoToday();
    const until = isoToday(action.due_within_days);
    rows = rows.filter((task) => task.due_date && task.due_date >= today && task.due_date <= until && task.status !== "done");
  }
  if (action.status) rows = rows.filter((task) => task.status === action.status);
  if (action.project_name) rows = rows.filter((task) => norm(task.project_name) === norm(action.project_name));
  if (action.query) {
    const query = norm(action.query);
    rows = rows.filter((task) =>
      [task.title, task.ticket, task.description, task.project_name].some((part) => norm(part).includes(query)),
    );
  }
  return rows.sort((a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || (a.order || 0) - (b.order || 0));
}

function targetQuery(action) {
  return action.ticket || action.title || action.query || "";
}

function projectSkipped(action) {
  if (!action) return false;
  if (action.project_ambiguous && !action.project_name) return true;
  return Boolean(action.project_name) && !resolveProject(action.project_name);
}

/** Remember Tasks as the board to show, then the caller opens the Projects view. */
export function showTasksBoard() {
  rememberMode("tasks");
}

/**
 * Apply one chat action to the board. Guest tasks stay in memory; a signed-in
 * user goes through /tasks. Delete asks with the blur dialog first.
 * Returns { kind, task, tasks, query, matches, projectSkipped, message }.
 */
export async function applyTaskAction(action) {
  try {
    await flushSaves();
    await loadTasks();
  } catch (err) {
    return { kind: "failed", message: err.message || "" };
  }
  if (!action || action.action === "list") {
    const listed = action || {};
    if (listed.project_unresolved) return { kind: "need-project", tasks: [], filtered: true, projectSkipped: false };
    const filtered = Boolean(
      listed.query || listed.status || listed.project_name || listed.overdue || listed.due_within_days,
    );
    return { kind: "list", tasks: filterListed(listed), filtered, projectSkipped: projectSkipped(listed) };
  }

  const query = targetQuery(action);
  if (action.action !== "save" && !action.ticket && !action.title) return { kind: "need-target" };
  if (action.action === "save" && !action.ticket && !action.title) return { kind: "need-title" };

  const matches = matchTasks(action);
  if (action.action === "save" && !action.ticket && matches.length === 0) {
    const status = STATUSES.includes(action.status) ? action.status : "todo";
    const created = await createTask(action.title, status);
    if (!created) return { kind: "failed", message: "" };
    const patched = await patchTaskFromAction(created.id, action, { status: false, title: false });
    return { kind: "created", task: patched || created, projectSkipped: projectSkipped(action) };
  }
  if (matches.length === 0) return { kind: "nomatch", query };
  if (matches.length > 1) {
    return {
      kind: "ambiguous",
      query,
      matches: matches.map((task) => ({ ticket: task.ticket, title: task.title })),
    };
  }

  const task = matches[0];
  if (action.action === "drop") {
    const outcome = await deleteTask(task.id);
    if (outcome === "cancelled") return { kind: "cancelled", task };
    if (outcome !== "deleted") return { kind: "failed", message: "" };
    return { kind: "deleted", task };
  }
  if (action.action === "done") {
    await moveTask(task.id, "done", null, { toast: false });
    return { kind: "done", task: byId(task.id) || task };
  }

  const patched = await patchTaskFromAction(task.id, action, { status: true, title: Boolean(action.ticket && action.title) });
  return {
    kind: "updated",
    task: patched || byId(task.id) || task,
    projectSkipped: projectSkipped(action),
  };
}

async function patchTaskFromAction(id, action, { status, title }) {
  const task = byId(id);
  if (!task) return null;
  if (status && action.status && action.status !== task.status && STATUSES.includes(action.status)) {
    await moveTask(id, action.status, null, { toast: false });
  }
  const patch = {};
  if (title && action.title && action.title !== task.title) patch.title = action.title;
  if (action.description) patch.description = action.description;
  if (action.due_date) patch.due_date = action.due_date;
  if (action.start_date) patch.start_date = action.start_date;
  if (action.project_name) {
    const project = resolveProject(action.project_name);
    if (project) {
      patch.project_id = project.id;
      patch.project_name = project.name;
    }
  }
  if (!Object.keys(patch).length) return byId(id);
  await saveNow(id, patch);
  return byId(id);
}

export function initTasks() {
  switchEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-board]");
    if (!button || button.dataset.board === (tasksPane.classList.contains("hidden") ? "projects" : "tasks")) return;
    setMode(button.dataset.board);
  });
  panel.addEventListener("pointerenter", () => window.clearTimeout(closeTimer));
  panel.addEventListener("pointerleave", armClose);
  panel.addEventListener("pointerdown", () => {
    pinned = true;
  });
  document.addEventListener("keydown", (event) => {
    if (confirmOverlay) return;
    if (event.key === "Escape" && !panel.classList.contains("hidden")) closePanel();
  });
  document.addEventListener("pointerdown", (event) => {
    if (confirmOverlay) return;
    if (panel.classList.contains("hidden")) return;
    if (event.target.closest(".task-panel, .task-card")) return;
    closePanel();
  });
  window.addEventListener("resize", placePanel);
  window.addEventListener("scroll", placePanel, true);
  onSettingsChange(() => {
    if (!tasksPane.classList.contains("hidden") && loaded) {
      renderBoard();
      if (panelTaskId) buildPanel(byId(panelTaskId));
    }
  });
}

export async function activateWorkBoard() {
  loaded = true;
  await setMode(savedMode(), { remember: false });
}
