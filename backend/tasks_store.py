"""Tasks as JSON files under the local data folder.

English: A task with a project lives at data/projects/<id>/tasks/<id>.json.
         A task with no project lives at data/tasks/<id>.json. Ticket numbers
         are counted in data/tasks/_seq and are never reused. An older
         tasks.db is copied in once; the database file is left in place.
中文: 有專案的任務寫在 data/projects/<id>/tasks/<id>.json，沒有專案的寫在
      data/tasks/<id>.json。票號記在 data/tasks/_seq，刪除後不重用。舊的
      tasks.db 只匯入一次，資料庫檔案留在原處。
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

STATUSES = ("todo", "in_progress", "review", "done")
LABEL_COLORS = ("gray", "red", "orange", "yellow", "green", "teal", "blue", "purple")
_UNSET = object()
_SAFE = re.compile(r"[^A-Za-z0-9_-]+")

_lock = threading.Lock()
_root: Path | None = None
_index: dict[str, Path] = {}


def configure(path: str | Path) -> None:
    """Point the store at a data folder.

    A path ending in tasks.db uses that file's parent, so existing callers
    and tests keep passing data/tasks.db.
    """
    given = Path(path)
    root = given.parent if given.name.endswith(".db") else given
    with _lock:
        global _root
        _root = root
        _index.clear()
        (root / "tasks").mkdir(parents=True, exist_ok=True)
        (root / "projects").mkdir(parents=True, exist_ok=True)
        if given.suffix == ".db" and given.is_file():
            _import_sqlite(given)
        _reindex()


def _data_root() -> Path:
    if _root is None:
        raise RuntimeError("Task store is not configured.")
    return _root


def _safe(value: str) -> str:
    cleaned = _SAFE.sub("_", str(value)).strip("_")
    if not cleaned:
        raise ValueError("Invalid id.")
    return cleaned[:80]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _clean_text(value: object, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _check_date(value: object, field: str) -> str | None:
    if value is None or value == "":
        return None
    text = str(value).strip()
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError(f"{field} must be YYYY-MM-DD.") from exc
    return text


def _check_labels(value: object) -> list[dict[str, str]]:
    if not isinstance(value, list):
        raise ValueError("labels must be a list.")
    seen: set[str] = set()
    labels: list[dict[str, str]] = []
    for item in value[:12]:
        if not isinstance(item, dict):
            raise ValueError("Each label needs a name and a color.")
        name = _clean_text(item.get("name"), 24)
        color = str(item.get("color") or "gray")
        if color not in LABEL_COLORS:
            raise ValueError("Unknown label color.")
        if not name or name.casefold() in seen:
            continue
        seen.add(name.casefold())
        labels.append({"name": name, "color": color})
    return labels


def _check_project(patch: dict) -> tuple[str | None, str | None] | None:
    if "project_id" not in patch and "project_name" not in patch:
        return None
    project_id = _clean_text(patch.get("project_id"), 40) or None
    project_name = _clean_text(patch.get("project_name"), 80) or None
    if project_id and not project_name:
        raise ValueError("A project link needs a name.")
    if project_name and not project_id:
        raise ValueError("A project link needs an id.")
    return project_id, project_name


def _task_path(task: dict) -> Path:
    name = f"{_safe(task['id'])}.json"
    project_id = task.get("project_id")
    if project_id:
        return _data_root() / "projects" / _safe(project_id) / "tasks" / name
    return _data_root() / "tasks" / name


def _iter_files() -> list[Path]:
    root = _data_root()
    found: list[Path] = []
    tasks_dir = root / "tasks"
    if tasks_dir.is_dir():
        found.extend(p for p in tasks_dir.glob("*.json") if p.is_file())
    projects = root / "projects"
    if projects.is_dir():
        found.extend(p for p in projects.glob("*/tasks/*.json") if p.is_file())
    return found


def _read_file(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) and data.get("id") else None


def _reindex() -> None:
    _index.clear()
    for path in _iter_files():
        task = _read_file(path)
        if task:
            _index[str(task["id"])] = path


def _write(task: dict) -> None:
    path = _task_path(task)
    path.parent.mkdir(parents=True, exist_ok=True)
    blob = json.dumps(task, ensure_ascii=False, indent=2)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(blob, encoding="utf-8")
    temporary.replace(path)
    previous = _index.get(task["id"])
    if previous and previous != path and previous.is_file():
        previous.unlink()
    _index[task["id"]] = path


def _load(task_id: str) -> dict | None:
    path = _index.get(task_id)
    if path is None or not path.is_file():
        _reindex()
        path = _index.get(task_id)
    if path is None:
        return None
    return _read_file(path)


def _owned(owner: str) -> list[dict]:
    rows = []
    for task_id in list(_index):
        task = _load(task_id)
        if task and task.get("owner") == owner:
            rows.append(task)
    return rows


def _seq_path(owner: str) -> Path:
    return _data_root() / "tasks" / "_seq" / f"{_safe(owner)}.json"


def _issue_ticket(owner: str) -> str:
    path = _seq_path(owner)
    path.parent.mkdir(parents=True, exist_ok=True)
    next_n = 0
    if path.is_file():
        try:
            next_n = int(json.loads(path.read_text(encoding="utf-8")).get("next_n") or 0)
        except (OSError, json.JSONDecodeError, TypeError, ValueError):
            next_n = 0
    next_n += 1
    path.write_text(json.dumps({"next_n": next_n}), encoding="utf-8")
    return f"TASK-{next_n:03d}"


def _public(task: dict) -> dict:
    return {
        "id": task["id"],
        "ticket": task.get("ticket") or "",
        "title": task.get("title") or "",
        "description": task.get("description") or "",
        "status": task.get("status") or "todo",
        "start_date": task.get("start_date"),
        "due_date": task.get("due_date"),
        "labels": task.get("labels") or [],
        "project_id": task.get("project_id"),
        "project_name": task.get("project_name"),
        "order": task.get("order") or 0,
        "created_at": task.get("created_at"),
        "updated_at": task.get("updated_at"),
    }


def _import_sqlite(db_path: Path) -> None:
    """Copy an older tasks.db into the folders once."""
    marker = _data_root() / "tasks" / ".imported-from-sqlite"
    if marker.is_file():
        return
    try:
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        if "tasks" not in tables:
            conn.close()
            return
        columns = {row[1] for row in conn.execute("PRAGMA table_info(tasks)")}
        rows = [dict(row) for row in conn.execute("SELECT * FROM tasks")]
        seq_rows = []
        if "task_seq" in tables:
            seq_rows = [dict(row) for row in conn.execute("SELECT owner, next_n FROM task_seq")]
        conn.close()
    except sqlite3.Error:
        return

    per_owner: dict[str, int] = {}
    for row in rows:
        owner = str(row.get("owner") or "")
        ticket = row.get("ticket") if "ticket" in columns else None
        if not ticket:
            per_owner[owner] = per_owner.get(owner, 0) + 1
            ticket = f"TASK-{per_owner[owner]:03d}"
        else:
            number = _ticket_number(str(ticket))
            per_owner[owner] = max(per_owner.get(owner, 0), number)
        labels = row.get("labels") or "[]"
        if isinstance(labels, str):
            try:
                labels = json.loads(labels)
            except json.JSONDecodeError:
                labels = []
        task = {
            "id": row["id"],
            "owner": owner,
            "ticket": ticket,
            "title": row.get("title") or "",
            "description": row.get("description") or "",
            "status": row.get("status") or "todo",
            "start_date": row.get("start_date"),
            "due_date": row.get("due_date"),
            "labels": labels if isinstance(labels, list) else [],
            "project_id": row.get("project_id") if "project_id" in columns else None,
            "project_name": row.get("project_name") if "project_name" in columns else None,
            "order": row.get("position") or 0,
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        }
        if task["id"] not in _index:
            _write(task)

    known = {str(row["owner"]): int(row["next_n"]) for row in seq_rows}
    for owner, counted in per_owner.items():
        next_n = max(known.get(owner, 0), counted)
        path = _seq_path(owner)
        if path.is_file():
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"next_n": next_n}), encoding="utf-8")
    marker.write_text("ok\n", encoding="utf-8")


def _ticket_number(ticket: str) -> int:
    match = re.fullmatch(r"TASK-(\d+)", ticket or "")
    return int(match.group(1)) if match else 0


def list_tasks(owner: str) -> list[dict]:
    with _lock:
        rows = _owned(owner)
    rows.sort(key=lambda task: (task.get("status") or "", task.get("order") or 0, task.get("created_at") or ""))
    return [_public(task) for task in rows]


def create_task(owner: str, title: str, status: str = "todo") -> dict:
    clean_title = _clean_text(title, 140)
    if not clean_title:
        raise ValueError("A task needs a title.")
    if status not in STATUSES:
        raise ValueError("Unknown status.")
    with _lock:
        stamp = _now()
        task = {
            "id": uuid.uuid4().hex,
            "owner": owner,
            "ticket": _issue_ticket(owner),
            "title": clean_title,
            "description": "",
            "status": status,
            "start_date": None,
            "due_date": None,
            "labels": [],
            "project_id": None,
            "project_name": None,
            "order": _next_order(owner, status),
            "created_at": stamp,
            "updated_at": stamp,
        }
        _write(task)
    return _public(task)


def _next_order(owner: str, status: str) -> int:
    orders = [task.get("order") or 0 for task in _owned(owner) if task.get("status") == status]
    return (max(orders) + 1) if orders else 0


def update_task(owner: str, task_id: str, patch: dict) -> dict | None:
    with _lock:
        task = _load(task_id)
        if not task or task.get("owner") != owner:
            return None
        if "title" in patch:
            title = _clean_text(patch.get("title"), 140)
            if not title:
                raise ValueError("A task needs a title.")
            task["title"] = title
        if "description" in patch:
            task["description"] = _clean_text(patch.get("description"), 2000)
        if "start_date" in patch:
            task["start_date"] = _check_date(patch.get("start_date"), "start_date")
        if "due_date" in patch:
            task["due_date"] = _check_date(patch.get("due_date"), "due_date")
        if "labels" in patch:
            task["labels"] = _check_labels(patch.get("labels"))
        if "status" in patch and patch["status"] not in STATUSES:
            raise ValueError("Unknown status.")
        linked = _check_project(patch)
        if linked is not None:
            task["project_id"], task["project_name"] = linked
        old_status = task.get("status")
        new_status = patch.get("status", old_status)
        before_id = patch["before_id"] if "before_id" in patch else _UNSET
        if new_status != old_status or before_id is not _UNSET:
            _place(owner, task, new_status, None if before_id is _UNSET else before_id)
        task["updated_at"] = _now()
        _write(task)
        current = _load(task_id)
    return _public(current) if current else None


def _place(owner: str, task: dict, status: str, before_id: str | None) -> None:
    """Reorder one column and write every card whose order changed."""
    column = [row for row in _owned(owner) if row["id"] != task["id"] and row.get("status") == status]
    column.sort(key=lambda row: (row.get("order") or 0, row.get("created_at") or ""))
    insert_at = len(column)
    if before_id:
        for index, row in enumerate(column):
            if row["id"] == before_id:
                insert_at = index
                break
    task["status"] = status
    column.insert(insert_at, task)
    for index, row in enumerate(column):
        if row.get("order") != index or row["id"] == task["id"]:
            row["order"] = index
            if row["id"] != task["id"]:
                row["updated_at"] = _now()
                _write(row)
    task["order"] = insert_at


def delete_task(owner: str, task_id: str) -> bool:
    with _lock:
        task = _load(task_id)
        if not task or task.get("owner") != owner:
            return False
        path = _index.get(task_id)
        if path and path.is_file():
            path.unlink()
        _index.pop(task_id, None)
        _pack(owner, task.get("status") or "todo")
    return True


def _pack(owner: str, status: str) -> None:
    column = [row for row in _owned(owner) if row.get("status") == status]
    column.sort(key=lambda row: (row.get("order") or 0, row.get("created_at") or ""))
    for index, row in enumerate(column):
        if row.get("order") == index:
            continue
        row["order"] = index
        row["updated_at"] = _now()
        _write(row)


def release_project(owner: str, project_id: str) -> None:
    """Move a project's tasks back to data/tasks when its card is removed."""
    with _lock:
        for task in _owned(owner):
            if task.get("project_id") != project_id:
                continue
            task["project_id"] = None
            task["updated_at"] = _now()
            _write(task)


def attach_by_name(owner: str, cards: list[dict]) -> None:
    """Point a task at the one card that still has its project name.

    English: An older card id can linger on a task after the board rebuilt
    the card. The name is enough when only one card uses it.
    中文: 看板重建卡片後，任務上可能還留著舊的卡片 id。名稱只對到一張卡片時就改過去。
    """
    by_name: dict[str, list[str]] = {}
    live = set()
    for card in cards:
        name = card.get("name") or ""
        project_id = card.get("id") or ""
        if not name or not project_id:
            continue
        live.add(project_id)
        by_name.setdefault(name, []).append(project_id)
    with _lock:
        for task in _owned(owner):
            name = task.get("project_name") or ""
            matches = by_name.get(name) or []
            if len(matches) != 1 or task.get("project_id") in live:
                continue
            if task.get("project_id") == matches[0]:
                continue
            task["project_id"] = matches[0]
            task["updated_at"] = _now()
            _write(task)
