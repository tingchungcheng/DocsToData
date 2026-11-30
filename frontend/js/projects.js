// Projects board: a drag-and-drop board that follows each project from its
// request form to sign-off.
//
//   Project request (requirements) → Software review 1 (UI design)
//   → Software review 3 (test cases) → Sign off
//
// A card is one project. Its documents are found by name: uploads are named
// `YYYY-MM-DD_Type_Subject-vN` (backend/naming.py), so every PDF whose subject
// matches the card's subject belongs to it. A card shows the documents of its
// own stage and every stage before it, e.g. an SR1 card shows the request
// form and the SR1 document.
//
// Cards are created three ways: automatically for every project that has a
// request / SR / sign-off PDF, by the #plan tool (which also writes the
// summary and next steps), and they move forward on their own when a PDF for
// a later stage is uploaded. Dragging a card, or "Move to" on an open card,
// moves it by hand. A signed-in board is saved under data/projects on this
// computer. A guest board stays in this browser.

import { api } from "./api.js";
import { isSignedIn } from "./auth.js";
import { PROJECT_STAGES, parseDocName } from "./commands.js";
import { getGuestData, isGuest } from "./guest.js";
import { t } from "./i18n.js";
import { collapseOut, expandIn, staggerIn } from "./motion.js";
import { currentProvider, onProviderChange } from "./state.js";
import { showToast } from "./toast.js";

const STORE_KEY = "d2d.projects.v1";

const boardEl = document.getElementById("projectsBoard");
const countEl = document.getElementById("projectsCount");
const emptyEl = document.getElementById("projectsEmpty");

let state = { cards: [], dismissed: [] };
let documents = [];
let loaded = false;
let serverReady = false;
let loadPromise = null;
let saveTimer = 0;
let openCardId = null;
// The card opened by the last click, so render() can animate its body in.
let justOpenedId = null;
let toggling = false;
let dragId = null;
let askAboutDocs = null;

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

function readLocal() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORE_KEY) || "null");
    if (parsed && Array.isArray(parsed.cards)) return { cards: parsed.cards, dismissed: parsed.dismissed || [] };
  } catch {
    // A broken local copy is ignored; the server copy is the one that counts.
  }
  return { cards: [], dismissed: [] };
}

function writeLocal() {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    // Private windows can refuse storage; the guest board still works until reload.
  }
}

function save() {
  if (isGuest() || !isSignedIn()) {
    if (isGuest()) writeLocal();
    return;
  }
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushSave, 250);
}

async function flushSave() {
  window.clearTimeout(saveTimer);
  saveTimer = 0;
  if (isGuest() || !isSignedIn()) return;
  try {
    await api.post("/projects", { cards: state.cards, dismissed: state.dismissed });
  } catch {
    // The board stays on screen. The next edit tries again.
  }
}

/** Load the signed-in board once. Guests keep the copy in this browser. */
export function ensureProjectsLoaded() {
  if (isGuest() || !isSignedIn()) {
    if (!state.cards.length) state = readLocal();
    return Promise.resolve();
  }
  if (serverReady) return Promise.resolve();
  if (!loadPromise) loadPromise = pullProjects();
  return loadPromise;
}

async function pullProjects() {
  try {
    let data = await api.get("/projects");
    const migrated = window.localStorage.getItem("d2d.projects.migrated") === "1";
    if ((!data.cards || !data.cards.length) && !migrated) {
      const local = readLocal();
      if (local.cards.length) data = await api.post("/projects", local);
      window.localStorage.setItem("d2d.projects.migrated", "1");
    }
    state = { cards: data.cards || [], dismissed: data.dismissed || [] };
    serverReady = true;
  } catch (err) {
    loadPromise = null;
    if (err?.status === 401) return;
    throw err;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushSave();
});

const keyOf = (subject) => String(subject || "").toLowerCase();
const stageIndex = (stage) => PROJECT_STAGES.indexOf(stage);
const prettySubject = (subject) => String(subject || "").replace(/[-_]+/g, " ").trim();

