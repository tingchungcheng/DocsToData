// Chat view: one conversation over your PDFs, with "#" tools.
//
//   (no tool)   plain question
//   #summarize  build a downloadable summary report
//   #compare    compare 2+ documents: pros, cons, price, recommendation
//   #plan       summarize a project request form, recommend next steps and
//               add or update its card on the Projects board (projects.js)
//   #task       ask about the task board; the model may answer from the PDFs instead
//
// A signed-in message with no forced tool (#summarize, #compare, #plan, #bruh)
// goes to /route first. That call sees the filtered PDFs, then the model
// chooses a task action or a document answer. Guest #task stays in the
// browser. Results are saved through /workspace/save into a folder on this
// computer, never to the cloud. Chats are stored in this browser (see sessions.js).
//
// The module keeps the export names the rest of the app already uses
// (initUploadRag, activateUploadRag, clearUploadRag, refreshDocuments).

import { api, ApiError, notifyAuthRequired } from "./api.js";
import { getAccessToken } from "./auth.js";
import { DOC_TYPES, MENU_COMMANDS, findCommand, guessDocType, parseCommand, parseJsonAnswer, parseTaskAction, projectFromDocuments } from "./commands.js";
import { API_BASE_URL } from "./config.js";
import { blockIfGuest, getGuestData, isGuest } from "./guest.js";
import { getLanguage, readerText, t } from "./i18n.js";
import { renderMarkdown } from "./markdown.js";
import { goToView } from "./nav.js";
import { ensureProjectsLoaded, listProjects, upsertProjectFromPlan } from "./projects.js";
import { applyTaskAction, showTasksBoard, taskBoardSnapshot } from "./tasks.js";
import { countUp, heroIn, messageIn, pageSwap, popIn, staggerIn } from "./motion.js";
import {
  appendMessage,
  createSession,
  deleteSession,
  getSession,
  listSessions,
  onSessionsChange,
  setPersistEnabled,
} from "./sessions.js";
import { folderFor, formatMoney, getSettings, onSettingsChange } from "./settings.js";
import { currentProvider, onProviderChange } from "./state.js";
import { beginTeach, failTeach, isTeachOn, playTeach, replayTrace } from "./teach.js";
import { showToast } from "./toast.js";

const $ = (id) => document.getElementById(id);

const messagesEl = $("messages");
const chatScroll = $("chatScroll");
const chatEmpty = $("chatEmpty");
const heroTitle = $("heroTitle");
const chatTitle = $("chatTitle");
const chatMeta = $("chatMeta");
const composer = $("composer");
const questionInput = $("questionInput");
const sendBtn = $("sendBtn");
const uploadBtn = $("uploadBtn");
const hashBtn = $("hashBtn");
const fileInput = $("fileInput");
const commandMenu = $("commandMenu");
const commandPill = $("commandPill");
const contextRow = $("contextRow");
const documentsBtn = $("documentsBtn");
const documentsBtnLabel = $("documentsBtnLabel");
const documentsOverlay = $("documentsOverlay");
const documentsList = $("documentsList");
const documentsSearch = $("documentsSearch");
const documentsPager = $("documentsPager");
const documentsPageInfo = $("documentsPageInfo");
const documentsPrevBtn = $("documentsPrevBtn");
const documentsNextBtn = $("documentsNextBtn");
const recentList = $("recentList");
const reportOverlay = $("reportOverlay");
const reportContent = $("reportContent");
const exportFormatEl = $("exportFormat");

const DOC_TYPES_KEY = "d2d.docTypes.v1";
const ASSETS_BASE_URL = new URL("../assets/", import.meta.url);

const DOCS_PER_PAGE = 10;
// Search text and current page (1-based) of the Documents picker.
let docsQuery = "";
let docsPage = 1;

let session = createSession();
let activeCommand = null;
let menuIndex = 0;
let busy = false;
// Aborts the in-flight /query while a chat request runs; null when idle.
let inflight = null;

const SEND_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>';
const STOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3" /></svg>';

/** Swap the send arrow for a stop square while a request runs, and back. */
function setSendMode(running) {
  sendBtn.classList.toggle("is-stop", running);
  sendBtn.innerHTML = running ? STOP_ICON : SEND_ICON;
  const label = t(running ? "chat.stop" : "chat.send");
  sendBtn.setAttribute("aria-label", label);
  sendBtn.title = label;
}

function stopRequest() {
  inflight?.abort();
}
let latestReportText = "";
/** The latest thing #action / "Save to folder" would write. */
let lastResult = null;

const knownDocumentsByProvider = { openai: [], ollama: [] };
const selectedSourcesByProvider = { openai: new Set(), ollama: new Set() };
let docTypes = loadDocTypes();

// ---------------------------------------------------------------------------
// Document types + selection
// ---------------------------------------------------------------------------

