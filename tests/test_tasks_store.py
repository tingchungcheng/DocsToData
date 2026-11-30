"""Create, edit, move and delete tasks in a temporary SQLite file."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from backend import tasks_store


class TasksStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        tasks_store.configure(Path(self.tmp.name) / "tasks.db")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_create_edit_move_delete(self) -> None:
        first = tasks_store.create_task("ada", "Write the brief", status="todo")
        second = tasks_store.create_task("ada", "Review the draft", status="todo")
        self.assertEqual([first["title"], second["title"]], [t["title"] for t in tasks_store.list_tasks("ada")])

        edited = tasks_store.update_task(
            "ada",
            first["id"],
            {
                "title": "Write the brief today",
                "description": "Cover scope and dates.",
                "start_date": "2026-12-01",
                "due_date": "2026-12-05",
                "labels": [{"name": "Writing", "color": "teal"}, {"name": "Writing", "color": "blue"}],
            },
        )
        self.assertEqual(edited["title"], "Write the brief today")
        self.assertEqual(edited["description"], "Cover scope and dates.")
        self.assertEqual(edited["start_date"], "2026-12-01")
        self.assertEqual(edited["labels"], [{"name": "Writing", "color": "teal"}])

        moved = tasks_store.update_task("ada", first["id"], {"status": "review", "before_id": None})
        self.assertEqual(moved["status"], "review")
        self.assertEqual(moved["order"], 0)

        parked = tasks_store.create_task("ada", "Waiting on the client", status="review")
        reordered = tasks_store.update_task("ada", parked["id"], {"before_id": first["id"]})
        review = [t["title"] for t in tasks_store.list_tasks("ada") if t["status"] == "review"]
        self.assertEqual(review, ["Waiting on the client", "Write the brief today"])
        self.assertEqual(reordered["order"], 0)

        self.assertTrue(tasks_store.delete_task("ada", second["id"]))
        self.assertIsNone(tasks_store.update_task("ada", second["id"], {"title": "gone"}))
        self.assertFalse(tasks_store.delete_task("ada", second["id"]))
        left = tasks_store.list_tasks("ada")
        self.assertEqual({t["id"] for t in left}, {first["id"], parked["id"]})

    def test_tasks_stay_with_their_owner(self) -> None:
        mine = tasks_store.create_task("ada", "Mine")
        tasks_store.create_task("grace", "Not mine")
        self.assertEqual([t["id"] for t in tasks_store.list_tasks("ada")], [mine["id"]])
        self.assertIsNone(tasks_store.update_task("grace", mine["id"], {"title": "Stolen"}))
        self.assertFalse(tasks_store.delete_task("grace", mine["id"]))
        self.assertEqual(tasks_store.list_tasks("ada")[0]["title"], "Mine")

    def test_rejects_bad_input(self) -> None:
        task = tasks_store.create_task("ada", "Ok")
        with self.assertRaises(ValueError):
            tasks_store.create_task("ada", "   ")
        with self.assertRaises(ValueError):
            tasks_store.update_task("ada", task["id"], {"status": "later"})
        with self.assertRaises(ValueError):
            tasks_store.update_task("ada", task["id"], {"due_date": "05/12/2026"})
        with self.assertRaises(ValueError):
            tasks_store.update_task("ada", task["id"], {"labels": [{"name": "Rush", "color": "neon"}]})


if __name__ == "__main__":
    unittest.main()
