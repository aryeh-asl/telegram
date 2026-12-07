import re
import tempfile
import unittest
from pathlib import Path
import sys


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import create_app


class DictionaryAppTest(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.app = create_app(
            {
                "TESTING": True,
                "SECRET_KEY": "test-secret-" * 4,
                "API_TOKEN": "test-token-" * 4,
                "ADMIN_PASSWORD": "test-password",
                "DATABASE": str(Path(self.temporary_directory.name) / "dictionary.sqlite3"),
                "SESSION_COOKIE_SECURE": False,
            }
        )
        self.client = self.app.test_client()

    def tearDown(self):
        self.temporary_directory.cleanup()

    def test_api_requires_token_and_uses_optimistic_revisions(self):
        self.assertEqual(self.client.get("/api/dictionary").status_code, 401)
        headers = {"Authorization": "Bearer " + "test-token-" * 4}
        response = self.client.get("/api/dictionary", headers=headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json, {"entries": {}, "revision": 0})

        payload = {
            "expectedRevision": 0,
            "entries": {
                "سفر": {
                    "transliteration": "סַפַר",
                    "translation": "נסיעה",
                }
            },
        }
        saved = self.client.put(
            "/api/dictionary", json=payload, headers=headers
        )
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json["revision"], 1)

        stale = self.client.put(
            "/api/dictionary", json=payload, headers=headers
        )
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json["revision"], 1)

    def test_api_rejects_duplicate_normalized_words(self):
        response = self.client.put(
            "/api/dictionary",
            headers={"Authorization": "Bearer " + "test-token-" * 4},
            json={
                "expectedRevision": 0,
                "entries": {
                    "سفر": {"transliteration": "סַפַר", "translation": "נסיעה"},
                    "سَفَر": {"transliteration": "סַפַר", "translation": "נסיעה"},
                },
            },
        )
        self.assertEqual(response.status_code, 400)

    def test_browser_requires_login_and_csrf_for_changes(self):
        self.assertEqual(self.client.get("/api/browser/dictionary").status_code, 401)
        login_page = self.client.get("/login").get_data(as_text=True)
        login_csrf = re.search(
            r'name="csrf_token" value="([^"]+)"', login_page
        ).group(1)
        login = self.client.post(
            "/login",
            data={"password": "test-password", "csrf_token": login_csrf},
        )
        self.assertEqual(login.status_code, 302)

        page = self.client.get("/").get_data(as_text=True)
        self.assertIn('id="dictionary-search"', page)
        self.assertIn('id="letter-tabs"', page)
        self.assertIn('aria-label="סינון לפי האות הראשונה"', page)
        csrf = re.search(r'<meta name="csrf-token" content="([^"]+)"', page).group(1)
        denied = self.client.put(
            "/api/browser/dictionary",
            json={"expectedRevision": 0, "entries": {}},
        )
        self.assertEqual(denied.status_code, 403)

        saved = self.client.put(
            "/api/browser/dictionary",
            headers={"X-CSRF-Token": csrf},
            json={
                "expectedRevision": 0,
                "entries": {
                    "سفر": {
                        "transliteration": "סַפַר",
                        "translation": "נסיעה",
                    }
                },
            },
        )
        self.assertEqual(saved.status_code, 200)

    def test_unapproved_entries_may_have_an_empty_translation(self):
        response = self.client.put(
            "/api/dictionary",
            headers={"Authorization": "Bearer " + "test-token-" * 4},
            json={
                "expectedRevision": 0,
                "entries": {
                    "سفر": {
                        "transliteration": "סַפַר",
                        "translation": "",
                        "approved": False,
                    }
                },
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json["entries"]["سفر"]["approved"])


if __name__ == "__main__":
    unittest.main()
