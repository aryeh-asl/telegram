import re
import tempfile
import unittest
from pathlib import Path
import sys


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import create_app


class AppTestBase(unittest.TestCase):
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

    def login(self, username, password, client=None):
        client = client or self.client
        page = client.get("/login").get_data(as_text=True)
        token = re.search(r'name="csrf_token" value="([^"]+)"', page).group(1)
        return client.post(
            "/login",
            data={"username": username, "password": password, "csrf_token": token},
        )

    def page_csrf(self, client=None):
        page = (client or self.client).get("/").get_data(as_text=True)
        return re.search(r'<meta name="csrf-token" content="([^"]+)"', page).group(1)

    def create_user(self, username, password, role):
        self.login("admin", "test-password")
        response = self.client.post(
            "/users",
            data={
                "username": username,
                "password": password,
                "role": role,
                "csrf_token": self.page_csrf(),
            },
        )
        self.client.post("/logout", data={"csrf_token": self.page_csrf()})
        return response

    def put_entries(self, csrf, client=None):
        return (client or self.client).put(
            "/api/browser/dictionary",
            headers={"X-CSRF-Token": csrf},
            json={
                "expectedRevision": 0,
                "entries": {"سفر": {"transliteration": "סַפַר", "translation": "נסיעה"}},
            },
        )



class UserManagementTest(AppTestBase):
    def test_viewer_can_read_but_not_change_the_dictionary(self):
        self.assertEqual(self.create_user("reader", "reader-password", "viewer").status_code, 302)
        self.assertEqual(self.login("reader", "reader-password").status_code, 302)

        page = self.client.get("/").get_data(as_text=True)
        self.assertIn('<meta name="can-edit" content="false">', page)
        self.assertIn("צפייה בלבד", page)
        self.assertNotIn("ניהול משתמשים", page)
        self.assertEqual(self.client.get("/api/browser/dictionary").status_code, 200)
        denied = self.put_entries(self.page_csrf())
        self.assertEqual(denied.status_code, 403)
        self.assertIn("צפייה בלבד", denied.json["error"])
        self.assertEqual(self.client.get("/users").status_code, 403)

    def test_editor_can_change_the_dictionary_but_not_manage_users(self):
        self.create_user("writer", "writer-password", "editor")
        self.login("writer", "writer-password")

        page = self.client.get("/").get_data(as_text=True)
        self.assertIn('<meta name="can-edit" content="true">', page)
        self.assertEqual(self.put_entries(self.page_csrf()).status_code, 200)
        self.assertEqual(self.client.get("/users").status_code, 403)
        created = self.client.post(
            "/users",
            data={"username": "other", "password": "other-password", "role": "admin",
                  "csrf_token": self.page_csrf()},
        )
        self.assertEqual(created.status_code, 403)

    def test_login_rejects_wrong_or_unknown_credentials(self):
        self.create_user("writer", "writer-password", "editor")
        self.assertEqual(self.login("writer", "wrong-password").status_code, 401)
        self.assertEqual(self.login("nobody", "writer-password").status_code, 401)
        self.assertEqual(self.login("admin", "writer-password").status_code, 401)
        self.assertEqual(self.client.get("/api/browser/dictionary").status_code, 401)
        # Usernames are case-insensitive.
        self.assertEqual(self.login("WRITER", "writer-password").status_code, 302)

    def test_user_validation(self):
        self.login("admin", "test-password")
        csrf = self.page_csrf()
        for data in (
            {"username": "admin", "password": "long-enough-1", "role": "viewer"},
            {"username": "ab", "password": "long-enough-1", "role": "viewer"},
            {"username": "has space", "password": "long-enough-1", "role": "viewer"},
            {"username": "short", "password": "short", "role": "viewer"},
            {"username": "badrole", "password": "long-enough-1", "role": "owner"},
        ):
            self.client.post("/users", data={**data, "csrf_token": csrf})
        page = self.client.get("/users").get_data(as_text=True)
        self.assertIn("משתמשים (0)", page)

        self.client.post("/users", data={"username": "dup", "password": "long-enough-1",
                                         "role": "viewer", "csrf_token": csrf})
        self.client.post("/users", data={"username": "DUP", "password": "long-enough-1",
                                         "role": "viewer", "csrf_token": csrf})
        page = self.client.get("/users").get_data(as_text=True)
        self.assertIn("משתמשים (1)", page)
        self.assertIn("כבר קיים", page)
        # Changes without the CSRF token are refused.
        self.assertEqual(
            self.client.post("/users", data={"username": "nocsrf", "password": "long-enough-1",
                                             "role": "viewer"}).status_code,
            403,
        )

    def test_role_changes_and_deletion_apply_to_existing_sessions(self):
        self.create_user("member", "member-password", "viewer")
        member = self.app.test_client()
        self.login("member", "member-password", member)
        self.assertEqual(self.put_entries(self.page_csrf(member), member).status_code, 403)

        self.login("admin", "test-password")
        user_id = int(re.search(r'/users/(\d+)/role', self.client.get("/users").get_data(as_text=True)).group(1))
        self.client.post(f"/users/{user_id}/role", data={"role": "editor", "csrf_token": self.page_csrf()})
        self.assertEqual(self.put_entries(self.page_csrf(member), member).status_code, 200)

        self.client.post(f"/users/{user_id}/delete", data={"csrf_token": self.page_csrf()})
        self.assertEqual(member.get("/api/browser/dictionary").status_code, 401)
        self.assertEqual(self.login("member", "member-password", member).status_code, 401)

    def test_password_reset_signs_out_other_sessions(self):
        self.create_user("member", "member-password", "editor")
        member = self.app.test_client()
        self.login("member", "member-password", member)

        self.login("admin", "test-password")
        user_id = int(re.search(r'/users/(\d+)/password', self.client.get("/users").get_data(as_text=True)).group(1))
        self.client.post(f"/users/{user_id}/password",
                         data={"password": "new-member-password", "csrf_token": self.page_csrf()})

        self.assertEqual(member.get("/api/browser/dictionary").status_code, 401)
        self.assertEqual(self.login("member", "member-password", member).status_code, 401)
        self.assertEqual(self.login("member", "new-member-password", member).status_code, 302)

    def test_users_change_their_own_password(self):
        self.create_user("member", "member-password", "viewer")
        self.login("member", "member-password")
        csrf = self.page_csrf()
        self.client.post("/account", data={"current_password": "wrong-password",
                                           "new_password": "changed-password", "csrf_token": csrf})
        self.assertIn("הסיסמה הנוכחית שגויה", self.client.get("/account").get_data(as_text=True))
        self.client.post("/account", data={"current_password": "member-password",
                                           "new_password": "changed-password", "csrf_token": csrf})
        # The session that changed the password stays signed in.
        self.assertEqual(self.client.get("/api/browser/dictionary").status_code, 200)
        self.assertEqual(self.login("member", "changed-password").status_code, 302)

    def test_admin_users_can_manage_users_but_not_demote_themselves(self):
        self.create_user("boss", "boss-password", "admin")
        self.login("boss", "boss-password")
        page = self.client.get("/users").get_data(as_text=True)
        own_id = int(re.search(r'/users/(\d+)/password', page).group(1))
        self.assertNotIn(f"/users/{own_id}/role", page)
        self.client.post(f"/users/{own_id}/role", data={"role": "viewer", "csrf_token": self.page_csrf()})
        self.client.post(f"/users/{own_id}/delete", data={"csrf_token": self.page_csrf()})
        page = self.client.get("/users").get_data(as_text=True)
        self.assertIn("אי אפשר לשנות", page)
        self.assertIn("boss", page)
        self.assertEqual(self.put_entries(self.page_csrf()).status_code, 200)



