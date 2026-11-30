// Chat "#" commands and document-type helpers.
//
// Document tools turn what the user typed into a prompt for the existing
// /query RAG endpoint. #task stays in the browser: the words after it become
// one JSON action (list, save, done, or drop), and the chat applies it on
// the Tasks board. Nothing here talks to the network.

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
    id: "task",
    icon: "☐",
    task: true,
    docTypes: [],
    minDocs: 0,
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

// ---------------------------------------------------------------------------
// Task-board actions. The chat matches ticket or title itself; this only
// fills the fixed fields from what the user typed.
// ---------------------------------------------------------------------------

const STATUS_PHRASES = [
  ["in review / blocked", "review"],
  ["in review", "review"],
  ["in progress", "in_progress"],
  ["to do", "todo"],
  ["to-dos", "todo"],
  ["to-do", "todo"],
  ["todos", "todo"],
  ["todo", "todo"],
  ["blocked", "review"],
  ["as done", "done"],
  ["待辦", "todo"],
  ["待办", "todo"],
  ["進行中", "in_progress"],
  ["进行中", "in_progress"],
  ["審核中", "review"],
  ["审核中", "review"],
  ["阻塞", "review"],
  ["已完成", "done"],
];

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY_ZH = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4,
  jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, days) {
  const next = startOfDay(date);
  next.setDate(next.getDate() + days);
  return next;
}

function toIso(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function parseIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (date.getMonth() !== Number(match[2]) - 1) return null;
  return date;
}

function upcomingWeekday(today, index, nextWeek) {
  const base = startOfDay(today);
  let delta = (index - base.getDay() + 7) % 7;
  if (nextWeek) delta += 7;
  return addDays(base, delta);
}

function monthDay(today, month, day, year) {
  const explicit = year != null && year !== "";
  const y = explicit ? Number(year) : today.getFullYear();
  const date = new Date(y, month, Number(day));
  if (date.getMonth() !== month || date.getDate() !== Number(day)) return null;
  if (!explicit && date < startOfDay(today)) date.setFullYear(y + 1);
  return date;
}

function wordShift(today, word) {
  const name = word.toLowerCase();
  if (name === "today" || name === "今天") return startOfDay(today);
  if (name === "tomorrow" || name === "明天") return addDays(today, 1);
  if (name === "yesterday" || name === "昨天" || name === "昨日") return addDays(today, -1);
  return null;
}

/** Index of `phrase` when it sits on its own, not glued inside a longer word. */
function findPhrase(text, phrase) {
  const lower = text.toLowerCase();
  const target = phrase.toLowerCase();
  let from = 0;
  while (from <= lower.length - target.length) {
    const idx = lower.indexOf(target, from);
    if (idx < 0) return -1;
    const before = idx === 0 || /[\s,.?？!！。]/.test(text[idx - 1]);
    const afterAt = idx + target.length;
    const after = afterAt >= text.length || /[\s,.?？!！。]/.test(text[afterAt]);
    if (before && after) return idx;
    from = idx + target.length;
  }
  return -1;
}

function cutOnce(text, phrase) {
  const idx = findPhrase(text, phrase);
  if (idx < 0) return null;
  return `${text.slice(0, idx)} ${text.slice(idx + phrase.length)}`.replace(/\s+/g, " ").trim();
}

function cutTicket(text) {
  const match = /\bTASK-(\d{1,6})\b/i.exec(text);
  if (!match) return { ticket: null, rest: text };
  return {
    ticket: `TASK-${String(Number(match[1])).padStart(3, "0")}`,
    rest: text.replace(match[0], " ").replace(/\s+/g, " ").trim(),
  };
}

function cutDescription(text) {
  const match = /(?:^|\s)(?:note|desc|description|備註|备注)\s*[:：]\s*(.+)$/i.exec(text);
  if (!match) return { description: null, rest: text };
  return { description: match[1].trim(), rest: text.slice(0, match.index).trim() };
}

