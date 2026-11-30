"""Project cards, reports, and tasks share the data folder."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from backend import projects_store, tasks_store


class ProjectsStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name) / "tasks.db"
        tasks_store.configure(root)
        projects_store.configure(root)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _card(self, project_id: str, name: str) -> dict:
        return {
            "id": project_id,
            "subject": name.lower(),
            "name": name,
            "stage": "request",
            "order": 0,
            "summary": "",
            "nextSteps": [],
            "docs": [],
            "seen": [],
            "updatedAt": 1,
        }

    def test_cards_round_trip_and_a_removed_card_keeps_its_report(self) -> None:
        saved = projects_store.save_state("ada", [self._card("p_nimbus1", "Nimbus Portal")], ["old subject"])
        self.assertEqual(saved["cards"][0]["name"], "Nimbus Portal")
        self.assertEqual(saved["dismissed"], ["old subject"])

        task = tasks_store.create_task("ada", "Login failure")
        tasks_store.update_task("ada", task["id"], {"project_id": "p_nimbus1", "project_name": "Nimbus Portal"})
        report = projects_store.save_report("ada", "p_nimbus1", "plan.md", "# Plan\n")
        self.assertIsNotNone(report)

        emptied = projects_store.save_state("ada", [], ["old subject", "nimbus portal"])
        self.assertEqual(emptied["cards"], [])
        self.assertTrue(report.is_file())
        moved = tasks_store.list_tasks("ada")[0]
        self.assertIsNone(moved["project_id"])
        self.assertEqual(moved["project_name"], "Nimbus Portal")
        self.assertTrue((Path(self.tmp.name) / "tasks" / f"{task['id']}.json").is_file())

        listed = projects_store.list_reports("ada")
        self.assertEqual(listed[0]["path"], f"projects/p_nimbus1/reports/plan.md")

    def test_someone_else_cannot_save_into_the_folder(self) -> None:
        projects_store.save_state("ada", [self._card("p_nimbus1", "Nimbus Portal")], [])
        self.assertIsNone(projects_store.save_report("grace", "p_nimbus1", "notes.md", "nope"))

    def test_a_task_follows_the_card_when_its_old_id_is_gone(self) -> None:
        task = tasks_store.create_task("ada", "Login failure")
        tasks_store.update_task("ada", task["id"], {"project_id": "p_oldnimb", "project_name": "Nimbus Portal"})
        projects_store.save_state("ada", [self._card("p_nimbus1", "Nimbus Portal")], [])
        moved = tasks_store.list_tasks("ada")[0]
        self.assertEqual(moved["project_id"], "p_nimbus1")
        self.assertTrue((Path(self.tmp.name) / "projects" / "p_nimbus1" / "tasks" / f"{task['id']}.json").is_file())
