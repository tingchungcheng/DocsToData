// Document Library view: browse indexed PDFs per provider with page/chunk
// counts, 10 per page, rename or delete a document, open a document report
// (zoomed out of the clicked card), and jump into the upload flow.

import { api } from "./api.js";
import { blockIfGuest, getGuestData, isGuest } from "./guest.js";
import { getLanguage, readerText, readerTip, t } from "./i18n.js";
import { motionAllowed, pageSwap, zoomFromRect } from "./motion.js";
import { currentProvider, onProviderChange } from "./state.js";
import { showToast } from "./toast.js";
import { renameDocumentLocally } from "./uploadRag.js";

const grid = document.getElementById("libraryGrid");
const countEl = document.getElementById("libraryCount");
const emptyEl = document.getElementById("libraryEmpty");
const uploadBtn = document.getElementById("libraryUploadBtn");
const emptyUploadBtn = document.getElementById("libraryEmptyUploadBtn");
const fileInput = document.getElementById("fileInput");
const pager = document.getElementById("libraryPager");
const pageInfo = document.getElementById("libraryPageInfo");
const prevBtn = document.getElementById("libraryPrevBtn");
const nextBtn = document.getElementById("libraryNextBtn");
const pageNums = document.getElementById("libraryPageNums");
const searchInput = document.getElementById("librarySearch");
const noMatchEl = document.getElementById("libraryNoMatch");

// Same page size as the PDF picker in the chat.
const PER_PAGE = 10;

let loaded = false;
let allDocs = [];
let page = 1;
let query = "";
const TYPE_KEYS = ["quotation", "po", "invoice", "request", "sr1", "sr3", "signoff", "other"];

function docIcon(name) {
  // Auto-renamed PDFs start with a date ("2025-12-26_Quotation_..."): show the type instead.
  const type = /^\d{4}-\d{2}-\d{2}_([^_]+)_/.exec(name || "")?.[1];
  return (type || name || "?").slice(0, 2).toUpperCase();
}

function renderSkeleton() {
  grid.replaceChildren();
  pager.classList.add("hidden");
  for (let i = 0; i < 4; i++) {
    const card = document.createElement("div");
    card.className = "card library-doc-card";
    card.style.setProperty("--stagger", String(i));
    card.innerHTML = `
      <div class="skeleton" style="width:36px;height:36px;border-radius:10px;"></div>
      <div class="skeleton" style="width:80%;"></div>
      <div class="skeleton" style="width:50%;"></div>
    `;
    grid.appendChild(card);
  }
}

function renderDocuments(docs) {
  allDocs = docs;
  countEl.textContent = `${docs.length} document${docs.length === 1 ? "" : "s"}`;

  if (!docs.length) {
    grid.replaceChildren();
    pager.classList.add("hidden");
    noMatchEl.classList.add("hidden");
    emptyEl.classList.remove("hidden");
    return;
  }
  emptyEl.classList.add("hidden");
  renderPage();
}

/** Documents whose name or original file name contains the search text (any case). */
function filteredDocs() {
  const q = query.trim().toLowerCase();
  if (!q) return allDocs;
  return allDocs.filter((d) => `${d.source}\n${d.original_name || ""}`.toLowerCase().includes(q));
}

/** Page numbers to show: all when few, else 1 … around current … last. */
function pageList(current, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const list = [1];
  const from = Math.max(2, Math.min(current - 1, pages - 4));
  const to = Math.min(pages - 1, Math.max(current + 1, 5));
  if (from > 2) list.push("…");
  for (let n = from; n <= to; n++) list.push(n);
  if (to < pages - 1) list.push("…");
  list.push(pages);
  return list;
}