/** Projects currently on the board, for the task panel's project picker. */
export function listProjects() {
  return [...state.cards]
    .map((card) => ({ id: card.id, name: card.name || prettySubject(card.subject) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function newId() {
  return `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function cardBySubject(subject) {
  return state.cards.find((c) => c.subject === keyOf(subject)) || null;
}

function nextOrder(stage) {
  const orders = state.cards.filter((c) => c.stage === stage).map((c) => c.order || 0);
  return orders.length ? Math.max(...orders) + 1 : 0;
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

function docInfo(name) {
  return { name, ...parseDocName(name) };
}

/** Documents of a card, oldest stage first: its stage and every one before it. */
function docsFor(card) {
  const limit = stageIndex(card.stage);
  const linked = new Set(card.docs || []);
  return documents
    .map(docInfo)
    .filter((d) => {
      if (linked.has(d.name)) return true;
      if (keyOf(d.subject) !== card.subject) return false;
      const idx = stageIndex(d.type);
      return idx < 0 || idx <= limit;
    })
    .sort((a, b) => {
      const sa = stageIndex(a.type) < 0 ? 99 : stageIndex(a.type);
      const sb = stageIndex(b.type) < 0 ? 99 : stageIndex(b.type);
      return sa - sb || String(a.date).localeCompare(String(b.date));
    });
}

/** Create cards for projects that have stage PDFs, and move cards on when a later-stage PDF arrives. */
function syncFromDocuments() {
  const byProject = new Map();
  for (const name of documents) {
    const d = docInfo(name);
    if (stageIndex(d.type) < 0 || !d.subject) continue;
    const key = keyOf(d.subject);
    if (!byProject.has(key)) byProject.set(key, { subject: d.subject, docs: [] });
    byProject.get(key).docs.push(d);
  }

  let changed = false;
  for (const [key, project] of byProject) {
    const furthest = project.docs.reduce((best, d) => Math.max(best, stageIndex(d.type)), 0);
    let card = cardBySubject(key);
    if (!card) {
      if (state.dismissed.includes(key)) continue;
      card = {
        id: newId(),
        subject: key,
        name: prettySubject(project.subject),
        stage: PROJECT_STAGES[furthest],
        order: nextOrder(PROJECT_STAGES[furthest]),
        summary: "",
        nextSteps: [],
        docs: [],
        seen: project.docs.map((d) => d.name),
        updatedAt: Date.now(),
      };
      state.cards.push(card);
      changed = true;
      continue;
    }
    // Only a PDF the card hasn't seen yet moves it, so a card dragged back
    // by hand stays where it was put.
    const seen = new Set(card.seen || []);
    const fresh = project.docs.filter((d) => !seen.has(d.name));
    if (!fresh.length) continue;
    const freshFurthest = fresh.reduce((best, d) => Math.max(best, stageIndex(d.type)), -1);
    if (freshFurthest > stageIndex(card.stage)) {
      card.stage = PROJECT_STAGES[freshFurthest];
      card.order = nextOrder(card.stage);
    }
    card.seen = [...seen, ...fresh.map((d) => d.name)];
    card.updatedAt = Date.now();
    changed = true;
  }
  if (changed) save();
}

async function loadDocuments() {
  if (isGuest()) {
    documents = (getGuestData()?.documents || []).map((d) => d.source);
    return;
  }
  const data = await api.get(`/documents/details?provider=${encodeURIComponent(currentProvider())}`);
  documents = (data.documents || []).map((d) => d.source);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function typeBadge(type) {
  return el("span", `doc-badge doc-badge-${type}`, t(`doc.${type}`));
}

function render() {
  boardEl.replaceChildren();
  const total = state.cards.length;
  countEl.textContent = t(total === 1 ? "projects.countOne" : "projects.count", { count: total });
  emptyEl.classList.toggle("hidden", total > 0);

  for (const stage of PROJECT_STAGES) {
    const cards = state.cards
      .filter((c) => c.stage === stage)
      .sort((a, b) => (a.order || 0) - (b.order || 0));

    const col = el("section", `board-col board-col-${stage}`);
    col.dataset.stage = stage;
    col.setAttribute("aria-label", t(`stage.${stage}`));

    const head = el("header", "board-col-head");
    const titles = el("div", "board-col-titles");
    titles.append(el("h2", "board-col-title", t(`stage.${stage}`)), el("p", "board-col-sub", t(`stage.${stage}.sub`)));
    head.append(titles, el("span", "board-col-count", String(cards.length)));

    const list = el("div", "board-col-list");
    list.dataset.stage = stage;
    for (const card of cards) list.appendChild(renderCard(card));
    if (!cards.length) list.appendChild(el("p", "board-col-empty", t("projects.dropHere")));

    wireDropZone(list);
    col.append(head, list);
    boardEl.appendChild(col);
  }
}

function renderCard(card) {
  const docs = docsFor(card);
  const open = card.id === openCardId;
  const node = el("article", `board-card${open ? " is-open" : ""}`);
  node.dataset.id = card.id;
  node.draggable = true;

  const toggle = el("button", "board-card-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(open));
  toggle.append(el("span", "board-card-name", card.name || prettySubject(card.subject)));
  const meta = el("span", "board-card-meta");
  const types = [...new Set(docs.map((d) => d.type).filter((ty) => stageIndex(ty) >= 0))];
  meta.textContent = t(docs.length === 1 ? "projects.docsOne" : "projects.docs", { count: docs.length });
  toggle.appendChild(meta);
  if (types.length) {
    const dots = el("span", "board-card-dots");
    for (const ty of types) {
      const dot = el("span", `board-dot board-dot-${ty}`);
      dot.title = t(`doc.${ty}`);
      dots.appendChild(dot);
    }
    toggle.appendChild(dots);
  }
  toggle.addEventListener("click", () => toggleCard(card.id, open));
  node.appendChild(toggle);

  if (open) {
    const body = renderCardBody(card, docs);
    node.appendChild(body);
    if (justOpenedId === card.id) {
      justOpenedId = null;
      // Wait for the card to be in the DOM so the body has a height to grow to.
      requestAnimationFrame(() => expandIn(body));
    }
  }

  node.addEventListener("dragstart", (e) => {
    dragId = card.id;
    node.classList.add("is-dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", card.id);
  });
  node.addEventListener("dragend", () => {
    dragId = null;
    node.classList.remove("is-dragging");
    for (const zone of boardEl.querySelectorAll(".is-over")) zone.classList.remove("is-over");
  });
  return node;
}

/** Open or close a card, animating the body; only one card is open at a time. */
async function toggleCard(id, isOpen) {
  if (toggling) return;
  toggling = true;
  try {
    const openBody = openCardId && boardEl.querySelector(`.board-card[data-id="${CSS.escape(openCardId)}"] .board-card-body`);
    if (openBody) await collapseOut(openBody);
    openCardId = isOpen ? null : id;
    justOpenedId = openCardId;
    render();
  } finally {
    toggling = false;
  }
}

function renderCardBody(card, docs) {
  const body = el("div", "board-card-body");

  if (card.summary) body.appendChild(el("p", "board-card-summary", card.summary));
  if (card.nextSteps?.length) {
    body.appendChild(el("p", "board-card-label", t("projects.nextSteps")));
    const ol = el("ol", "board-card-steps");
    for (const step of card.nextSteps) ol.appendChild(el("li", "", step));
    body.appendChild(ol);
  }

  body.appendChild(el("p", "board-card-label", t("projects.linkedDocs")));
  if (!docs.length) {
    body.appendChild(el("p", "board-card-note", t("projects.noDocs")));
  } else {
    const ul = el("ul", "board-card-docs");
    for (const d of docs) {
      const li = el("li", "board-card-doc");
      li.title = d.name;
      li.append(typeBadge(d.type), el("span", "board-card-doc-name", d.name));
      ul.appendChild(li);
    }
    body.appendChild(ul);
  }

  const actions = el("div", "board-card-actions");
  const moveLabel = el("label", "board-card-move");
  moveLabel.appendChild(el("span", "", t("projects.moveTo")));
  const select = el("select", "board-card-select");
  for (const stage of PROJECT_STAGES) {
    const opt = el("option", "", t(`stage.${stage}`));
    opt.value = stage;
    select.appendChild(opt);
  }
  select.value = card.stage;
  select.addEventListener("change", () => moveCard(card.id, select.value));
  moveLabel.appendChild(select);

  const ask = el("button", "btn btn-ghost btn-sm", t("projects.askInChat"));
  ask.type = "button";
  ask.disabled = !docs.length;
  ask.addEventListener("click", () => askAboutDocs?.(docs.map((d) => d.name)));

  const remove = el("button", "btn btn-danger btn-sm", t("projects.remove"));
  remove.type = "button";
  remove.addEventListener("click", () => removeCard(card.id));

  actions.append(moveLabel, ask, remove);
  body.appendChild(actions);
  return body;
}

// ---------------------------------------------------------------------------
// Drag and drop
// ---------------------------------------------------------------------------

/** The card the dragged one should go before, from the pointer's height. */
function cardAfterPointer(list, y) {
  const cards = [...list.querySelectorAll(".board-card:not(.is-dragging)")];
  return cards.find((c) => {
    const box = c.getBoundingClientRect();
    return y < box.top + box.height / 2;
  });
}

function wireDropZone(list) {
  list.addEventListener("dragover", (e) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    list.classList.add("is-over");
  });
  list.addEventListener("dragleave", (e) => {
    if (!list.contains(e.relatedTarget)) list.classList.remove("is-over");
  });
  list.addEventListener("drop", (e) => {
    e.preventDefault();
    list.classList.remove("is-over");
    const id = dragId || e.dataTransfer.getData("text/plain");
    if (!id) return;
    const before = cardAfterPointer(list, e.clientY);
    moveCard(id, list.dataset.stage, before?.dataset.id || null);
  });
}

function moveCard(id, stage, beforeId = null) {
  const card = state.cards.find((c) => c.id === id);
  if (!card || !PROJECT_STAGES.includes(stage)) return;
  const column = state.cards
    .filter((c) => c.stage === stage && c.id !== id)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  const at = beforeId ? column.findIndex((c) => c.id === beforeId) : -1;
  column.splice(at < 0 ? column.length : at, 0, card);
  const moved = card.stage !== stage;
  card.stage = stage;
  column.forEach((c, i) => (c.order = i));
  card.updatedAt = Date.now();
  save();
  render();
  if (moved) showToast(t("projects.moved", { name: card.name, stage: t(`stage.${stage}`) }), "success");
}

function removeCard(id) {
  const card = state.cards.find((c) => c.id === id);
  if (!card) return;
  if (!window.confirm(t("projects.removeConfirm", { name: card.name }))) return;
  state.cards = state.cards.filter((c) => c.id !== id);
  // Don't bring it back on the next sync; #plan on its request form will.
  if (!state.dismissed.includes(card.subject)) state.dismissed.push(card.subject);
  if (openCardId === id) openCardId = null;
  save();
  render();
}

// ---------------------------------------------------------------------------
// #plan
// ---------------------------------------------------------------------------

const words = (value) => new Set(String(value || "").toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]/g) || []);

/**
 * The request form a #plan answer is about. The answer can cite several
 * PDFs, so pick the one whose name shares the most words with the project
 * name the model returned and what the user typed.
 */
function pickRequestDoc(info, about) {
  const requests = info.filter((d) => d.type === "request");
  const pool = requests.length ? requests : info;
  if (pool.length < 2) return pool[0] || null;
  const target = words(about);
  const score = (d) => [...words(d.subject || d.name)].filter((w) => target.has(w)).length;
  return pool.reduce((best, d) => (score(d) > score(best) ? d : best), pool[0]);
}

/**
 * Create or update the card for the project a request form belongs to.
 * Returns `{ card, created }`.
 */
export function upsertProjectFromPlan({ docs = [], plan = null, text = "" }) {
  const info = docs.map(docInfo);
  const source = pickRequestDoc(info, `${plan?.project_name || ""} ${plan?.client || ""} ${text}`);
  const subject = source?.subject || plan?.project_name || "Project";
  const key = keyOf(subject.replace(/\s+/g, "-"));
  let card = cardBySubject(key);
  const created = !card;
  if (!card) {
    card = {
      id: newId(),
      subject: key,
      name: prettySubject(subject),
      stage: "request",
      order: nextOrder("request"),
      summary: "",
      nextSteps: [],
      docs: [],
      seen: [],
      updatedAt: Date.now(),
    };
    state.cards.push(card);
  }
  if (plan?.project_name) card.name = String(plan.project_name).slice(0, 80);
  if (plan?.summary) card.summary = String(plan.summary);
  if (Array.isArray(plan?.next_steps)) card.nextSteps = plan.next_steps.map(String).filter(Boolean).slice(0, 8);
  // A request form whose name doesn't follow the pattern is linked by hand.
  if (source && keyOf(source.subject) !== key && !card.docs.includes(source.name)) card.docs.push(source.name);
  if (source) card.seen = [...new Set([...(card.seen || []), source.name])];
  card.updatedAt = Date.now();
  state.dismissed = state.dismissed.filter((s) => s !== key);
  openCardId = card.id;
  save();
  if (loaded) render();
  return { card, created };
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/** `onAsk(names)` opens the chat with these documents selected. */
export function initProjects({ onAsk } = {}) {
  askAboutDocs = onAsk || null;
  onProviderChange(() => {
    if (loaded) activateProjects();
  });
}

export async function activateProjects() {
  loaded = true;
  if (!isGuest()) {
    try {
      await ensureProjectsLoaded();
    } catch (err) {
      if (err?.status !== 401) showToast(err.message || t("projects.loadFailed"), "error");
    }
  } else if (!state.cards.length) {
    state = readLocal();
  }
  render();
  try {
    await loadDocuments();
    syncFromDocuments();
  } catch (err) {
    if (err?.status !== 401) showToast(err.message || t("projects.loadFailed"), "error");
  }
  render();
  staggerIn(boardEl.querySelectorAll(".board-card"), { y: 8, stagger: 0.03 });
}