function cutProject(text, projects) {
  const sorted = [...projects].filter((project) => project?.name).sort((a, b) => b.name.length - a.name.length);
  const lower = text.toLowerCase();
  for (const project of sorted) {
    const name = project.name.trim();
    const idx = lower.indexOf(name.toLowerCase());
    if (idx < 0) continue;
    const before = idx === 0 || !/[a-z0-9\u4e00-\u9fff]/i.test(text[idx - 1]);
    const afterAt = idx + name.length;
    const after = afterAt >= text.length || !/[a-z0-9\u4e00-\u9fff]/i.test(text[afterAt]);
    if (!before || !after) continue;
    return {
      project_name: name,
      ambiguous: false,
      rest: `${text.slice(0, idx)} ${text.slice(afterAt)}`.replace(/\s+/g, " ").trim(),
    };
  }
  const hinted = /\b(?:for|of|in|on)\s+([A-Za-z0-9][\w-]*)/i.exec(text);
  const skipHint = new Set(["this", "the", "current", "that", "same", "a", "an", "my", "our", "todo", "todos"]);
  if (hinted) {
    const token = hinted[1].toLowerCase();
    if (skipHint.has(token)) return { project_name: null, ambiguous: false, rest: text };
    const hits = projects.filter((project) => {
      return project.name.toLowerCase().split(/\s+/).some((word) => word === token || word.startsWith(token));
    });
    if (hits.length === 1) {
      return {
        project_name: hits[0].name,
        ambiguous: false,
        rest: text.replace(hinted[0], " ").replace(/\s+/g, " ").trim(),
      };
    }
    if (hits.length > 1) {
      return { project_name: null, ambiguous: true, rest: text.replace(hinted[0], " ").replace(/\s+/g, " ").trim() };
    }
  }
  return { project_name: null, ambiguous: false, rest: text };
}

function cutStatus(text) {
  for (const [phrase, status] of STATUS_PHRASES) {
    const rest = cutOnce(text, phrase);
    if (rest != null) return { status, rest };
  }
  if (/\sdone$/i.test(text)) return { status: "done", rest: text.replace(/\sdone$/i, "").trim() };
  return { status: null, rest: text };
}

function pullDates(text, today) {
  const patterns = [
    { re: /\b(start(?:ing)?|from)\s+(\d{4}-\d{2}-\d{2})\b/i, kind: "start", date: (m) => parseIso(m[2]) },
    { re: /\b(?:due|by|before|on)\s+(\d{4}-\d{2}-\d{2})\b/i, kind: "due", date: (m) => parseIso(m[1]) },
    { re: /\b(\d{4}-\d{2}-\d{2})\b/, kind: "due", date: (m) => parseIso(m[1]) },
    {
      re: /\b(?:due|by|before|on)\s+(today|tomorrow|yesterday|今天|明天|昨天|昨日)\b/i,
      kind: "due",
      date: (m) => wordShift(today, m[1]),
    },
    {
      re: /\b(?:due|by|before|on)\s+next\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i,
      kind: "due",
      date: (m) => upcomingWeekday(today, WEEKDAYS.indexOf(m[1].toLowerCase()), true),
    },
    {
      re: /\b(?:due|by|before|on)\s+(?:this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i,
      kind: "due",
      date: (m) => upcomingWeekday(today, WEEKDAYS.indexOf(m[1].toLowerCase()), false),
    },
    { re: /\b(?:due|by|before|on)\s+next\s+week\b/i, kind: "due", date: () => addDays(today, 7) },
    {
      re: /\b(?:due|by|before|on)\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:,?\s*(\d{4}))?\b/i,
      kind: "due",
      date: (m) => monthDay(today, MONTHS[m[1].toLowerCase()], m[2], m[3]),
    },
    {
      re: /(?:^|\s)((?:下週|下周|下星期)[日一二三四五六天])(?=\s|$)/,
      kind: "due",
      date: (m) => upcomingWeekday(today, WEEKDAY_ZH[m[1].slice(-1)], true),
    },
    {
      re: /(?:^|\s)((?:星期|週|周)[日一二三四五六天])(?=\s|$)/,
      kind: "due",
      date: (m) => upcomingWeekday(today, WEEKDAY_ZH[m[1].slice(-1)], false),
    },
    {
      re: /(?:^|\s)(今天|明天|昨天|昨日)(?=\s|$)/,
      kind: "due",
      date: (m) => wordShift(today, m[1]),
    },
    { re: /(?:^|\s)(下週|下周|下星期)(?=\s|$)/, kind: "due", date: () => addDays(today, 7) },
  ];

  let rest = text;
  let due = null;
  let start = null;
  for (let pass = 0; pass < 4; pass += 1) {
    let best = null;
    for (const pattern of patterns) {
      const match = pattern.re.exec(rest);
      if (!match) continue;
      const date = pattern.date(match, today);
      if (!date) continue;
      const candidate = { index: match.index, length: match[0].length, kind: pattern.kind, date, raw: match[0] };
      if (!best || candidate.index < best.index || (candidate.index === best.index && candidate.length > best.length)) {
        best = candidate;
      }
    }
    if (!best) break;
    if (best.kind === "start") start = start || toIso(best.date);
    else due = due || toIso(best.date);
    rest = `${rest.slice(0, best.index)} ${rest.slice(best.index + best.length)}`.replace(/\s+/g, " ").trim();
  }
  return { due_date: due, start_date: start, rest };
}