function renderPager(total, pages) {
  pager.classList.toggle("hidden", total === 0);
  pager.classList.toggle("is-single", pages <= 1);
  prevBtn.disabled = page <= 1;
  nextBtn.disabled = page >= pages;
  const start = (page - 1) * PER_PAGE;
  pageInfo.textContent = t("library.showing", { from: start + 1, to: Math.min(start + PER_PAGE, total), total });
  pageNums.replaceChildren();
  for (const n of pageList(page, pages)) {
    if (n === "…") {
      const gap = document.createElement("span");
      gap.className = "library-page-gap";
      gap.textContent = "…";
      pageNums.appendChild(gap);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `documents-page-btn library-page-num${n === page ? " is-current" : ""}`;
    btn.textContent = String(n);
    btn.setAttribute("aria-label", t("library.pageLabel", { page: n }));
    if (n === page) btn.setAttribute("aria-current", "page");
    btn.addEventListener("click", () => goToPage(n));
    pageNums.appendChild(btn);
  }
}

/** Draw the current page of cards and update the pager. */
function renderPage() {
  const docs = filteredDocs();
  const pages = Math.max(1, Math.ceil(docs.length / PER_PAGE));
  page = Math.min(Math.max(1, page), pages);
  renderPager(docs.length, pages);
  searchInput.setAttribute("aria-label", t("library.search"));

  noMatchEl.classList.toggle("hidden", docs.length > 0 || !allDocs.length);
  noMatchEl.textContent = t("library.noMatch", { query: query.trim() });

  grid.replaceChildren();
  const start = (page - 1) * PER_PAGE;
  docs.slice(start, start + PER_PAGE).forEach((doc, i) => grid.appendChild(renderCard(doc, i)));
}

function goToPage(next) {
  const pages = Math.max(1, Math.ceil(filteredDocs().length / PER_PAGE));
  next = Math.min(Math.max(1, next), pages);
  if (next === page) return;
  const dir = next > page ? 1 : -1;
  page = next;
  pageSwap(grid, dir, () => {
    renderPage();
    // Cards here use a CSS rise-in; the swap animation replaces it.
    for (const card of grid.children) card.style.animation = "none";
  });
  // Keep the top of the grid in view when the previous page was scrolled.
  const top = grid.getBoundingClientRect().top;
  if (top < 0) grid.scrollIntoView({ block: "start", behavior: motionAllowed() ? "smooth" : "auto" });
}

function renderCard(doc, i) {
  const card = document.createElement("div");
  card.className = "card library-doc-card";
  card.style.setProperty("--stagger", String(i));
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", t("library.openReport", { name: doc.source }));

  const icon = document.createElement("div");
  icon.className = "library-doc-icon";
  icon.textContent = docIcon(doc.source);

  const name = document.createElement("div");
  name.className = "library-doc-name";
  name.textContent = doc.source;

  const original = document.createElement("div");
  original.className = "library-doc-original";
  const originalStem = (doc.original_name || "").replace(/\.pdf$/i, "");
  if (originalStem && originalStem !== doc.source) {
    original.textContent = t("library.original", { name: doc.original_name });
    original.title = doc.original_name;
  } else {
    original.hidden = true;
  }

  const stats = document.createElement("div");
  stats.className = "library-doc-stats";
  const pageCount = document.createElement("span");
  pageCount.textContent = `${doc.pages} page${doc.pages === 1 ? "" : "s"}`;
  const chunkCount = document.createElement("span");
  chunkCount.textContent = `${doc.chunks} chunk${doc.chunks === 1 ? "" : "s"}`;
  stats.append(pageCount, chunkCount);
  const readWith = readerText(doc);
  if (readWith) {
    const badge = document.createElement("span");
    badge.className = `reader-badge reader-${doc.reader}`;
    badge.textContent = readWith;
    badge.title = readerTip(doc);
    stats.appendChild(badge);
  }

  const actions = document.createElement("div");
  actions.className = "library-doc-actions";
  const delBtn = document.createElement("button");
  delBtn.className = "btn btn-danger btn-sm";
  delBtn.type = "button";
  delBtn.textContent = "Delete";
  delBtn.addEventListener("click", () => deleteDocument(doc.source, card));
  actions.appendChild(delBtn);

  const renameBtn = document.createElement("button");
  renameBtn.className = "library-doc-rename";
  renameBtn.type = "button";
  renameBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></svg>';
  renameBtn.title = t("library.rename");
  renameBtn.setAttribute("aria-label", t("library.renameLabel", { name: doc.source }));
  renameBtn.addEventListener("click", () => startRename(doc.source, name, card));

  // The card opens the report; its own controls (pen, Delete, rename form) don't.
  const isControl = (target) => target.closest("button, input, select, textarea, a, form, label");
  card.addEventListener("click", (e) => {
    if (isControl(e.target) || card.classList.contains("is-renaming") || card.classList.contains("removing")) return;
    openReport(doc, card);
  });
  card.addEventListener("keydown", (e) => {
    if (e.target !== card || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    openReport(doc, card);
  });

  card.appendChild(renameBtn);
  card.appendChild(icon);
  card.appendChild(name);
  card.appendChild(original);
  card.appendChild(stats);
  card.appendChild(actions);
  return card;
}

// ---------------------------------------------------------------------------
// Document report modal
// ---------------------------------------------------------------------------

let reportOpen = null; // { overlay, modal, card, onKey }

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function typeFromSource(source) {
  const label = /^\d{4}-\d{2}-\d{2}_([^_]+)_/.exec(source || "")?.[1]?.toLowerCase();
  return TYPE_KEYS.includes(label) ? label : null;
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(getLanguage(), { year: "numeric", month: "short", day: "numeric" });
}

function section(titleKey, ...children) {
  const sec = el("section", "doc-report-section");
  sec.append(el("h3", "doc-report-heading", t(titleKey)), ...children);
  return sec;
}

function defList(rows) {
  const dl = el("dl", "doc-report-fields");
  for (const [label, value] of rows) {
    const row = el("div", "doc-report-field");
    row.append(el("dt", "", label), el("dd", "", value));
    dl.appendChild(row);
  }
  return dl;
}

function skeletonLines(widths) {
  const wrap = el("div", "doc-report-skeleton");
  for (const w of widths) {
    const line = el("div", "skeleton");
    line.style.width = w;
    wrap.appendChild(line);
  }
  return wrap;
}

/** Header: type badge, name, and date / pages / chunks; filled from the card at once. */
function renderHeader(modal, doc, report) {
  const type = report?.type || typeFromSource(doc.source);
  const header = modal.querySelector(".doc-report-header-text");
  header.replaceChildren();
  const top = el("div", "doc-report-kicker");
  if (type && TYPE_KEYS.includes(type)) top.appendChild(el("span", `doc-badge doc-badge-${type}`, t(`doc.${type}`)));
  top.appendChild(el("span", "doc-report-eyebrow", t("docReport.title")));
  const title = el("h2", "doc-report-title", doc.source);
  title.id = "docReportTitle";
  const meta = el("p", "doc-report-meta");
  const date = report?.date || /^(\d{4}-\d{2}-\d{2})_/.exec(doc.source)?.[1];
  const pages = report?.pages ?? doc.pages;
  meta.append(
    el("span", "", date ? formatDate(date) : t("docReport.noDate")),
    el("span", "", `${pages} page${pages === 1 ? "" : "s"}`),
    el("span", "", `${report?.chunks ?? doc.chunks} chunk${(report?.chunks ?? doc.chunks) === 1 ? "" : "s"}`)
  );
  const readWith = readerText(doc);
  if (readWith) {
    const badge = el("span", `reader-badge reader-${doc.reader}`, readWith);
    badge.title = readerTip(doc);
    meta.appendChild(badge);
  }
  header.append(top, title, meta);
}

function renderBody(body, doc, report, state, onRegenerate = null) {
  body.replaceChildren();
  if (state === "loading") {
    body.append(
      section("docReport.summary", skeletonLines(["96%", "88%", "62%"]), el("p", "doc-report-by", t("docReport.loading"))),
      section("docReport.keyFields", skeletonLines(["70%", "54%", "64%"]))
    );
    body.setAttribute("aria-busy", "true");
    return;
  }
  body.removeAttribute("aria-busy");

  // 1. Summary
  let summary;
  if (state === "guest") summary = el("p", "doc-report-note", t("docReport.guest"));
  else if (state === "error") summary = el("p", "doc-report-note", t("docReport.failed"));
  else summary = el("p", "doc-report-summary", report.summary);
  const summarySection = section("docReport.summary", summary);
  if (state === "ready") {
    // Who wrote the summary, and a way to make it again.
    const by = el("div", "doc-report-by");
    const byModel = report.generated_by && report.generated_by !== "rules";
    by.appendChild(
      el(
        "span",
        "",
        byModel
          ? t("docReport.byModel", { model: report.generated_by, date: formatDate(report.generated_at) })
          : t("docReport.byRules")
      )
    );
    if (onRegenerate) {
      const again = el("button", "doc-report-regen", t("docReport.regenerate"));
      again.type = "button";
      again.addEventListener("click", onRegenerate);
      by.appendChild(again);
    }
    summarySection.appendChild(by);
  }
  body.appendChild(summarySection);

  // 2. Key fields, always in the same groups and order
  if (state === "ready") {
    const fields = report.fields || [];
    if (!fields.length) {
      body.appendChild(section("docReport.keyFields", el("p", "doc-report-note", t("docReport.noFields"))));
    } else {
      const groups = el("div", "doc-report-groups");
      for (const group of ["parties", "amounts", "references"]) {
        const rows = fields
          .filter((f) => f.group === group)
          .map((f) => {
            const key = `docReport.field.${f.key}`;
            const label = t(key);
            return [label === key ? f.label : label, f.value];
          });
        if (!rows.length) continue;
        const box = el("div", `doc-report-group doc-report-group-${group}`);
        box.append(el("h4", "doc-report-group-title", t(`docReport.group.${group}`)), defList(rows));
        groups.appendChild(box);
      }
      body.appendChild(section("docReport.keyFields", groups));
    }
  }

  // 3. Source file
  const words = report?.words;
  const rows = [
    [t("docReport.original"), doc.original_name || report?.original_name || doc.source],
    [t("docReport.storedAs"), doc.source],
  ];
  const readWith = readerText(doc);
  if (readWith) rows.push([t("docReport.reader"), readWith]);
  if (report?.indexed_at) rows.push([t("docReport.indexed"), formatDate(report.indexed_at)]);
  if (words != null) {
    rows.push([t("docReport.size"), t("docReport.sizeValue", { pages: report.pages, chunks: report.chunks, words: words.toLocaleString() })]);
  }
  body.appendChild(section("docReport.source", defList(rows)));
}

async function openReport(doc, card) {
  if (reportOpen) return;
  const overlay = el("div", "doc-report-overlay");
  const modal = el("div", "doc-report");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "docReportTitle");

  const header = el("header", "doc-report-header");
  const closeBtn = el("button", "doc-report-close");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", t("docReport.close"));
  closeBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
  header.append(el("div", "doc-report-header-text"), closeBtn);
  const body = el("div", "doc-report-body");
  modal.append(header, body);
  overlay.appendChild(modal);

  renderHeader(modal, doc, null);
  renderBody(body, doc, null, isGuest() ? "guest" : "loading");

  const onKey = (e) => {
    if (e.key === "Escape") closeReport();
    if (e.key === "Tab") trapFocus(e, modal);
  };
  reportOpen = { overlay, modal, card, onKey };
  closeBtn.addEventListener("click", closeReport);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeReport();
  });
  document.addEventListener("keydown", onKey);

  document.body.appendChild(overlay);
  document.body.classList.add("doc-report-open");
  card.classList.add("is-zoom-source");
  closeBtn.focus({ preventScroll: true });
  zoomFromRect(modal, card.getBoundingClientRect(), { backdrop: overlay });

  if (!isGuest()) loadReport(doc, modal, body, false);
}

