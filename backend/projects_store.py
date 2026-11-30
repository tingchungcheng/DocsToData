"""Project cards as folders under data/projects.

English: Each card is data/projects/<id>/project.json. Reports saved while
         that project is open go in its reports folder. Removing a card
         keeps the reports and moves its tasks back to data/tasks.
中文: 每張卡片是 data/projects/<id>/project.json。該專案開啟時存下的報告
      放在它的 reports 資料夾。移除卡片會留下報告，並把任務移回 data/tasks。
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path

from backend import tasks_store

STAGES = ("request", "sr1", "sr3", "signoff")
_ID = re.compile(r"^p_[a-z0-9]{6,40}$")
_lock = threading.Lock()
_root: Path | None = None


def configure(path: str | Path) -> None:
    """Use the same data folder as the task store."""
    given = Path(path)
    root = given.parent if given.name.endswith(".db") else given
    global _root
    _root = root
    (root / "projects").mkdir(parents=True, exist_ok=True)


def _data_root() -> Path:
    if _root is None:
        raise RuntimeError("Project store is not configured.")
    return _root


def _safe(project_id: str) -> str:
    if not _ID.fullmatch(project_id or ""):
        raise ValueError("Invalid project id.")
    return project_id


def _folder(project_id: str) -> Path:
    return _data_root() / "projects" / _safe(project_id)


def _read_card(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _clean_list(value: object, limit: int, item_limit: int) -> list[str]:
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for item in value[:limit]:
        text = " ".join(str(item or "").split())[:item_limit]
        if text and text not in out:
            out.append(text)
    return out


def _card_from_client(raw: object, owner: str) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("A project card must be an object.")
    project_id = str(raw.get("id") or "")
    _safe(project_id)
    name = " ".join(str(raw.get("name") or "").split())[:80]
    subject = " ".join(str(raw.get("subject") or "").split())[:80]
    if not name or not subject:
        raise ValueError("A project needs a name.")
    stage = str(raw.get("stage") or "request")
    if stage not in STAGES:
        stage = "request"
    try:
        order = int(raw.get("order") or 0)
    except (TypeError, ValueError):
        order = 0
    try:
        updated = int(raw.get("updatedAt") or 0)
    except (TypeError, ValueError):
        updated = 0
    return {
        "id": project_id,
        "owner": owner,
        "subject": subject,
        "name": name,
        "stage": stage,
        "order": order,
        "summary": " ".join(str(raw.get("summary") or "").split())[:4000],
        "nextSteps": _clean_list(raw.get("nextSteps"), 8, 160),
        "docs": _clean_list(raw.get("docs"), 100, 180),
        "seen": _clean_list(raw.get("seen"), 100, 180),
        "updatedAt": updated,
    }


def _public(card: dict) -> dict:
    return {key: value for key, value in card.items() if key != "owner"}


def _dismissed_path(owner: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9_-]+", "_", owner).strip("_") or "owner"
    return _data_root() / "projects" / "_dismissed" / f"{safe[:80]}.json"


def _read_dismissed(owner: str) -> list[str]:
    path = _dismissed_path(owner)
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    if not isinstance(data, list):
        return []
    return _clean_list(data, 400, 80)


def list_state(owner: str) -> dict:
    with _lock:
        cards = []
        projects = _data_root() / "projects"
        if projects.is_dir():
            for path in projects.glob("*/project.json"):
                card = _read_card(path)
                if not card or card.get("owner") != owner or card.get("hidden"):
                    continue
                cards.append(_public(card))
        dismissed = _read_dismissed(owner)
    cards.sort(key=lambda card: (card.get("order") or 0, card.get("name") or ""))
    return {"cards": cards, "dismissed": dismissed}


def save_state(owner: str, cards: object, dismissed: object) -> dict:
    if not isinstance(cards, list):
        raise ValueError("cards must be a list.")
    if len(cards) > 200:
        raise ValueError("Too many projects.")
    cleaned = [_card_from_client(card, owner) for card in cards]
    ids = [card["id"] for card in cleaned]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate project.")
    hidden_subjects = _clean_list(dismissed, 400, 80)
    with _lock:
        previous = []
        projects = _data_root() / "projects"
        for path in projects.glob("*/project.json"):
            card = _read_card(path)
            if card and card.get("owner") == owner and not card.get("hidden"):
                previous.append(str(card.get("id")))
        removed = [project_id for project_id in previous if project_id not in ids]
        for card in cleaned:
            folder = _folder(card["id"])
            folder.mkdir(parents=True, exist_ok=True)
            (folder / "tasks").mkdir(exist_ok=True)
            (folder / "reports").mkdir(exist_ok=True)
            blob = json.dumps(card, ensure_ascii=False, indent=2)
            target = folder / "project.json"
            temporary = target.with_suffix(".tmp")
            temporary.write_text(blob, encoding="utf-8")
            temporary.replace(target)
        for project_id in removed:
            _hide_project(owner, project_id)
        path = _dismissed_path(owner)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(hidden_subjects, ensure_ascii=False, indent=2), encoding="utf-8")
    for project_id in removed:
        tasks_store.release_project(owner, project_id)
    tasks_store.attach_by_name(owner, [{"id": card["id"], "name": card["name"]} for card in cleaned])
    return list_state(owner)


def _hide_project(owner: str, project_id: str) -> None:
    """Keep the folder when it still holds reports. Drop the board card."""
    folder = _folder(project_id)
    card_path = folder / "project.json"
    card = _read_card(card_path) or {"id": project_id, "owner": owner}
    reports = folder / "reports"
    has_reports = reports.is_dir() and any(reports.glob("*"))
    if has_reports:
        card["hidden"] = True
        card["owner"] = owner
        card_path.write_text(json.dumps(card, ensure_ascii=False, indent=2), encoding="utf-8")
        return
    if card_path.is_file():
        card_path.unlink()


def save_report(owner: str, project_id: str, filename: str, content: str) -> Path | None:
    """Write a report into the project's reports folder. None if it is not theirs."""
    try:
        folder = _folder(project_id)
    except ValueError:
        return None
    card = _read_card(folder / "project.json")
    if not card or card.get("owner") != owner:
        return None
    reports = folder / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    return _write_new(reports, filename, content)


def _write_new(folder: Path, filename: str, content: str) -> Path:
    from backend.workspace import save_file

    return save_file(folder.resolve(), "", filename, content)


def list_reports(owner: str) -> list[dict]:
    """Recent report files for this user's projects, newest first."""
    found: list[dict] = []
    projects = _data_root() / "projects"
    if not projects.is_dir():
        return found
    for card_path in projects.glob("*/project.json"):
        card = _read_card(card_path)
        if not card or card.get("owner") != owner:
            continue
        reports = card_path.parent / "reports"
        if not reports.is_dir():
            continue
        for path in reports.rglob("*"):
            if not path.is_file() or path.name.startswith("."):
                continue
            stat = path.stat()
            relative = path.relative_to(_data_root()).as_posix()
            found.append({"path": relative, "size": stat.st_size, "modified": stat.st_mtime})
    found.sort(key=lambda item: item["modified"], reverse=True)
    return found[:50]