class DictionaryAppTest(AppTestBase):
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
            data={"username": "admin", "password": "test-password", "csrf_token": login_csrf},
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

    def put_api(self, entries, revision=0):
        return self.client.put(
            "/api/dictionary",
            headers={"Authorization": "Bearer " + "test-token-" * 4},
            json={"expectedRevision": revision, "entries": entries},
        )

    def test_accepts_phrases_of_up_to_eight_words(self):
        entry = {"transliteration": "קֻוַּאת אלאִחְתִלַאל", "translation": "צה״ל"}
        saved = self.put_api({"قوات الاحتلال": entry, "ا ب ت ث ج ح خ د": entry})
        self.assertEqual(saved.status_code, 200)
        self.assertIn("قوات الاحتلال", saved.json["entries"])

        for key in ("ا ب ت ث ج ح خ د ذ", " قوات", "قوات ", "قوات-الاحتلال", "قوات, الاحتلال"):
            response = self.put_api({key: entry}, revision=1)
            self.assertEqual(response.status_code, 400, key)
            self.assertIn("מילה או ביטוי", response.json["error"])

    def test_rejects_the_same_phrase_with_other_spacing_or_diacritics(self):
        entry = {"transliteration": "קֻוַּאת", "translation": "כוחות"}
        response = self.put_api({"قوات الاحتلال": entry, "قُوَّات  الاحتلال": entry})
        self.assertEqual(response.status_code, 400)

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


