import unittest

from rag.route_intent import build_route_prompt, parse_route


PROJECTS = ["Nimbus Portal", "Harbor Inventory"]


class RouteIntentTests(unittest.TestCase):
    def test_prompt_leads_with_the_filtered_files(self):
        prompt = build_route_prompt(
            "Any todo task of this project?",
            documents=["2026-01-12_Request_Nimbus-Portal-v1.pdf"],
            search="nimbus",
            open_project="Nimbus Portal",
            projects=PROJECTS,
            tasks=[{"ticket": "TASK-003", "status": "todo", "project_name": "Nimbus Portal", "title": "Login failure"}],
        )
        self.assertLess(prompt.index("Filtered documents"), prompt.index("User message"))
        self.assertIn("Nimbus Portal", prompt)
        self.assertIn("TASK-003", prompt)

    def test_task_list_uses_the_open_project(self):
        raw = '{"intent":"task","action":{"action":"list","status":"todo","project_name":null}}'
        parsed = parse_route(raw, message="Any todo task of this project?", open_project="Nimbus Portal", projects=PROJECTS)
        self.assertEqual(parsed["intent"], "task")
        self.assertEqual(parsed["action"]["action"], "list")
        self.assertEqual(parsed["action"]["status"], "todo")
        self.assertEqual(parsed["action"]["project_name"], "Nimbus Portal")
        self.assertIsNone(parsed["action"]["query"])

    def test_short_project_name_resolves(self):
        raw = '{"intent":"task","action":{"action":"list","status":"to do","project_name":"Nimbus"}}'
        parsed = parse_route(raw, message="todo tasks for nimbus", projects=PROJECTS)
        self.assertEqual(parsed["action"]["project_name"], "Nimbus Portal")
        self.assertEqual(parsed["action"]["status"], "todo")

    def test_question_is_not_a_task(self):
        raw = '```json\n{"intent":"qa","action":null}\n```'
        parsed = parse_route(raw, message="What is the total budget?", projects=PROJECTS)
        self.assertEqual(parsed["intent"], "qa")
        self.assertIsNone(parsed["action"])

    def test_prose_is_unusable(self):
        self.assertIsNone(parse_route("I think this is a question.", message="hello"))


if __name__ == "__main__":
    unittest.main()
