// Chat "#" commands and document-type helpers.
//
// Each command turns what the user typed into a prompt for the existing
// /query RAG endpoint. Nothing here talks to the network: the chat view
// (uploadRag.js) owns the calls, this module only describes the tools.

export const DOC_TYPES = ["quotation", "po", "invoice", "request", "sr1", "sr3", "signoff", "other"];

/** Columns of the Projects board, in order. Each is also a document type. */
export const PROJECT_STAGES = ["request", "sr1", "sr3", "signoff"];

/** Best-effort guess of a document's type from its file name. */
export function guessDocType(fileName = "") {
  const n = fileName.toLowerCase();
  if (/sign[\s_-]*off/.test(n)) return "signoff";
  if (/(^|[^a-z])sr[\s_-]?3([^0-9]|$)|software[\s_-]*review[\s_-]*3/.test(n)) return "sr3";
  if (/(^|[^a-z])sr[\s_-]?1([^0-9]|$)|software[\s_-]*review[\s_-]*1/.test(n)) return "sr1";
  if (/quot|(^|[^a-z])(qt|qtn)([^a-z]|$)/.test(n)) return "quotation";
  if (/(^|[^a-z])po([^a-z]|$)|purchase[\s_-]*order/.test(n)) return "po";
  if (/invoice|(^|[^a-z])inv([^a-z]|$)/.test(n)) return "invoice";
  if (/request/.test(n)) return "request";
  return "other";
}

/** Names follow `YYYY-MM-DD_Type_Subject-vN` (backend/naming.py). */
const TYPE_FROM_LABEL = {
  quotation: "quotation",
  po: "po",
  invoice: "invoice",
  request: "request",
  sr1: "sr1",
  sr3: "sr3",
  signoff: "signoff",
  other: "other",
};

/** Read date, type and subject out of an auto-generated document name. */
export function parseDocName(name = "") {
  const m = /^(\d{4}-\d{2}-\d{2})_([^_]+)_(.+?)(?:-v(\d+))?$/.exec(name.replace(/\.pdf$/i, ""));
  if (!m) return { date: null, type: guessDocType(name), subject: "", version: null };
  return {
    date: m[1],
    type: TYPE_FROM_LABEL[m[2].toLowerCase()] || guessDocType(name),
    subject: m[3],
    version: m[4] ? Number(m[4]) : null,
  };
}

const LANGUAGE_HINT = {
  en: "",
  "zh-TW": " Respond in Traditional Chinese.",
  "zh-CN": " Respond in Simplified Chinese.",
};

function languageHint(lang) {
  return LANGUAGE_HINT[lang] || "";
}

function docList(docs) {
  return docs.length ? ` Only use these documents: ${docs.join(", ")}.` : "";
}

export const PLAN_FIELDS = ["project_name", "client", "summary", "requirements", "risks", "next_steps"];

/**
 * The tools a user can call with "#name". `docTypes` narrows which selected
 * documents a tool reads (empty = all of them), `minDocs` is how many it
 * needs, and `suggest` says when the chat offers it as a chip. "ask" is the
 * plain question used when no tool is picked; it is not in the # menu.
 */
export const COMMANDS = [
  {
    id: "ask",
    icon: "?",
    intent: "qa",
    hidden: true,
    docTypes: [],
    build: ({ text, docs, lang }) => `${text}${docList(docs)}${languageHint(lang)}`,
  },
  {
    id: "summarize",
    icon: "≡",
    intent: "summarize",
    docTypes: [],
    report: true,
    suggest: (docs) => docs.length > 0,
    build: ({ text, docs, lang }) =>
      "Summarize the documents. Include parties, amounts and totals, dates and timeline, " +
      "scope or line items, and anything that needs attention." +
      (text ? ` Focus: ${text}.` : "") +
      docList(docs) +
      languageHint(lang),
  },
  {
    id: "bruh",
    icon: "☺",
    intent: "summarize",
    docTypes: [],
    build: ({ text, docs, lang }) =>
      "Explain what these documents are about like you are telling a friend who has never seen them. " +
      "Use plain everyday words, short sentences and no jargon; if you must use a term, say what it means. " +
      "Keep it short: a one-line gist, then 3-5 simple bullet points with the things that matter most " +
      "(who, what, how much, when). No tables and no headings." +
      (text ? ` The user especially wants to know: ${text}.` : "") +
      docList(docs) +
      languageHint(lang),
  },
  {
    id: "compare",
    icon: "⇄",
    intent: "compare",
    docTypes: [],
    minDocs: 2,
    suggest: (docs) => docs.length >= 2,
    build: ({ text, docs, lang, currency }) =>
      "Compare the documents side by side. For each document give: what it offers or covers, " +
      "pros, cons, price or cost, timeline or delivery, payment and other terms, and risks or exclusions. " +
      `Show amounts in ${currency} where the document allows. ` +
      "Then add a short markdown table of the key differences, and say clearly which option is the " +
      "better choice and why, in 2-4 bullet points." +
      (text ? ` Extra focus from the user: ${text}.` : "") +
      docList(docs) +
      languageHint(lang),
  },
  {
    id: "plan",
    icon: "☰",
    intent: "qa",
    docTypes: ["request"],
    project: true,
    suggest: (docs, types) => types.has("request"),
    build: ({ text, docs, lang }) =>
      "Read the project request form. Reply with ONLY one JSON object, no prose, using these keys: " +
      `${PLAN_FIELDS.join(", ")}. project_name and client are short strings. summary is 2-4 sentences ` +
      "on what the project is, who asked for it, the budget and the deadline. requirements, risks and " +
      "next_steps are arrays of short strings; next_steps are the concrete actions to take now to move " +
      "the project towards Software review 1 (UI design). Use null for anything not in the document." +
      (text ? ` Extra instruction: ${text}.` : "") +
      docList(docs) +
      (languageHint(lang) ? ` Write the string values in the user's language.${languageHint(lang)}` : ""),
  },
  {
    // Runs in the browser only: wipes the current chat, keeps the selected documents.
    id: "clear",
    icon: "⌫",
    local: true,
    docTypes: [],
  },
];

/** The tools shown in the # menu. */
export const MENU_COMMANDS = COMMANDS.filter((c) => !c.hidden);

export function findCommand(id) {
  return COMMANDS.find((c) => c.id === id) || null;
}

/** Split "#compare focus on price" into { command, text }. */
export function parseCommand(input) {
  const match = /^#([a-z]+)\b\s*/i.exec(input.trim());
  if (!match) return { command: null, text: input.trim() };
  const command = findCommand(match[1].toLowerCase());
  if (!command) return { command: null, text: input.trim() };
  return { command, text: input.trim().slice(match[0].length).trim() };
}

/** Pull the first JSON object out of an LLM answer, tolerating prose and code fences. */
export function parseJsonAnswer(answer) {
  if (!answer) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer);
  const body = fenced ? fenced[1] : answer;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
