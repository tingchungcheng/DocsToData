"""SQLite storage for the Tasks board (`data/tasks.db`).

English: One row per task, scoped to the signed-in user (`owner`). Guest mode
never calls this module; the browser keeps those tasks itself.
中文: 每筆任務一列，以登入使用者（`owner`）隔離。訪客模式不走這裡，任務只留在瀏覽器。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STATUSES = ("todo", "in_progress", "review", "done")
LABEL_COLORS = ("teal", "blue", "amber", "rose", "violet", "slate")

_LOCK = threading.Lock()
_PATH: Path | None = None
_CONN: sqlite3.Connection | None = None


def configure(path: str | Path) -> None:
    """Point the store at a database file and create the table if needed."""

    global _PATH, _CONN
    with _LOCK:
        if _CONN is not None:
            _CONN.close()
            _CONN = None
        _PATH = Path(path)
        _connect()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _connect() -> sqlite3.Connection:
    global _CONN
    if _PATH is None:
        raise RuntimeError("tasks store is not configured")
    if _CONN is None:
        _PATH.parent.mkdir(parents=True, exist_ok=True)
        _CONN = sqlite3.connect(_PATH, check_same_thread=False)
        _CONN.row_factory = sqlite3.Row
        _CONN.execute("PRAGMA journal_mode=WAL")
        _CONN.execute(
            """
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                owner TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                start_date TEXT,
                due_date TEXT,
                labels TEXT NOT NULL DEFAULT '[]',
                position INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        _CONN.execute("CREATE INDEX IF NOT EXISTS idx_tasks_owner_status ON tasks(owner, status, position)")
        _CONN.commit()
    return _CONN


def _check_date(value: Any) -> str | None:
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise ValueError("date must be YYYY-MM-DD")
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError("date must be YYYY-MM-DD") from exc
    return value


def _check_status(value: Any) -> str:
    if value not in STATUSES:
        raise ValueError(f"status must be one of: {', '.join(STATUSES)}")
    return value


def _check_title(value: Any) -> str:
    title = str(value or "").strip()
    if not title:
        raise ValueError("title is required")
    if len(title) > 200:
        raise ValueError("title is too long")
    return title


def _check_labels(value: Any) -> list[dict[str, str]]:
    if not isinstance(value, list) or len(value) > 12:
        raise ValueError("labels must be a list of at most 12")
    seen: set[str] = set()
    labels: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict):
            raise ValueError("each label needs a name and a color")
        name = str(item.get("name") or "").strip()
        color = item.get("color")
        if not name or len(name) > 32 or color not in LABEL_COLORS:
            raise ValueError("each label needs a name and a color")
        key = name.casefold()
        if key in seen:
            continue
        seen.add(key)
        labels.append({"name": name, "color": color})
    return labels


def _public(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"],
        "status": row["status"],
        "start_date": row["start_date"],
        "due_date": row["due_date"],
        "labels": json.loads(row["labels"] or "[]"),
        "order": row["position"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_tasks(owner: str) -> list[dict[str, Any]]:
    with _LOCK:
        conn = _connect()
        rows = conn.execute(
            "SELECT * FROM tasks WHERE owner = ? ORDER BY status, position, created_at",
            (owner,),
        ).fetchall()
    return [_public(row) for row in rows]


def create_task(owner: str, title: str, status: str = "todo") -> dict[str, Any]:
    title = _check_title(title)
    status = _check_status(status)
    now = _now()
    task_id = uuid.uuid4().hex
    with _LOCK:
        conn = _connect()
        position = conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM tasks WHERE owner = ? AND status = ?",
            (owner, status),
        ).fetchone()[0]
        conn.execute(
            """
            INSERT INTO tasks (id, owner, title, description, status, start_date, due_date, labels, position, created_at, updated_at)
            VALUES (?, ?, ?, '', ?, NULL, NULL, '[]', ?, ?, ?)
            """,
            (task_id, owner, title, status, position, now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return _public(row)


def _place(conn: sqlite3.Connection, owner: str, task_id: str, status: str, before_id: str | None) -> None:
    conn.execute("UPDATE tasks SET status = ? WHERE id = ? AND owner = ?", (status, task_id, owner))
    ids = [
        row["id"]
        for row in conn.execute(
            "SELECT id FROM tasks WHERE owner = ? AND status = ? AND id != ? ORDER BY position, created_at",
            (owner, status, task_id),
        )
    ]
    if before_id in ids:
        ids.insert(ids.index(before_id), task_id)
    else:
        ids.append(task_id)
    for index, item_id in enumerate(ids):
        conn.execute("UPDATE tasks SET position = ? WHERE id = ?", (index, item_id))


def update_task(owner: str, task_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    """Apply the keys present in `patch`. `before_id` (or a new status) reorders the card."""

    with _LOCK:
        conn = _connect()
        row = conn.execute("SELECT * FROM tasks WHERE id = ? AND owner = ?", (task_id, owner)).fetchone()
        if row is None:
            return None

        fields: dict[str, Any] = {}
        if "title" in patch:
            fields["title"] = _check_title(patch["title"])
        if "description" in patch:
            description = str(patch["description"] or "").strip()
            if len(description) > 4000:
                raise ValueError("description is too long")
            fields["description"] = description
        if "start_date" in patch:
            fields["start_date"] = _check_date(patch["start_date"])
        if "due_date" in patch:
            fields["due_date"] = _check_date(patch["due_date"])
        if "labels" in patch:
            fields["labels"] = json.dumps(_check_labels(patch["labels"]), ensure_ascii=False)
        if "status" in patch:
            fields["status"] = _check_status(patch["status"])

        status = fields.get("status", row["status"])
        reorder = "status" in patch or "before_id" in patch
        if reorder:
            before_id = patch.get("before_id")
            if before_id is not None and not isinstance(before_id, str):
                raise ValueError("before_id must be a task id")
            _place(conn, owner, task_id, status, before_id)
            fields.pop("status", None)

        if fields:
            fields["updated_at"] = _now()
            assignments = ", ".join(f"{key} = ?" for key in fields)
            conn.execute(
                f"UPDATE tasks SET {assignments} WHERE id = ? AND owner = ?",
                (*fields.values(), task_id, owner),
            )
        elif reorder:
            conn.execute(
                "UPDATE tasks SET updated_at = ? WHERE id = ? AND owner = ?",
                (_now(), task_id, owner),
            )
        conn.commit()
        updated = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return _public(updated)


def delete_task(owner: str, task_id: str) -> bool:
    with _LOCK:
        conn = _connect()
        cur = conn.execute("DELETE FROM tasks WHERE id = ? AND owner = ?", (task_id, owner))
        conn.commit()
        return cur.rowcount > 0