class DictionaryChangeReviewTest(AppTestBase):
    SAFAR = {"transliteration": "סַפַר", "translation": "נסיעה"}
    SAFAR_EDITED = {"transliteration": "סַפַר", "translation": "מסע"}
    BAYT = {"transliteration": "בֵּית", "translation": "בית"}

    def setUp(self):
        super().setUp()
        self.create_user("writer", "writer-password", "editor")
        self.writer = self.app.test_client()
        self.login("writer", "writer-password", self.writer)
        self.login("admin", "test-password")

    def save(self, client, entries):
        current = client.get("/api/browser/dictionary").json
        return client.put(
            "/api/browser/dictionary",
            headers={"X-CSRF-Token": self.page_csrf(client)},
            json={"expectedRevision": current["revision"], "entries": entries},
        )

    def pending_batch_ids(self):
        page = self.client.get("/changes").get_data(as_text=True)
        return re.findall(r'/changes/([0-9a-f]{32})/approve', page)

    def review(self, batch_id, action):
        return self.client.post(
            f"/changes/{batch_id}/{action}", data={"csrf_token": self.page_csrf()}
        )

    def test_admin_changes_are_logged_without_review(self):
        self.assertEqual(self.save(self.client, {"سفر": self.SAFAR}).status_code, 200)
        self.assertEqual(self.pending_batch_ids(), [])
        page = self.client.get("/changes").get_data(as_text=True)
        self.assertIn("נרשם ללא צורך באישור", page)
        self.assertIn("סַפַר", page)
        self.assertEqual(self.client.get("/api/browser/dictionary").json["pendingChanges"], {})

    def test_local_sync_changes_are_logged_without_review(self):
        headers = {"Authorization": "Bearer " + "test-token-" * 4}
        self.client.put("/api/dictionary", headers=headers,
                        json={"expectedRevision": 0, "entries": {"سفر": self.SAFAR}})
        self.assertEqual(self.pending_batch_ids(), [])
        self.assertIn("המחשב המקומי", self.client.get("/changes").get_data(as_text=True))
        # The local program's API response is unchanged.
        self.assertNotIn("pendingChanges", self.client.get("/api/dictionary", headers=headers).json)

    def test_editor_change_is_pending_shows_who_and_what_and_can_be_approved(self):
        self.save(self.client, {"سفر": self.SAFAR})
        saved = self.save(self.writer, {"سفر": self.SAFAR_EDITED, "بيت": self.BAYT})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json["pendingChanges"], {"بيت": ["writer"], "سفر": ["writer"]})
        self.assertEqual(
            self.writer.get("/api/browser/dictionary").json["pendingChanges"],
            {"بيت": ["writer"], "سفر": ["writer"]},
        )

        home = self.client.get("/").get_data(as_text=True)
        self.assertIn("שינויים לאישור (1)", home)
        page = self.client.get("/changes").get_data(as_text=True)
        self.assertIn("writer", page)
        self.assertIn("נערכה", page)
        self.assertIn("נוספה", page)
        self.assertIn("תרגום: נסיעה", page)
        self.assertIn("תרגום: מסע", page)

        [batch_id] = self.pending_batch_ids()
        self.assertEqual(self.review(batch_id, "approve").status_code, 302)
        self.assertEqual(self.pending_batch_ids(), [])
        state = self.client.get("/api/browser/dictionary").json
        self.assertEqual(state["pendingChanges"], {})
        self.assertEqual(state["entries"]["سفر"], self.SAFAR_EDITED)
        self.review(batch_id, "revert")
        self.assertIn("השינוי כבר טופל", self.client.get("/changes").get_data(as_text=True))

    def test_revert_restores_edited_added_and_deleted_words(self):
        self.save(self.client, {"سفر": self.SAFAR, "بيت": self.BAYT})
        self.save(self.writer, {"سفر": self.SAFAR_EDITED, "كتاب": {"transliteration": "כִּתַאבּ", "translation": "ספר"}})
        [batch_id] = self.pending_batch_ids()
        revision_before = self.client.get("/api/browser/dictionary").json["revision"]

        self.review(batch_id, "revert")

        state = self.client.get("/api/browser/dictionary").json
        self.assertEqual(state["entries"], {"سفر": self.SAFAR, "بيت": self.BAYT})
        self.assertEqual(state["revision"], revision_before + 1)
        self.assertEqual(state["pendingChanges"], {})
        self.assertIn("בוטל", self.client.get("/changes").get_data(as_text=True))

    def test_revert_refuses_when_the_word_changed_again(self):
        self.save(self.client, {"سفر": self.SAFAR})
        self.save(self.writer, {"سفر": self.SAFAR_EDITED})
        first, = self.pending_batch_ids()
        self.save(self.writer, {"سفر": {"transliteration": "סַפַר", "translation": "טיול"}})
        later = [batch for batch in self.pending_batch_ids() if batch != first][0]

        self.review(first, "revert")
        page = self.client.get("/changes").get_data(as_text=True)
        self.assertIn("השתנתה שוב", page)
        self.assertEqual(len(self.pending_batch_ids()), 2)

        self.review(later, "revert")
        self.review(first, "revert")
        self.assertEqual(self.client.get("/api/browser/dictionary").json["entries"], {"سفر": self.SAFAR})

    def test_only_admins_review_and_approve_all(self):
        self.save(self.writer, {"سفر": self.SAFAR})
        [batch_id] = self.pending_batch_ids()
        self.assertEqual(self.writer.get("/changes").status_code, 403)
        denied = self.writer.post(f"/changes/{batch_id}/approve",
                                  data={"csrf_token": self.page_csrf(self.writer)})
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(self.client.post(f"/changes/{batch_id}/approve").status_code, 403)

        self.save(self.writer, {"سفر": self.SAFAR, "بيت": self.BAYT})
        self.assertEqual(len(self.pending_batch_ids()), 2)
        self.client.post("/changes/approve-all", data={"csrf_token": self.page_csrf()})
        self.assertIn("אושרו 2 שינויים", self.client.get("/changes").get_data(as_text=True))
        self.assertEqual(self.pending_batch_ids(), [])


if __name__ == "__main__":
    unittest.main()
