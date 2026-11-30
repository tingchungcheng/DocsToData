"""Pick a tool for one chat message.

English: The filtered PDFs come first. One short model call then chooses
the tool: a task-board action, or a document answer (question, summary, or
comparison). The board itself is still updated in the browser.
中文: 先看使用者篩選的 PDF，再用一次短的模型呼叫決定工具：任務看板的動作，
或是文件回答（提問、摘要、比較）。看板仍由瀏覽器更新。
"""

from __future__ import annotations

import json
import re

INTENTS = ("task", "qa", "summarize", "compare")
ACTIONS = ("list", "save", "done", "drop")
STATUSES = ("todo", "in_progress", "review", "done")

ROUTE_SYSTEM = """You choose one tool for a chat message. The user is looking at a set of filtered PDFs.

Tools:
- task: they want to list, add, update, finish, or delete a card on the task board
- qa: they ask something the PDFs can answer
- summarize: they want a summary of the PDFs
- compare: they want the PDFs compared

"this project", "the project", and "here" mean the open project named below, when there is one.

Reply with JSON only:
{"intent": "task" | "qa" | "summarize" | "compare", "action": null or {
  "action": "list" | "save" | "done" | "drop",
  "title": string or null,
  "ticket": string or null,
  "status": "todo" | "in_progress" | "review" | "done" | null,
  "project_name": string or null,
  "query": string or null,
  "overdue": false,
  "due_within_days": number or null,
  "due_date": "YYYY-MM-DD" or null,
  "start_date": "YYYY-MM-DD" or null,
  "description": string or null
}}

For qa, summarize, and compare, action is null.
For a task list, set status, project_name, overdue, or due_within_days when the sentence asks for them, and leave query null unless they name a specific card.
"""

_THIS_PROJECT = re.compile(
    r"\b(?:this|the|current|that|same)\s+project\b|這個專案|这个项目|此專案|此项目|該專案|该项目",
    re.IGNORECASE,
)


def build_route_prompt(
    message: str,
    *,
    documents: list[str] | None = None,
    search: str = "",
    open_project: str | None = None,
    projects: list[str] | None = None,
    tasks: list[dict] | None = None,
) -> str:
    """The user prompt: filtered files, then the board, then the sentence."""

    files = [str(name) for name in (documents or []) if str(name).strip()][:12]
    names = [str(name).strip() for name in (projects or []) if str(name).strip()][:20]
    cards = []
    for task in (tasks or [])[:40]:
        if not isinstance(task, dict):
            continue
        bits = [
            str(task.get("ticket") or "—"),
            str(task.get("status") or ""),
            str(task.get("project_name") or "—"),
            str(task.get("title") or ""),
        ]
        cards.append(" | ".join(bits))

    file_block = "\n".join(f"- {name}" for name in files) or "- (none)"
    project_block = ", ".join(names) or "(none)"
    task_block = "\n".join(f"- {line}" for line in cards) or "- (none)"
    search_line = f"PDF search: {search}\n" if search.strip() else ""
    open_line = open_project.strip() if open_project else "(none)"
    return (
        f"{search_line}"
        f"Filtered documents:\n{file_block}\n"
        f"Open project from those documents: {open_line}\n"
        f"Projects: {project_block}\n"
        f"Tasks:\n{task_block}\n"
        f"User message: {message.strip()}\n"
        "Return JSON with one intent."
    )


def _object(raw: str) -> dict | None:
    text = raw.strip()
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    body = fenced.group(1) if fenced else text
    start, end = body.find("{"), body.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        payload = json.loads(body[start : end + 1])
    except json.JSONDecodeError:
        return None
    return payload if isinstance(payload, dict) else None


def _text(value: object) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _match_project(name: str | None, projects: list[str]) -> tuple[str | None, bool]:
    """Return (canonical name, ambiguous)."""

    label = (name or "").strip().lower()
    if not label or label in {"this project", "the project", "current project", "that project", "same project"}:
        return None, False
    exact = [project for project in projects if project.lower() == label]
    if len(exact) == 1:
        return exact[0], False
    hits = [
        project
        for project in projects
        if label in project.lower() or any(word.startswith(label) for word in project.lower().split())
    ]
    if len(hits) == 1:
        return hits[0], False
    if len(hits) > 1:
        return None, True
    return None, False


def _status(value: object) -> str | None:
    text = (_text(value) or "").lower().replace("-", " ").replace("_", " ")
    aliases = {
        "todo": "todo",
        "to do": "todo",
        "in progress": "in_progress",
        "inprogress": "in_progress",
        "review": "review",
        "in review": "review",
        "blocked": "review",
        "done": "done",
    }
    if text.replace(" ", "") == "inprogress":
        return "in_progress"
    return aliases.get(text)


def parse_route(
    raw: str,
    *,
    message: str = "",
    open_project: str | None = None,
    projects: list[str] | None = None,
) -> dict | None:
    """Turn the model reply into `{intent, action}`. None when it is not JSON."""

    payload = _object(raw)
    if not payload:
        return None
    intent = str(payload.get("intent") or "").lower()
    aliases = {"question": "qa", "answer": "qa", "ask": "qa", "summary": "summarize", "tasks": "task"}
    intent = aliases.get(intent, intent)
    if intent not in INTENTS:
        return None
    if intent != "task":
        return {"intent": intent, "action": None}

    source = payload.get("action") if isinstance(payload.get("action"), dict) else payload
    names = [str(name).strip() for name in (projects or []) if str(name).strip()]
    project_name, ambiguous = _match_project(_text(source.get("project_name")), names)
    if not project_name and open_project and _THIS_PROJECT.search(message or ""):
        project_name = open_project
    action_name = str(source.get("action") or "list").lower()
    if action_name not in ACTIONS:
        action_name = "list"
    window = source.get("due_within_days")
    try:
        due_within_days = int(window) if window is not None and str(window).strip() != "" else None
    except (TypeError, ValueError):
        due_within_days = None
    return {
        "intent": "task",
        "action": {
            "action": action_name,
            "title": _text(source.get("title")),
            "ticket": _text(source.get("ticket")),
            "status": _status(source.get("status")),
            "project_name": project_name,
            "project_ambiguous": ambiguous,
            "project_unresolved": bool(not project_name and _THIS_PROJECT.search(message or "") and not open_project),
            "query": _text(source.get("query")),
            "overdue": bool(source.get("overdue")),
            "due_within_days": due_within_days,
            "due_date": _text(source.get("due_date")),
            "start_date": _text(source.get("start_date")),
            "description": _text(source.get("description")),
        },
    }