function cleanup(text) {
  return String(text || "")
    .replace(/\s+(by|due|before|for|on|to|and)$/i, "")
    .replace(/^(by|due|before|for|on|to|and)\s+/i, "")
    .replace(/\s+/g, " ")
    .replace(/^[,.:;\-]+|[,.:;\-]+$/g, "")
    .trim();
}

function blankAction(action) {
  return {
    action,
    title: null,
    ticket: null,
    status: null,
    due_date: null,
    start_date: null,
    description: null,
    project_name: null,
    project_ambiguous: false,
    overdue: false,
    due_within_days: null,
    query: null,
    project_from_context: false,
    project_unresolved: false,
  };
}

const THIS_PROJECT = [
  "current project",
  "this project",
  "that project",
  "same project",
  "the project",
  "這個專案",
  "这个项目",
  "此專案",
  "此项目",
  "該專案",
  "该项目",
];

/** "this project" means the project of the documents selected in the chat. */
function cutThisProject(text) {
  let rest = text;
  let found = false;
  for (const phrase of THIS_PROJECT) {
    const cut = cutOnce(rest, phrase);
    if (cut == null) continue;
    found = true;
    rest = cut;
  }
  return { found, rest };
}

function looseName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\.pdf$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The one project a document filter points at. A search such as "nimbus"
 * wins when it matches a single project; otherwise every selected file has
 * to belong to that same project.
 */
export function projectFromDocuments(names, projects, { query = "" } = {}) {
  const named = (projects || []).filter((project) => project?.name?.trim());
  if (!named.length) return null;
  const q = looseName(query);
  if (q.length >= 3) {
    const hits = named.filter((project) => {
      const label = looseName(project.name);
      return label.includes(q) || label.split(" ").some((word) => word.startsWith(q));
    });
    if (hits.length === 1) return hits[0].name.trim();
  }

  const files = (names || []).map((name) => String(name || "")).filter(Boolean);
  if (!files.length) return null;
  const sorted = [...named].sort((a, b) => b.name.length - a.name.length);
  const hits = [];
  for (const name of files) {
    const file = looseName(name);
    const subject = looseName(parseDocName(name).subject);
    const exact = sorted.find((project) => {
      const label = looseName(project.name);
      return Boolean(label) && (subject === label || file.includes(label));
    });
    const tokenHits = sorted.filter((project) => {
      const token = looseName(project.name).split(" ")[0];
      return token.length >= 4 && (file.includes(token) || subject.includes(token));
    });
    const hit = exact || (tokenHits.length === 1 ? tokenHits[0] : null);
    if (!hit) return null;
    hits.push(hit.name.trim());
  }
  return new Set(hits).size === 1 ? hits[0] : null;
}