function loadDocTypes() {
  try {
    return JSON.parse(window.localStorage.getItem(DOC_TYPES_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function saveDocTypes() {
  try {
    window.localStorage.setItem(DOC_TYPES_KEY, JSON.stringify(docTypes));
  } catch {
    // ignore
  }
}

function docTypeOf(name) {
  return docTypes[name] || guessDocType(name);
}

function allDocuments() {
  return knownDocumentsByProvider[currentProvider()] || [];
}

function selectedSet() {
  const p = currentProvider();
  if (!selectedSourcesByProvider[p]) selectedSourcesByProvider[p] = new Set();
  return selectedSourcesByProvider[p];
}

function selectedDocuments() {
  const sel = selectedSet();
  return allDocuments().filter((n) => sel.has(n));
}

function updateDocumentsBtnLabel() {
  const total = allDocuments().length;
  const selected = selectedDocuments().length;
  documentsBtnLabel.textContent =
    selected === total ? t("chat.docsBtn", { count: total }) : t("chat.docsBtnPartial", { selected, total });
  documentsBtn.classList.toggle("is-empty", total === 0);
}

/** Documents matching the picker's search box (all of them when it's empty). */
function filteredDocuments() {
  const q = docsQuery.trim().toLowerCase();
  const docs = allDocuments();
  return q ? docs.filter((n) => n.toLowerCase().includes(q)) : docs;
}

function renderDocumentsList() {
  documentsList.replaceChildren();
  const sel = selectedSet();
  const matches = filteredDocuments();
  const pages = Math.max(1, Math.ceil(matches.length / DOCS_PER_PAGE));
  docsPage = Math.min(Math.max(1, docsPage), pages);
  documentsPager.classList.toggle("hidden", pages <= 1);
  documentsPageInfo.textContent = t("docs.page", { page: docsPage, pages });
  documentsPrevBtn.disabled = docsPage <= 1;
  documentsNextBtn.disabled = docsPage >= pages;

  if (!matches.length && docsQuery.trim()) {
    const empty = document.createElement("li");
    empty.className = "documents-empty";
    empty.textContent = t("docs.noMatch");
    documentsList.appendChild(empty);
    return;
  }

  const start = (docsPage - 1) * DOCS_PER_PAGE;
  for (const name of matches.slice(start, start + DOCS_PER_PAGE)) {
    const item = document.createElement("li");
    item.className = "documents-item";

    const label = document.createElement("label");
    label.className = "documents-item-label";
    label.classList.toggle("is-selected", sel.has(name));

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "documents-checkbox";
    checkbox.checked = sel.has(name);

    const checkmark = document.createElement("span");
    checkmark.className = "documents-checkmark";
    checkmark.setAttribute("aria-hidden", "true");

    const text = document.createElement("span");
    text.className = "documents-name";
    text.textContent = name;

    checkbox.addEventListener("change", () => {
      if (checkbox.checked) sel.add(name);
      else sel.delete(name);
      label.classList.toggle("is-selected", checkbox.checked);
      updateDocumentsBtnLabel();
      renderContextRow();
    });

    label.append(checkbox, checkmark, text);

    const typeSelect = document.createElement("select");
    typeSelect.className = "doc-type-select";
    typeSelect.setAttribute("aria-label", `Type of ${name}`);
    for (const type of DOC_TYPES) {
      const opt = document.createElement("option");
      opt.value = type;
      opt.textContent = t(`doc.${type}`);
      typeSelect.appendChild(opt);
    }
    typeSelect.value = docTypeOf(name);
    typeSelect.addEventListener("change", () => {
      docTypes[name] = typeSelect.value;
      saveDocTypes();
      renderContextRow();
    });

    item.append(label, typeSelect);
    documentsList.appendChild(item);
  }
}

function setAllDocumentSelection(checked) {
  const sel = selectedSet();
  // While searching, Select all / Clear all act on the matching PDFs only.
  if (docsQuery.trim()) {
    for (const name of filteredDocuments()) {
      if (checked) sel.add(name);
      else sel.delete(name);
    }
  } else {
    sel.clear();
    if (checked) for (const name of allDocuments()) sel.add(name);
  }
  renderDocumentsList();
  updateDocumentsBtnLabel();
  renderContextRow();
}

/** Open the chat with exactly these documents selected (Projects board). */
export async function askAboutDocuments(names) {
  // Load the list first, or the first load would select everything again.
  if (!allDocuments().length) await refreshDocuments().catch(() => {});
  const sel = selectedSet();
  sel.clear();
  for (const name of names) sel.add(name);
  updateDocumentsBtnLabel();
  renderContextRow();
  goToView("rag");
  questionInput.focus();
}

/** Carry a renamed document's type and selection over to its new name. */
export async function renameDocumentLocally(oldName, newName) {
  if (docTypes[oldName]) {
    docTypes[newName] = docTypes[oldName];
    delete docTypes[oldName];
    saveDocTypes();
  }
  const provider = currentProvider();
  const sel = selectedSet();
  if (sel.delete(oldName)) sel.add(newName);
  knownDocumentsByProvider[provider] = (knownDocumentsByProvider[provider] || []).map((n) =>
    n === oldName ? newName : n,
  );
  await refreshDocuments();
}

export async function refreshDocuments() {
  const guestData = isGuest() ? getGuestData() : null;
  const data = guestData
    ? { documents: (guestData.documents || []).map((d) => d.source) }
    : await api.get(`/documents?provider=${encodeURIComponent(currentProvider())}`);
  const docs = data.documents || [];
  const provider = currentProvider();
  const prevKnown = knownDocumentsByProvider[provider] || [];
  const sel = selectedSet();

  if (!prevKnown.length) {
    sel.clear();
    for (const name of docs) sel.add(name);
  } else {
    for (const name of [...sel]) if (!docs.includes(name)) sel.delete(name);
    for (const name of docs) if (!prevKnown.includes(name)) sel.add(name);
  }
  knownDocumentsByProvider[provider] = docs;

  updateDocumentsBtnLabel();
  renderDocumentsList();
  renderContextRow();
}

// ---------------------------------------------------------------------------
// Context row: selected docs as chips, plus tools suggested for their types
// ---------------------------------------------------------------------------

function renderContextRow() {
  contextRow.replaceChildren();
  const docs = selectedDocuments();
  const shown = docs.slice(0, 3);
  for (const name of shown) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "doc-chip";
    chip.title = name;
    const type = docTypeOf(name);
    const badge = document.createElement("span");
    badge.className = `doc-badge doc-badge-${type}`;
    badge.textContent = t(`doc.${type}`);
    const label = document.createElement("span");
    label.className = "doc-chip-name";
    label.textContent = name.replace(/\.pdf$/i, "");
    chip.append(badge, label);
    chip.addEventListener("click", showDocumentsModal);
    contextRow.appendChild(chip);
  }
  if (docs.length > shown.length) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "doc-chip doc-chip-more";
    more.textContent = `+${docs.length - shown.length}`;
    more.addEventListener("click", showDocumentsModal);
    contextRow.appendChild(more);
  }

  const types = new Set(docs.map(docTypeOf));
  const suggested = MENU_COMMANDS.filter((c) => c.suggest?.(docs, types));
  if (suggested.length && !activeCommand) {
    const sep = document.createElement("span");
    sep.className = "context-sep";
    sep.textContent = t("chat.suggest");
    contextRow.appendChild(sep);
    for (const cmd of suggested.slice(0, 3)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "suggest-chip";
      btn.textContent = `#${cmd.id}`;
      btn.title = t(`cmd.${cmd.id}`);
      btn.addEventListener("click", () => {
        setActiveCommand(cmd);
        questionInput.focus();
      });
      contextRow.appendChild(btn);
    }
  }
  contextRow.classList.toggle("hidden", !contextRow.children.length);
}

// ---------------------------------------------------------------------------
// "#" command menu
// ---------------------------------------------------------------------------

function menuMatches() {
  const m = /^#([a-z]*)$/i.exec(questionInput.value.trim());
  const prefix = m ? m[1].toLowerCase() : "";
  return MENU_COMMANDS.filter((c) => c.id.startsWith(prefix));
}

function renderCommandMenu(forceOpen = false) {
  const typingHash = /^#[a-z]*$/i.test(questionInput.value.trim());
  if (!typingHash && !forceOpen) {
    hideCommandMenu();
    return;
  }
  const items = forceOpen && !typingHash ? MENU_COMMANDS : menuMatches();
  if (!items.length) {
    hideCommandMenu();
    return;
  }
  menuIndex = Math.min(menuIndex, items.length - 1);
  const wasHidden = commandMenu.classList.contains("hidden");
  commandMenu.replaceChildren();
  items.forEach((cmd, i) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `command-item${i === menuIndex ? " active" : ""}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(i === menuIndex));
    const icon = document.createElement("span");
    icon.className = "command-icon";
    icon.textContent = cmd.icon;
    const name = document.createElement("span");
    name.className = "command-name";
    name.textContent = `#${cmd.id}`;
    const desc = document.createElement("span");
    desc.className = "command-desc";
    desc.textContent = t(`cmd.${cmd.id}`);
    row.append(icon, name, desc);
    const fitsText = cmd.minDocs
      ? t("cmd.minDocs", { count: cmd.minDocs })
      : cmd.docTypes.map((d) => t(`doc.${d}`)).join(" · ");
    if (fitsText) {
      const fits = document.createElement("span");
      fits.className = "command-fits";
      fits.textContent = fitsText;
      row.appendChild(fits);
    }
    row.addEventListener("mousedown", (e) => {
      e.preventDefault();
      pickCommand(cmd);
    });
    commandMenu.appendChild(row);
  });
  commandMenu.dataset.items = items.map((c) => c.id).join(",");
  commandMenu.classList.remove("hidden");
  if (wasHidden) {
    popIn(commandMenu);
    staggerIn(commandMenu.children, { y: 6, stagger: 0.025 });
  }
}

function hideCommandMenu() {
  commandMenu.classList.add("hidden");
  menuIndex = 0;
}

function menuOpen() {
  return !commandMenu.classList.contains("hidden");
}

function pickCommand(cmd) {
  hideCommandMenu();
  if (/^#[a-z]*$/i.test(questionInput.value.trim())) questionInput.value = "";
  setActiveCommand(cmd);
  autoResize();
  questionInput.focus();
}

function setActiveCommand(cmd) {
  activeCommand = cmd;
  if (!cmd) {
    commandPill.classList.add("hidden");
    commandPill.textContent = "";
  } else {
    commandPill.textContent = `#${cmd.id}`;
    commandPill.title = t(`cmd.${cmd.id}`);
    commandPill.classList.remove("hidden");
    popIn(commandPill);
  }
  renderContextRow();
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

function providerAvatar(provider) {
  const file = provider === "openai" ? "openAI-icon.png" : "ollama-icon.png";
  return new URL(file, ASSETS_BASE_URL).pathname;
}

function scrollToBottom() {
  chatScroll.scrollTo({ top: chatScroll.scrollHeight, behavior: "smooth" });
}

function updateEmptyState() {
  const hasMessages = session.messages.some((m) => m.role !== "system") || messagesEl.querySelector(".msg-user");
  chatEmpty.classList.toggle("hidden", Boolean(hasMessages));
  chatTitle.textContent = session.title || t("chat.untitled");
  const count = session.messages.filter((m) => m.role !== "system").length;
  chatMeta.textContent = count
    ? `${new Date(session.createdAt).toLocaleDateString(getLanguage(), { month: "short", day: "numeric" })} · ${t(
        "chat.messages",
        { count }
      )}`
    : "";
}

function renderHero() {
  const name = getSettings().displayName;
  heroTitle.textContent = name ? t("chat.heroHello", { name }) : t("chat.hero");
  heroIn(heroTitle);
}

function actionButton(label, onClick, variant = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `msg-action ${variant}`.trim();
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

function renderExtractCard(card) {
  const wrap = document.createElement("div");
  wrap.className = "result-card";
  const data = card.data || {};
  const currency = data.currency || getSettings().currency;

  const head = document.createElement("div");
  head.className = "result-head";
  const type = document.createElement("span");
  type.className = `doc-badge doc-badge-${card.docType || "other"}`;
  type.textContent = t(`doc.${card.docType || "other"}`);
  const title = document.createElement("strong");
  title.textContent = data.document_number || (card.sources || [])[0] || "Document";
  head.append(type, title);
  if (data.document_date) {
    const date = document.createElement("span");
    date.className = "result-date";
    date.textContent = data.document_date;
    head.appendChild(date);
  }
  wrap.appendChild(head);

  const total = document.createElement("div");
  total.className = "result-total";
  const totalLabel = document.createElement("span");
  totalLabel.textContent = "Total";
  const totalValue = document.createElement("span");
  totalValue.className = "result-total-value";
  total.append(totalLabel, totalValue);
  wrap.appendChild(total);
  const totalNum = Number(data.total);
  if (Number.isFinite(totalNum) && data.total !== null) countUp(totalValue, totalNum, (v) => formatMoney(v, currency));
  else totalValue.textContent = "–";

  const fields = document.createElement("dl");
  fields.className = "result-fields";
  for (const [key, label] of [
    ["vendor", "Vendor"],
    ["buyer", "Buyer"],
    ["subtotal", "Subtotal"],
    ["tax", "Tax"],
    ["payment_terms", "Payment terms"],
    ["currency", "Currency"],
  ]) {
    const value = data[key];
    if (value === undefined || value === null || value === "") continue;
    const field = document.createElement("div");
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent =
      (key === "subtotal" || key === "tax") && Number.isFinite(Number(value))
        ? formatMoney(value, currency)
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
    field.append(dt, dd);
    fields.appendChild(field);
  }
  wrap.appendChild(fields);

  const items = Array.isArray(data.line_items) ? data.line_items : [];
  if (items.length) {
    const table = document.createElement("table");
    table.className = "result-items";
    table.innerHTML = "<thead><tr><th>Item</th><th>Qty</th><th>Unit</th><th>Amount</th></tr></thead>";
    const body = document.createElement("tbody");
    for (const it of items) {
      const tr = document.createElement("tr");
      for (const [val, money] of [
        [it.description, false],
        [it.quantity, false],
        [it.unit_price, true],
        [it.amount, true],
      ]) {
        const td = document.createElement("td");
        td.textContent = money ? formatMoney(val, currency) : val ?? "–";
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    wrap.appendChild(table);
  }
  return wrap;
}

function renderMessage(msg, { animate = true } = {}) {
  let el;
  if (msg.role === "system") {
    el = document.createElement("div");
    el.className = "msg-system";
    el.textContent = msg.text;
    if (msg.teach) {
      const how = document.createElement("button");
      how.type = "button";
      how.className = "msg-teach-link";
      how.textContent = t("chat.howItWorked");
      how.addEventListener("click", () => replayTrace(msg.teach));
      el.append(" ", how);
    }
  } else if (msg.role === "user") {
    el = document.createElement("div");
    el.className = "msg-user";
    if (msg.command) {
      const tag = document.createElement("span");
      tag.className = "msg-command";
      tag.textContent = `#${msg.command}`;
      el.appendChild(tag);
    }
    if (msg.text) {
      const body = document.createElement("span");
      body.textContent = msg.text;
      el.appendChild(body);
    }
  } else {
    el = document.createElement("div");
    el.className = "msg-bot";
    const avatar = document.createElement("img");
    avatar.className = "bot-avatar";
    avatar.src = providerAvatar(msg.provider || currentProvider());
    avatar.alt = "";
    const col = document.createElement("div");
    col.className = "msg-bot-body";

    if (msg.card?.type === "extract") {
      if (msg.card.data) col.appendChild(renderExtractCard(msg.card));
      else {
        const note = document.createElement("p");
        note.className = "msg-note";
        note.textContent = t("chat.extractFailed");
        col.appendChild(note);
      }
    }
    if (msg.text && !(msg.card?.type === "extract" && msg.card.data)) {
      const prose = document.createElement("div");
      prose.className = "prose";
      prose.innerHTML = renderMarkdown(msg.text);
      col.appendChild(prose);
    }

    if (msg.used?.docs?.length) col.appendChild(renderUsedDocs(msg));

    const actions = document.createElement("div");
    actions.className = "msg-actions";
    actions.appendChild(
      actionButton(t("chat.copy"), async (e) => {
        const payload = msg.card?.data ? JSON.stringify(msg.card.data, null, 2) : msg.text;
        try {
          await navigator.clipboard.writeText(payload);
          e.target.textContent = t("chat.copied");
          setTimeout(() => (e.target.textContent = t("chat.copy")), 1400);
        } catch {
          showToast("Copy isn't available here", "error");
        }
      })
    );
    if (msg.result) {
      actions.appendChild(actionButton(t("chat.saveResult"), () => saveResult(msg.result), "primary"));
    }
    if (msg.project) {
      actions.appendChild(actionButton(t("chat.openBoard"), () => goToView("projects"), "primary"));
    }
    if (msg.tasks) {
      actions.appendChild(actionButton(t("chat.openTasks"), () => {
        showTasksBoard();
        goToView("projects");
      }, "primary"));
    }
    if (msg.command === "summarize") {
      actions.appendChild(actionButton(t("chat.openReport"), () => showReport(buildReportText(msg.text))));
    }
    if (msg.teach) {
      actions.appendChild(actionButton(t("chat.howItWorked"), () => replayTrace(msg.teach), "teach"));
    }
    col.appendChild(actions);
    el.append(avatar, col);
  }
  messagesEl.appendChild(el);
  if (animate) messageIn(el, msg.role === "user");
  return el;
}

function addMessage(message, opts) {
  const msg = appendMessage(session, { provider: currentProvider(), ...message });
  renderMessage(msg, opts);
  updateEmptyState();
  scrollToBottom();
  return msg;
}

function system(text) {
  return addMessage({ role: "system", text });
}

const TYPING_TRACKS = {
  ask: ["read", "choose", "search", "write"],
  report: ["read", "search", "write"],
  board: ["read", "choose", "board"],
  ingest: ["readPdf", "tokens", "chunks", "embed", "save"],
};

function addTyping(track = "report") {
  const ids = [...(TYPING_TRACKS[track] || TYPING_TRACKS.report)];
  const row = document.createElement("div");
  row.className = "msg-bot typing-row";
  const avatar = document.createElement("img");
  avatar.className = "bot-avatar";
  avatar.src = providerAvatar(currentProvider());
  avatar.alt = "";
  const bubble = document.createElement("div");
  bubble.className = "typing";
  const head = document.createElement("div");
  head.className = "typing-head";
  head.innerHTML = '<span class="dot"></span><span class="dot"></span><span class="dot"></span>';
  const label = document.createElement("span");
  label.className = "typing-label";
  label.textContent = t(currentProvider() === "ollama" ? "chat.thinkingLocal" : "chat.thinking");
  head.appendChild(label);
  const rail = document.createElement("ol");
  rail.className = "teach-rail typing-rail";
  const chips = ids.map((id, i) => {
    const chip = document.createElement("li");
    chip.className = "teach-rail-item";
    const num = document.createElement("span");
    num.className = "teach-rail-num";
    num.textContent = String(i + 1);
    const name = document.createElement("span");
    name.className = "teach-rail-label";
    name.textContent = t(`chat.step.${id}`);
    chip.append(num, name);
    rail.appendChild(chip);
    return chip;
  });
  const bar = document.createElement("div");
  bar.className = "typing-bar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", String(ids.length));
  const fill = document.createElement("span");
  bar.appendChild(fill);
  bubble.append(head, rail, bar);
  row.append(avatar, bubble);
  messagesEl.appendChild(row);
  messageIn(row);
  scrollToBottom();

  let index = 0;
  let ceiling = track === "ask" ? 1 : ids.length - 1;
  const paint = (next) => {
    index = Math.max(0, Math.min(next, ids.length - 1));
    chips.forEach((chip, i) => {
      chip.classList.toggle("is-done", i < index);
      chip.classList.toggle("is-active", i === index);
      chip.classList.toggle("is-pending", i > index);
    });
    fill.style.width = `${((index + 0.4) / ids.length) * 100}%`;
    bar.setAttribute("aria-valuemax", String(ids.length));
    bar.setAttribute("aria-valuenow", String(index + 1));
    bar.setAttribute("aria-label", t(`chat.step.${ids[index]}`));
  };
  const buildChips = () => {
    chips.length = 0;
    rail.replaceChildren();
    ids.forEach((id, i) => {
      const chip = document.createElement("li");
      chip.className = "teach-rail-item";
      const num = document.createElement("span");
      num.className = "teach-rail-num";
      num.textContent = String(i + 1);
      const name = document.createElement("span");
      name.className = "teach-rail-label";
      name.textContent = t(`chat.step.${id}`);
      chip.append(num, name);
      rail.appendChild(chip);
      chips.push(chip);
    });
  };
  paint(0);
  const timer = window.setInterval(() => {
    if (index < ceiling) paint(index + 1);
  }, 1400);
  // Move to this step, and let the bar walk one step further on its own.
  row.advance = (step) => {
    ceiling = Math.max(ceiling, Math.min(step, ids.length - 1));
    paint(Math.max(index, step));
  };
  // The long model call has started. Walk through to the last step while it runs.
  row.release = (step) => {
    ceiling = ids.length - 1;
    paint(Math.max(index, step));
  };
  row.use = (name, step) => {
    const next = TYPING_TRACKS[name];
    if (!next) return;
    ids.splice(0, ids.length, ...next);
    buildChips();
    ceiling = ids.length - 1;
    paint(step);
  };
  const nativeRemove = row.remove.bind(row);
  row.remove = () => {
    window.clearInterval(timer);
    nativeRemove();
  };
  return row;
}

// ---------------------------------------------------------------------------
// Sessions + sidebar recent list
// ---------------------------------------------------------------------------

function renderSession() {
  messagesEl.replaceChildren();
  for (const msg of session.messages) renderMessage(msg, { animate: false });
  lastResult = [...session.messages].reverse().find((m) => m.result)?.result || null;
  updateEmptyState();
  if (chatEmpty.classList.contains("hidden")) chatScroll.scrollTop = chatScroll.scrollHeight;
  else renderHero();
  renderRecent();
}

export function newChat() {
  session = createSession();
  setActiveCommand(null);
  questionInput.value = "";
  autoResize();
  renderSession();
  questionInput.focus();
}

/**
 * #clear: empty the current chat and drop it from Recent and History. The
 * selected PDFs are kept, so the next question still uses them.
 */
function clearChat() {
  if (session.title) deleteSession(session.id);
  newChat();
  showToast(t("chat.cleared"));
}

export function openSession(id) {
  const found = getSession(id);
  if (!found) return;
  session = found;
  setActiveCommand(null);
  renderSession();
}

function renderRecent() {
  recentList.replaceChildren();
  const items = listSessions().slice(0, 8);
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "recent-empty";
    li.textContent = t("nav.noRecent");
    recentList.appendChild(li);
    return;
  }
  for (const s of items) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `recent-item${s.id === session.id ? " active" : ""}`;
    btn.textContent = s.title;
    btn.title = s.title;
    btn.addEventListener("click", () => {
      openSession(s.id);
      document.querySelector('.nav-link[data-view="rag"]')?.click();
    });
    li.appendChild(btn);
    recentList.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// Running tools
// ---------------------------------------------------------------------------

function ensureDocumentsSelected() {
  if (!allDocuments().length) {
    system(t("chat.noDocs"));
    return false;
  }
  return true;
}

/**
 * Docs a tool should look at: selected docs of the tool's types, else all
 * selected. Nothing selected counts as everything, and the server then picks
 * the PDFs the question is about (rag/doc_routing.py).
 */
function targetDocuments(cmd) {
  const picked = selectedDocuments();
  const selected = picked.length ? picked : allDocuments();
  if (!cmd.docTypes.length) return selected;
  const typed = selected.filter((n) => cmd.docTypes.includes(docTypeOf(n)));
  return typed.length ? typed : selected;
}

function stamp() {
  return new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "").replace(/^(\d{8})/, "$1-");
}

function safeName(s) {
  return (
    String(s || "")
      .replace(/\.pdf$/i, "")
      .replace(/[^\w\-. ()&]+/g, "_")
      .trim()
      .slice(0, 80) || "result"
  );
}

/**
 * `retry` re-asks an earlier question with documents the user chose
 * ({ docs, auto: false }) after the answer used the wrong PDF.
 */
const TASK_BOARD_KINDS = new Set(["list", "created", "updated", "done", "deleted", "ambiguous", "nomatch", "need-project"]);

function taskBits(task) {
  const bits = [t(`tasks.col.${task.status}`)];
  if (task.start_date) bits.push(`${t("tasks.start")} ${task.start_date}`);
  if (task.due_date) bits.push(`${t("tasks.due")} ${task.due_date}`);
  if (task.project_name) bits.push(task.project_name);
  return bits;
}

function taskDetail(task) {
  const extra = task.description ? `\n\n${task.description}` : "";
  return `**${task.ticket || "—"}** ${task.title}\n\n${taskBits(task).join(" · ")}${extra}`;
}

function taskResultText(result) {
  const skipped = result.projectSkipped ? `\n\n${t("chat.taskProjectSkipped")}` : "";
  if (result.kind === "list") {
    if (!result.tasks.length) return t(result.filtered ? "chat.taskNoneMatch" : "chat.taskNone");
    const lines = result.tasks.map((task) => `- **${task.ticket || "—"}** ${task.title} — ${taskBits(task).join(" · ")}`);
    return `### ${t("chat.taskListTitle")}\n\n${lines.join("\n")}${skipped}`;
  }
  if (result.kind === "created" || result.kind === "updated" || result.kind === "done") {
    return `${taskDetail(result.task)}${skipped}`;
  }
  if (result.kind === "deleted") return t("chat.taskDeleted", { name: result.task.title });
  if (result.kind === "cancelled") return t("chat.taskCancelled", { name: result.task.title });
  if (result.kind === "nomatch") return t("chat.taskNoMatch", { query: result.query });
  if (result.kind === "ambiguous") {
    const names = result.matches.map((item) => `${item.ticket || "—"} ${item.title}`).join(", ");
    return t("chat.taskAmbiguous", { query: result.query, names });
  }
  if (result.kind === "need-target") return t("chat.taskNeedTarget");
  if (result.kind === "need-title") return t("chat.taskNeedTitle");
  if (result.kind === "need-project") return t("chat.taskNeedProject");
  return result.message || t("tasks.saveFailed");
}

function taskNotice(result) {
  const task = result.task;
  if (!task) return "";
  if (result.kind === "created") {
    return t("chat.taskCreated", { name: task.title, ticket: task.ticket || "—", column: t(`tasks.col.${task.status}`) });
  }
  if (result.kind === "updated") return t("chat.taskUpdated", { name: task.title, ticket: task.ticket || "—" });
  if (result.kind === "done") return t("chat.taskDone", { name: task.title });
  return "";
}

function openProject() {
  return projectFromDocuments(selectedDocuments(), listProjects(), { query: docsQuery });
}

/** PDFs the router should see: the search hits when a filter is typed, else the checked set. */
function routeDocuments() {
  const selected = selectedDocuments();
  const search = docsQuery.trim().toLowerCase();
  const hits = search ? selected.filter((name) => name.toLowerCase().includes(search)) : [];
  return { documents: (hits.length ? hits : selected).slice(0, 12), search };
}

async function finishTask(action) {
  const result = await applyTaskAction(action);
  addMessage({
    role: "bot",
    command: "task",
    text: taskResultText(result),
    tasks: TASK_BOARD_KINDS.has(result.kind),
  });
  const notice = taskNotice(result);
  if (notice) system(notice);
}

async function runTaskTool(cmd, text) {
  await ensureProjectsLoaded();
  const projects = listProjects();
  const contextProject = openProject();
  const action = parseTaskAction(cmd.id, text, { projects, today: new Date(), contextProject });
  await finishTask(action);
}

/**
 * One model call. It sees the filtered PDFs first and returns a tool.
 * Null means the call failed; the caller keeps its previous behavior.
 */
async function routeTurn(text, signal) {
  await ensureProjectsLoaded();
  const projects = listProjects();
  const { documents, search } = routeDocuments();
  try {
    const data = await api.post(
      "/route",
      {
        provider: currentProvider(),
        message: text,
        documents,
        search,
        open_project: openProject(),
        projects: projects.map((project) => project.name),
        tasks: await taskBoardSnapshot(),
      },
      { signal },
    );
    return data?.intent ? data : null;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

async function runTool(cmd, text, signal, retry = null, routed = false, typing = null) {
  const mine = typing == null;
  try {
  if (!routed && !retry && !isGuest() && (cmd.task || cmd.id === "ask")) {
    typing = typing || addTyping("ask");
    typing.advance(1);
    const decision = await routeTurn(text, signal);
    if (decision?.intent === "task" && decision.action) {
      typing.use("board", 2);
      await finishTask(decision.action);
      return;
    }
    if (decision?.intent === "summarize" || decision?.intent === "compare") {
      const next = findCommand(decision.intent);
      if (next) {
        typing.release(2);
        await runTool(next, text, signal, null, true, typing);
        return;
      }
    }
    if (cmd.task && decision?.intent === "qa") {
      typing.release(2);
      await runTool(findCommand("ask"), text, signal, null, true, typing);
      return;
    }
    if (cmd.task) {
      typing.use("board", 2);
      await runTaskTool(cmd, text);
      return;
    }
  }
  if (cmd.task) {
    await runTaskTool(cmd, text);
    return;
  }
  if (!ensureDocumentsSelected()) return;

  const docs = retry ? retry.docs : targetDocuments(cmd);
  if (docs.length < (cmd.minDocs || 1)) {
    system(t("chat.needMoreDocs", { count: cmd.minDocs || 1 }));
    return;
  }
  const filterNeeded = docs.length < allDocuments().length;
  const settings = getSettings();
  const question = cmd.build({
    text,
    docs: filterNeeded ? docs : [],
    lang: getLanguage(),
    currency: settings.currency,
  });

  const payload = { provider: currentProvider(), question, intent: cmd.intent, route_text: text };
  if (filterNeeded) payload.source_filter = docs;
  if (retry) payload.auto_route = false;
  if (cmd.id !== "ask") payload.top_k = 8;
  const teach = isTeachOn();
  if (teach) {
    payload.teach = true;
    beginTeach("query");
  }

  if (!typing) typing = addTyping("report");
  else typing.release(2);
  let data;
  try {
    data = await api.post("/query", payload, { signal });
  } catch (err) {
    if (teach) failTeach(signal?.aborted ? t("chat.stopped") : err.message);
    throw err;
  }
  const answer = data.answer || "(no answer)";
  const trace = data.teach || null;
  if (teach) playTeach(trace);
  // Which PDFs the answer came from, shown under it with a way to correct it.
  const used = {
    docs: Array.isArray(data.sources) && data.sources.length ? data.sources : docs,
    pages: pagesByDocument(data.citations),
    mode: data.routing?.mode || (filterNeeded ? "selected" : "all"),
    asked: { command: cmd.id, text },
  };

  if (cmd.project) {
    const plan = parseJsonAnswer(answer);
    const { card, created } = upsertProjectFromPlan({ docs: used.docs, plan, text });
    const body = plan ? planMarkdown(plan) : answer;
    const result = {
      docType: "request",
      filename: `plan-${safeName(card.name)}-${stamp()}.md`,
      format: "md",
      content: `# Project plan: ${card.name}\n\nDocuments: ${used.docs.join(", ")}\n\n${body}\n`,
    };
    lastResult = result;
    addMessage({
      role: "bot",
      command: cmd.id,
      text: body,
      result,
      project: { id: card.id, name: card.name },
      teach: trace,
      used,
    });
    system(t(created ? "chat.boardAdded" : "chat.boardUpdated", { name: card.name, stage: t(`stage.${card.stage}`) }));
    return;
  }

  if (cmd.id === "compare" || cmd.id === "summarize") {
    const docType = docTypeOf(used.docs[0]);
    const body = cmd.id === "summarize" ? buildReportText(answer) : answer;
    const result = {
      docType,
      filename: `${cmd.id === "compare" ? "comparison" : "summary"}-${stamp()}.md`,
      format: "md",
      content: `# ${cmd.id === "compare" ? "Comparison" : "Summary"}\n\nDocuments: ${used.docs.join(", ")}\n\n${body}\n`,
    };
    lastResult = result;
    addMessage({ role: "bot", command: cmd.id, text: answer, result, teach: trace, used });
    if (cmd.id === "summarize") showReport(body);
    return;
  }

  addMessage({ role: "bot", command: cmd.id, text: answer, teach: trace, used });
  } finally {
    if (mine && typing) typing.remove();
  }
}

/** Turn the #plan JSON into the chat answer. */
function planMarkdown(plan) {
  const list = (items) => (Array.isArray(items) ? items.filter(Boolean).map((x) => `- ${x}`).join("\n") : "");
  const steps = Array.isArray(plan.next_steps) ? plan.next_steps.filter(Boolean).map((x, i) => `${i + 1}. ${x}`).join("\n") : "";
  return [
    `### ${plan.project_name || t("chat.planUntitled")}`,
    plan.client ? `**${t("chat.planClient")}:** ${plan.client}` : "",
    plan.summary || "",
    list(plan.requirements) ? `**${t("chat.planRequirements")}**\n${list(plan.requirements)}` : "",
    list(plan.risks) ? `**${t("chat.planRisks")}**\n${list(plan.risks)}` : "",
    steps ? `**${t("chat.planNextSteps")}**\n${steps}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function pagesByDocument(citations) {
  const pages = {};
  for (const c of citations || []) {
    if (!c?.document || c.page == null) continue;
    (pages[c.document] ||= new Set()).add(Number(c.page));
  }
  return Object.fromEntries(Object.entries(pages).map(([doc, set]) => [doc, [...set].sort((a, b) => a - b)]));
}

// ---------------------------------------------------------------------------
// "Answered from" row: which PDFs an answer used, and a quick way to re-ask
// with the right one.
// ---------------------------------------------------------------------------

function renderUsedDocs(msg) {
  const used = msg.used;
  const wrap = document.createElement("div");
  wrap.className = "used-docs";

  const row = document.createElement("div");
  row.className = "used-docs-row";
  const label = document.createElement("span");
  label.className = "used-docs-label";
  label.textContent = t("chat.usedDocs");
  row.appendChild(label);

  const known = new Set(allDocuments());
  for (const name of used.docs.slice(0, 4)) {
    const chip = document.createElement("span");
    chip.className = "doc-chip used-doc-chip";
    chip.title = name;
    const type = docTypeOf(name);
    const badge = document.createElement("span");
    badge.className = `doc-badge doc-badge-${type}`;
    badge.textContent = t(`doc.${type}`);
    const nameEl = document.createElement("span");
    nameEl.className = "doc-chip-name";
    nameEl.textContent = name;
    chip.append(badge, nameEl);
    const pages = used.pages?.[name];
    if (pages?.length) {
      const p = document.createElement("span");
      p.className = "used-doc-pages";
      p.textContent = t("chat.usedPages", { pages: pages.slice(0, 4).join(", ") + (pages.length > 4 ? "…" : "") });
      chip.appendChild(p);
    }
    if (!known.has(name)) chip.classList.add("is-missing");
    row.appendChild(chip);
  }
  if (used.docs.length > 4) {
    const more = document.createElement("span");
    more.className = "doc-chip doc-chip-more";
    more.textContent = `+${used.docs.length - 4}`;
    more.title = used.docs.slice(4).join("\n");
    row.appendChild(more);
  }

  const why = { name: "chat.pickedByName", type: "chat.pickedByType" }[used.mode];
  if (why) {
    const note = document.createElement("span");
    note.className = "used-docs-why";
    note.textContent = t(why);
    row.appendChild(note);
  }

  const canFix = used.asked && !isGuest();
  if (canFix) {
    const fix = document.createElement("button");
    fix.type = "button";
    fix.className = "used-docs-fix";
    fix.textContent = t("chat.wrongDoc");
    fix.setAttribute("aria-expanded", "false");
    fix.addEventListener("click", () => {
      const open = wrap.querySelector(".used-docs-picker");
      if (open) {
        open.remove();
        fix.setAttribute("aria-expanded", "false");
        return;
      }
      wrap.appendChild(renderUsedDocsPicker(msg, () => fix.setAttribute("aria-expanded", "false")));
      fix.setAttribute("aria-expanded", "true");
      wrap.querySelector(".used-docs-picker input")?.focus();
    });
    row.appendChild(fix);
  }
  wrap.appendChild(row);
  return wrap;
}

function renderUsedDocsPicker(msg, onClose) {
  const box = document.createElement("div");
  box.className = "used-docs-picker";

  const hint = document.createElement("p");
  hint.className = "used-docs-hint";
  hint.textContent = t("chat.pickRightDoc");

  const search = document.createElement("input");
  search.type = "search";
  search.className = "used-docs-search";
  search.placeholder = t("docs.search");
  search.setAttribute("aria-label", t("docs.search"));

  const list = document.createElement("ul");
  list.className = "used-docs-list";

  const close = () => {
    box.remove();
    onClose();
  };
  const ask = (docs) => {
    close();
    retryWithDocuments(msg, docs);
  };

  const draw = () => {
    list.replaceChildren();
    const q = search.value.trim().toLowerCase();
    const usedSet = new Set(msg.used.docs);
    const docs = allDocuments().filter((n) => !q || n.toLowerCase().includes(q));
    // Documents the answer did not use come first: those are the likely fix.
    docs.sort((a, b) => Number(usedSet.has(a)) - Number(usedSet.has(b)));
    for (const name of docs.slice(0, 8)) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "used-docs-option";
      btn.title = name;
      const type = docTypeOf(name);
      const badge = document.createElement("span");
      badge.className = `doc-badge doc-badge-${type}`;
      badge.textContent = t(`doc.${type}`);
      const nameEl = document.createElement("span");
      nameEl.className = "doc-chip-name";
      nameEl.textContent = name;
      btn.append(badge, nameEl);
      if (usedSet.has(name)) btn.classList.add("is-used");
      btn.addEventListener("click", () => ask([name]));
      li.appendChild(btn);
      list.appendChild(li);
    }
    if (!docs.length) {
      const li = document.createElement("li");
      li.className = "documents-empty";
      li.textContent = t("docs.noMatch");
      list.appendChild(li);
    }
  };
  search.addEventListener("input", draw);
  search.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
  draw();

  const all = document.createElement("button");
  all.type = "button";
  all.className = "msg-action";
  all.textContent = t("chat.searchAllDocs");
  all.addEventListener("click", () => ask(allDocuments()));

  box.append(hint, search, list, all);
  return box;
}

async function retryWithDocuments(msg, docs) {
  if (busy || !docs.length) return;
  if (blockIfGuest("Sign in to ask questions. You're viewing sample data as a guest.")) return;
  const cmd = findCommand(msg.used.asked.command) || findCommand("ask");
  const text = msg.used.asked.text || "";
  system(
    docs.length === allDocuments().length
      ? t("chat.retryAll")
      : t("chat.retryWith", { docs: docs.join(", ") }),
  );
  await runBusy((signal) => runTool(cmd, text, signal, { docs }));
}

async function saveResult(result) {
  if (blockIfGuest("Sign in to save files. You're viewing sample data as a guest.")) return;
  try {
    await ensureProjectsLoaded();
    const projectName = openProject();
    const project = projectName ? listProjects().find((item) => item.name === projectName) : null;
    const data = await api.post("/workspace/save", {
      folder: folderFor(result.docType),
      filename: result.filename,
      content: result.content,
      project_id: project?.id || null,
    });
    system(t("chat.saved", { path: data.path }));
    showToast(t("chat.saved", { path: data.path }), "success");
  } catch (err) {
    showToast(err.message, "error");
    system(`Error: ${err.message}`);
  }
}

async function submit() {
  if (busy) return;
  hideCommandMenu();
  const earlyCommand = activeCommand || parseCommand(questionInput.value).command;
  const clearing = earlyCommand?.id === "clear";
  if (!clearing && !earlyCommand?.task && blockIfGuest("Sign in to ask questions. You're viewing sample data as a guest.")) return;

  const raw = questionInput.value.trim();
  let cmd = activeCommand;
  let text = raw;
  if (!cmd) {
    const parsed = parseCommand(raw);
    cmd = parsed.command;
    text = parsed.text;
  }
  if (!cmd && !text) return;
  cmd = cmd || findCommand("ask");
  if (cmd.id === "ask" && !text) return;
  if (cmd.id === "clear") {
    clearChat();
    return;
  }

  questionInput.value = "";
  autoResize();
  setActiveCommand(null);
  addMessage({ role: "user", text, command: cmd.id === "ask" ? null : cmd.id });

  await runBusy((signal) => runTool(cmd, text, signal));
}

async function runBusy(task) {
  busy = true;
  inflight = new AbortController();
  const { signal } = inflight;
  setSendMode(true);
  try {
    await task(signal);
  } catch (err) {
    if (signal.aborted) {
      system(t("chat.stopped"));
    } else if (!(err instanceof ApiError && err.status === 401)) {
      system(`Error: ${err.message}`);
      showToast(err.message, "error");
    }
  } finally {
    busy = false;
    inflight = null;
    setSendMode(false);
    renderRecent();
  }
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

async function ingestFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  // The server renames each PDF by its type (see backend/naming.py); a tool
  // picked for one document type tells it what an unlabelled PDF probably is.
  const hint = activeCommand?.docTypes?.length === 1 ? activeCommand.docTypes[0] : null;

  const form = new FormData();
  form.append("provider", currentProvider());
  if (hint) form.append("type_hint", hint);
  const teach = isTeachOn();
  if (teach) form.append("teach", "true");
  for (const file of files) form.append("files", file);

  system(t("chat.uploading", { count: files.length }));
  if (teach) beginTeach("ingest");
  const typing = addTyping("ingest");
  let reselect = [];
  try {
    const token = getAccessToken();
    const res = await fetch(`${API_BASE_URL}/ingest-upload`, {
      method: "POST",
      body: form,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401) {
      notifyAuthRequired();
      throw new ApiError("Please sign in to continue.", 401);
    }
    const json = await res.json();
    if (!res.ok) throw new Error(json.detail || "Ingest failed");
    const ingested = Array.isArray(json.ingest) ? json.ingest : [json.ingest];
    for (const item of ingested) {
      if (item.doc_type) docTypes[item.source] = item.doc_type;
      const renamed = item.original_name && item.original_name.replace(/\.[^.]+$/, "") !== item.source;
      const readWith = readerText(item);
      addMessage({
        role: "system",
        text: `${t(renamed ? "chat.ingestedRenamed" : "chat.ingested", {
          source: item.source,
          original: item.original_name,
          pages: item.pages,
          chunks: item.chunks,
        })}${readWith ? ` · ${readWith}` : ""}`,
        teach: item.teach || null,
      });
    }
    const duplicates = Array.isArray(json.duplicates) ? json.duplicates : [];
    for (const dup of duplicates) {
      addMessage({
        role: "system",
        text: t("chat.duplicateMsg", { original: dup.original_name, source: dup.source }),
      });
      showToast(t("chat.duplicate", { source: dup.source }), "info");
    }
    saveDocTypes();
    if (ingested.length) {
      if (teach) playTeach(ingested[0]?.teach);
      showToast(`Indexed ${ingested.length} file(s)`, "success");
    } else if (teach) {
      failTeach(t("chat.duplicate", { source: duplicates[0]?.source || "" }));
    }
    // An exact re-upload isn't indexed again; select the copy already there.
    reselect = duplicates.map((dup) => dup.source);
  } catch (err) {
    if (teach) failTeach(err.message);
    throw err;
  } finally {
    typing.remove();
  }
  await refreshDocuments();
  if (reselect.length) {
    const sel = selectedSet();
    for (const name of reselect) sel.add(name);
    updateDocumentsBtnLabel();
    renderDocumentsList();
    renderContextRow();
  }
}

// Shared by the paperclip picker and drag-and-drop: same auto-naming, and
// refreshDocuments() adds the new docs to the chat's selection.
async function uploadFiles(files) {
  try {
    await ingestFiles(files);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401)) {
      system(`Error: ${err.message}`);
      showToast(err.message, "error");
    }
  }
}

// ---------------------------------------------------------------------------
// Drag and drop onto the chat
// ---------------------------------------------------------------------------

// Images are turned into a PDF on the server and read with OCR.
const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp"];
const UPLOAD_ACCEPT = [".pdf", ...IMAGE_EXTS].join(",");

function isUploadable(file) {
  const name = (file.name || "").toLowerCase();
  return name.endsWith(".pdf") || IMAGE_EXTS.some((ext) => name.endsWith(ext));
}

function draggingFiles(e) {
  return Array.from(e.dataTransfer?.types || []).includes("Files");
}

function initChatDrop() {
  const zone = $("view-rag");
  if (!zone) return;
  const overlay = document.createElement("div");
  overlay.className = "chat-drop-overlay";
  overlay.setAttribute("aria-hidden", "true");
  overlay.innerHTML = `
    <div class="chat-drop-card">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M5 20h14" /></svg>
      <strong class="chat-drop-title"></strong>
      <span class="chat-drop-body"></span>
    </div>`;
  zone.appendChild(overlay);

  // dragenter/leave fire for every child; count them so the highlight
  // doesn't flicker while the pointer moves across the chat.
  let depth = 0;
  const show = (on) => {
    zone.classList.toggle("is-dropping", on);
    if (on) {
      overlay.querySelector(".chat-drop-title").textContent = t("chat.dropTitle");
      overlay.querySelector(".chat-drop-body").textContent = t("chat.dropBody");
    }
  };

  zone.addEventListener("dragenter", (e) => {
    if (!draggingFiles(e)) return;
    e.preventDefault();
    depth += 1;
    show(true);
  });
  zone.addEventListener("dragover", (e) => {
    if (!draggingFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  zone.addEventListener("dragleave", (e) => {
    if (!draggingFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) show(false);
  });
  zone.addEventListener("drop", async (e) => {
    if (!draggingFiles(e)) return;
    e.preventDefault();
    depth = 0;
    show(false);
    if (blockIfGuest("Sign in to upload PDFs. You're viewing sample data as a guest.")) return;
    const all = Array.from(e.dataTransfer.files || []);
    const files = all.filter(isUploadable);
    const skipped = all.length - files.length;
    if (skipped) showToast(t("chat.dropSkipped", { count: skipped }), "error");
    if (files.length) await uploadFiles(files);
  });

  // A file dropped just outside the chat would otherwise open in the tab
  // and replace the app.
  for (const type of ["dragover", "drop"]) {
    window.addEventListener(type, (e) => {
      if (draggingFiles(e) && !zone.contains(e.target)) e.preventDefault();
    });
  }
}

// ---------------------------------------------------------------------------
// Report modal
// ---------------------------------------------------------------------------

function buildReportText(summaryText) {
  const s = getSettings();
  const docs = selectedDocuments();
  return [
    "DocsToData summary report",
    `Generated: ${new Date().toLocaleString(getLanguage())}`,
    s.displayName ? `Prepared by: ${s.displayName}${s.company ? `, ${s.company}` : ""}` : null,
    `Model: ${currentProvider()}`,
    `Documents: ${docs.length ? docs.join(", ") : "all indexed PDFs"}`,
    "",
    summaryText,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

function showReport(text) {
  latestReportText = text;
  reportContent.textContent = text;
  reportOverlay.classList.remove("hidden");
  popIn(reportOverlay.firstElementChild);
}

function hideReport() {
  reportOverlay.classList.add("hidden");
}

function downloadName(ext) {
  return `summary-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${ext}`;
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportReport() {
  if (!latestReportText) return;
  const format = exportFormatEl.value || "txt";
  if (format === "pdf") {
    const jsPdf = window.jspdf?.jsPDF;
    if (!jsPdf) {
      showToast("PDF export needs an internet connection the first time. Try .txt instead.", "error");
      return;
    }
    const doc = new jsPdf({ unit: "pt", format: "a4" });
    doc.setFont("courier", "normal");
    doc.setFontSize(11);
    doc.text(doc.splitTextToSize(latestReportText, 515), 40, 40);
    doc.save(downloadName("pdf"));
    return;
  }
  if (format === "png") {
    const lines = latestReportText.split("\n");
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = Math.max(64 + lines.length * 24, 600);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#faf8f3";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#14201c";
    ctx.font = "20px Menlo, Monaco, Consolas, monospace";
    lines.forEach((line, i) => ctx.fillText(line, 32, 42 + i * 24));
    canvas.toBlob((blob) => blob && downloadBlob(blob, downloadName("png")), "image/png");
    return;
  }
  downloadBlob(new Blob([latestReportText], { type: "text/plain;charset=utf-8" }), downloadName("txt"));
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function autoResize() {
  questionInput.style.height = "auto";
  questionInput.style.height = `${Math.min(questionInput.scrollHeight, 200)}px`;
}

function showDocumentsModal() {
  docsQuery = "";
  docsPage = 1;
  documentsSearch.value = "";
  renderDocumentsList();
  documentsOverlay.classList.remove("hidden");
  popIn(documentsOverlay.firstElementChild);
}

function hideDocumentsModal() {
  documentsOverlay.classList.add("hidden");
}

export function initUploadRag() {
  composer.addEventListener("submit", (e) => {
    e.preventDefault();
    // While a request runs the send button is a stop button; Enter in the
    // textarea still goes through submit(), which ignores it while busy.
    if (busy && e.submitter === sendBtn) stopRequest();
    else submit();
  });

  questionInput.addEventListener("input", () => {
    autoResize();
    // "#compare " typed in full turns into the pill.
    const m = /^#([a-z]+)\s$/i.exec(questionInput.value);
    const typed = m && MENU_COMMANDS.find((c) => c.id === m[1].toLowerCase());
    if (typed) {
      questionInput.value = "";
      setActiveCommand(typed);
      hideCommandMenu();
      return;
    }
    renderCommandMenu();
  });

  questionInput.addEventListener("keydown", (e) => {
    if (menuOpen()) {
      const ids = (commandMenu.dataset.items || "").split(",").filter(Boolean);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        menuIndex = (menuIndex + (e.key === "ArrowDown" ? 1 : -1) + ids.length) % ids.length;
        renderCommandMenu(true);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickCommand(findCommand(ids[menuIndex]));
        return;
      }
      if (e.key === "Escape") {
        hideCommandMenu();
        return;
      }
    }
    if (e.key === "Backspace" && !questionInput.value && activeCommand) {
      setActiveCommand(null);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  questionInput.addEventListener("blur", () => setTimeout(hideCommandMenu, 120));

  // Keep focus in the textarea: a blur here would close the menu again a
  // moment after the click opened it, so short clicks seemed to do nothing.
  hashBtn.addEventListener("mousedown", (e) => e.preventDefault());
  hashBtn.addEventListener("click", () => {
    questionInput.focus();
    if (menuOpen()) hideCommandMenu();
    else renderCommandMenu(true);
  });

  commandPill.addEventListener("click", () => setActiveCommand(null));

  for (const starter of document.querySelectorAll("[data-starter]")) {
    starter.addEventListener("click", () => {
      setActiveCommand(findCommand(starter.dataset.starter));
      questionInput.focus();
    });
  }

  uploadBtn.addEventListener("click", () => {
    if (blockIfGuest("Sign in to upload PDFs. You're viewing sample data as a guest.")) return;
    fileInput.click();
  });

  fileInput.accept = UPLOAD_ACCEPT;
  uploadBtn.title = t("chat.attachTitle");

  fileInput.addEventListener("change", async () => {
    // The Library's upload button switches to the chat and reuses this input.
    const files = fileInput.files;
    if (!files?.length) return;
    try {
      await uploadFiles(files);
    } finally {
      fileInput.value = "";
    }
  });

  initChatDrop();

  documentsBtn.addEventListener("click", showDocumentsModal);
  $("closeDocumentsBtn").addEventListener("click", hideDocumentsModal);
  $("selectAllDocumentsBtn").addEventListener("click", () => setAllDocumentSelection(true));
  $("clearDocumentsBtn").addEventListener("click", () => setAllDocumentSelection(false));
  documentsSearch.addEventListener("input", () => {
    docsQuery = documentsSearch.value;
    docsPage = 1;
    renderDocumentsList();
  });
  documentsPrevBtn.addEventListener("click", () => {
    docsPage -= 1;
    pageSwap(documentsList, -1, renderDocumentsList);
  });
  documentsNextBtn.addEventListener("click", () => {
    docsPage += 1;
    pageSwap(documentsList, 1, renderDocumentsList);
  });
  documentsOverlay.addEventListener("click", (e) => {
    if (e.target === documentsOverlay) hideDocumentsModal();
  });

  $("closeReportBtn").addEventListener("click", hideReport);
  reportOverlay.addEventListener("click", (e) => {
    if (e.target === reportOverlay) hideReport();
  });
  $("exportReportBtn").addEventListener("click", exportReport);

  onProviderChange(() => {
    refreshDocuments().catch((err) => system(`Error loading documents: ${err.message}`));
  });
  onSessionsChange(renderRecent);
  onSettingsChange(() => {
    updateDocumentsBtnLabel();
    renderContextRow();
    renderRecent();
    if (!chatEmpty.classList.contains("hidden")) renderHero();
  });

  renderSession();
  refreshDocuments().catch((err) => {
    if (err instanceof ApiError && err.status === 401) return; // handled by auth guard
  });
}

export function activateUploadRag() {
  if (isGuest()) {
    renderGuestChat();
    refreshDocuments().catch(() => {});
    return;
  }
  setPersistEnabled(true);
  if (!chatEmpty.classList.contains("hidden")) renderHero();
  refreshDocuments().catch((err) => {
    if (err instanceof ApiError && err.status === 401) return;
    system(`Error loading documents: ${err.message}`);
  });
}

// Guest preview: replay the sample transcript without saving it anywhere.
function renderGuestChat() {
  setPersistEnabled(false);
  session = createSession();
  const chat = getGuestData()?.ragChat || [];
  for (const m of chat) {
    const msg = { role: m.role || m.type, text: m.text, command: m.command || null };
    if (m.card) msg.card = m.card;
    if (m.teach) msg.teach = m.teach;
    session.messages.push({ ts: Date.now(), ...msg });
    if (!session.title && msg.role === "user") session.title = msg.text;
  }
  renderSession();
}

/** Wipe everything on sign-out so nothing leaks into the next session. */
export function clearUploadRag() {
  session = createSession();
  messagesEl.replaceChildren();
  latestReportText = "";
  lastResult = null;
  reportContent.textContent = "";
  reportOverlay.classList.add("hidden");
  documentsOverlay.classList.add("hidden");
  documentsList.replaceChildren();
  knownDocumentsByProvider.openai = [];
  knownDocumentsByProvider.ollama = [];
  selectedSourcesByProvider.openai = new Set();
  selectedSourcesByProvider.ollama = new Set();
  setPersistEnabled(true);
  updateDocumentsBtnLabel();
  renderContextRow();
  updateEmptyState();
}