/** Fetch the report: cached on the server after the first time, `refresh` makes it again. */
async function loadReport(doc, modal, body, refresh) {
  renderBody(body, doc, null, "loading");
  try {
    const data = await api.get(
      `/documents/report?provider=${encodeURIComponent(currentProvider())}&source=${encodeURIComponent(doc.source)}` +
        (refresh ? "&refresh=true" : "")
    );
    if (reportOpen?.modal !== modal) return;
    renderHeader(modal, doc, data.report);
    renderBody(body, doc, data.report, "ready", () => loadReport(doc, modal, body, true));
  } catch (err) {
    if (reportOpen?.modal !== modal) return;
    renderBody(body, doc, null, "error");
    showToast(err.message || t("docReport.failed"), "error");
  }
}

function trapFocus(e, modal) {
  const items = [...modal.querySelectorAll("button, [href], [tabindex]:not([tabindex='-1'])")];
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

async function closeReport() {
  const open = reportOpen;
  if (!open || open.closing) return;
  open.closing = true;
  document.removeEventListener("keydown", open.onKey);
  const target = open.card.isConnected ? open.card.getBoundingClientRect() : null;
  await zoomFromRect(open.modal, target, { backdrop: open.overlay, reverse: true });
  open.overlay.remove();
  document.body.classList.remove("doc-report-open");
  open.card.classList.remove("is-zoom-source");
  if (open.card.isConnected) open.card.focus({ preventScroll: true });
  reportOpen = null;
}

// ---------------------------------------------------------------------------
// Rename / delete
// ---------------------------------------------------------------------------

/** Swap the card's title for an input; Enter or Save renames, Esc cancels. */
function startRename(source, nameEl, card) {
  if (blockIfGuest("Sign in to manage documents. You're viewing sample data as a guest.")) return;
  if (nameEl.querySelector("input")) return;

  const form = document.createElement("form");
  form.className = "library-rename";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "library-rename-input";
  input.value = source;
  input.maxLength = 150;
  input.setAttribute("aria-label", t("library.renameLabel", { name: source }));
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "btn btn-primary btn-sm";
  save.textContent = t("library.renameSave");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "btn btn-ghost btn-sm";
  cancel.textContent = t("library.renameCancel");
  const buttons = document.createElement("div");
  buttons.className = "library-rename-buttons";
  buttons.append(cancel, save);
  form.append(input, buttons);

  const close = () => {
    nameEl.textContent = source;
    card.classList.remove("is-renaming");
  };
  cancel.addEventListener("click", close);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const next = input.value.trim();
    if (!next || next === source) {
      close();
      return;
    }
    save.disabled = true;
    try {
      const res = await api.post(
        `/documents/${encodeURIComponent(currentProvider())}/${encodeURIComponent(source)}/rename`,
        { name: next },
      );
      showToast(t("library.renamed", { name: res.name }), "success");
      await renameDocumentLocally(source, res.name);
      await loadDocuments();
    } catch (err) {
      save.disabled = false;
      showToast(err.message || t("library.renameFailed"), "error");
    }
  });

  card.classList.add("is-renaming");
  nameEl.replaceChildren(form);
  input.focus();
  input.select();
}