const LIST_FILLER = new Set([
  "a", "an", "the", "we", "i", "our", "us", "have", "has", "had", "right", "now",
  "currently", "current", "and", "what", "whats", "are", "is", "their", "its",
  "status", "statuses", "state", "please", "tell", "me", "about", "any", "all",
  "there", "do", "does", "did", "of", "on", "in", "board", "task", "tasks",
  "them", "they", "which", "who", "that", "those", "these", "with", "for", "to",
  "be", "existing", "open", "got", "get", "my", "your", "due", "here",
]);

/** Drop question words so "what tasks do we have, and their status?" lists the board. */
function listQuery(text) {
  const words = String(text || "")
    .replace(/[?？!！。]/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/['’]/g, "").replace(/^[.,]+|[.,]+$/g, "").toLowerCase())
    .filter((word) => word && !LIST_FILLER.has(word));
  const joined = words
    .join(" ")
    .replace(/(?:現在|目前|有哪些|有什麼|有什么|他們的|他们的|狀態|状态|任務|任务|一下|我們|我们|手上|正在|哪些|什麼|什么|呢|嗎|吗)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return joined || null;
}

function readFocus(text, projects) {
  let rest = text;
  let overdue = false;
  let due_within_days = null;
  const overdueCut = cutOnce(rest, "overdue") ?? cutOnce(rest, "late") ?? cutOnce(rest, "逾期");
  if (overdueCut != null) {
    overdue = true;
    rest = overdueCut;
  }
  for (const phrase of ["this week", "這週", "这周", "本週", "本周", "本星期"]) {
    const cut = cutOnce(rest, phrase);
    if (cut != null) {
      due_within_days = 7;
      rest = cut;
      break;
    }
  }
  const status = cutStatus(rest);
  rest = status.rest;
  const pointed = cutThisProject(rest);
  rest = pointed.rest;
  const project = cutProject(rest, projects);
  return {
    status: status.status,
    project_name: project.project_name,
    project_ambiguous: project.ambiguous,
    project_from_context: pointed.found && !project.project_name,
    overdue,
    due_within_days,
    query: listQuery(project.rest),
  };
}

function looksLikeListQuestion(text) {
  const aboutBoard = /\b(tasks?|status(?:es)?|board|have|got|overdue|todos?|to-dos?)\b|任務|任务|狀態|状态|逾期|待辦|待办|in progress|this week|本週|本周|这周/i;
  if (/[?？]\s*$/.test(text) && aboutBoard.test(text)) return true;
  if (/^(?:what(?:'s|s| is| are)?|which|how many|有哪些|有什麼|有什么|現在有|现在有|目前)/i.test(text)) {
    return aboutBoard.test(text);
  }
  if (/(?:任務|任务).*(?:有哪些|狀態|状态|現在|现在)|(?:有哪些|現在有|现在有).*(?:任務|任务)/.test(text)) return true;
  const imperative = /^(?:please\s+)?(?:add|create|new|make|delete|drop|remove|trash|finish|complete|close|mark|set|move)\b/i;
  if (imperative.test(text)) return false;
  if (/^(?:any|all)\b/i.test(text) && /\b(tasks?|todos?|to-dos?|to do)\b|任務|任务|待辦|待办/.test(text)) return true;
  return /\b(tasks?|todos?|待辦|待办)\b/i.test(text) && cutThisProject(text).found;
}

/** The words after #task pick the action. Anything else is a create or update. */
function decideVerb(text) {
  const trimmed = text.trim();
  if (!trimmed) return { action: "list", rest: "" };

  const listLead = /^(?:please\s+)?(?:list|show|display)(?:\s+me)?(?:\s+(?:all|the))?(?:\s+tasks?)?\s*/i;
  const listZh = /^(?:列出|顯示|显示|看看)(?:一下|所有|全部|的)?(?:任務|任务)?\s*/;
  if (listLead.test(trimmed) || listZh.test(trimmed) || looksLikeListQuestion(trimmed)) {
    const rest = trimmed.replace(listLead, "").replace(listZh, "").trim();
    return { action: "list", rest };
  }

  const dropLead = /^(?:please\s+)?(?:delete|drop|remove|trash)(?:\s+the)?(?:\s+task)?\s*/i;
  const dropZh = /^(?:刪除|删除|移除|丟掉|丢掉)(?:這個|这个|任務|任务)?\s*/;
  for (const lead of [dropLead, dropZh]) {
    if (lead.test(trimmed)) return { action: "drop", rest: trimmed.replace(lead, "").trim() };
  }

  const marked = /^(?:please\s+)?(?:mark|set|move)\s+(?:the\s+)?(.+?)\s+(?:as\s+)?(?:done|complete|completed|finished)\s*$/i.exec(trimmed);
  if (marked) return { action: "done", rest: marked[1].trim() };
  const doneLead = /^(?:please\s+)?(?:finish|complete|close)(?:\s+the)?(?:\s+task)?\s*/i;
  const doneZh = /^(?:完成|標成完成|标为完成|标成完成|做完)(?:這個|这个|任務|任务)?\s*/;
  for (const lead of [doneLead, doneZh]) {
    if (lead.test(trimmed)) return { action: "done", rest: trimmed.replace(lead, "").trim() };
  }

  const saveLead = /^(?:please\s+)?(?:add|create|new|make)(?:\s+(?:a|the))?\s*(?:task\s+)?(?:to\s+|for\s+)?/i;
  const saveZh = /^(?:新增|建立|创建|加一個|加一个)(?:任務|任务)?\s*/;
  for (const lead of [saveLead, saveZh]) {
    if (lead.test(trimmed)) return { action: "save", rest: trimmed.replace(lead, "").trim() };
  }

  return { action: "save", rest: trimmed };
}

/**
 * One JSON action for #task. The sentence chooses list, save, done, or drop.
 * The chat matches `ticket` or `title` against the board and writes nothing
 * when that match is missing or ambiguous.
 */
export function parseTaskAction(_commandId, text, { projects = [], today = new Date(), contextProject = null } = {}) {
  const spoken = String(text || "").replace(/[，、]/g, " ").trim();
  const decided = decideVerb(spoken);
  if (decided.action === "list") {
    const focus = readFocus(decided.rest, projects);
    const fromContext = focus.project_from_context && !focus.project_name;
    return {
      ...blankAction("list"),
      ...focus,
      project_name: fromContext && contextProject ? contextProject : focus.project_name,
      project_unresolved: Boolean(fromContext && !contextProject),
    };
  }
  const action = decided.action;
  const raw = decided.rest;
  const described = cutDescription(raw);
  const ticketed = cutTicket(described.rest);
  const project = cutProject(ticketed.rest, projects);
  let rest = project.rest;
  let status = null;
  let due_date = null;
  let start_date = null;
  if (action === "save") {
    const dates = pullDates(rest, today);
    const marked = cutStatus(dates.rest);
    rest = marked.rest;
    status = marked.status;
    due_date = dates.due_date;
    start_date = dates.start_date;
  }
  const title = cleanup(rest) || null;
  return {
    ...blankAction(action),
    title,
    ticket: ticketed.ticket,
    status: action === "done" ? "done" : status,
    due_date,
    start_date,
    description: described.description,
    project_name: project.project_name,
    project_ambiguous: project.ambiguous,
  };
}