async function deleteDocument(source, card) {
  if (blockIfGuest("Sign in to manage documents. You're viewing sample data as a guest.")) return;
  if (!window.confirm(`Delete "${source}" from the index? This removes all its chunks.`)) {
    return;
  }
  card.classList.add("removing");
  try {
    await api.del(`/documents/${encodeURIComponent(currentProvider())}/${encodeURIComponent(source)}`);
    showToast(`Deleted "${source}"`, "success");
    await loadDocuments();
  } catch (err) {
    card.classList.remove("removing");
    showToast(err.message || "Failed to delete document", "error");
  }
}

export async function loadDocuments() {
  // Guest preview: render the bundled sample documents, no backend call.
  if (isGuest()) {
    renderDocuments((getGuestData()?.documents) || []);
    return;
  }
  renderSkeleton();
  try {
    const data = await api.get(`/documents/details?provider=${encodeURIComponent(currentProvider())}`);
    renderDocuments(data.documents || []);
  } catch (err) {
    grid.replaceChildren();
    pager.classList.add("hidden");
    countEl.textContent = "0 documents";
    showToast(err.message || "Failed to load documents", "error");
  }
}

export function initLibrary() {
  const goToUpload = () => {
    if (blockIfGuest("Sign in to upload PDFs. You're viewing sample data as a guest.")) return;
    document.querySelector('.nav-link[data-view="rag"]')?.click();
    window.setTimeout(() => fileInput?.click(), 260);
  };
  uploadBtn.addEventListener("click", goToUpload);
  emptyUploadBtn.addEventListener("click", goToUpload);
  searchInput.addEventListener("input", () => {
    query = searchInput.value;
    page = 1;
    if (loaded) renderPage();
  });
  prevBtn.addEventListener("click", () => goToPage(page - 1));
  nextBtn.addEventListener("click", () => goToPage(page + 1));

  onProviderChange(() => {
    page = 1;
    if (loaded) loadDocuments();
  });
}

export function activateLibrary() {
  loaded = true;
  loadDocuments();
}

/** Wipe rendered documents + cached state on sign-out. */
export function clearLibrary() {
  if (reportOpen) closeReport();
  loaded = false;
  allDocs = [];
  page = 1;
  query = "";
  searchInput.value = "";
  noMatchEl.classList.add("hidden");
  grid.replaceChildren();
  pager.classList.add("hidden");
  countEl.textContent = "0 documents";
  emptyEl.classList.add("hidden");
}
