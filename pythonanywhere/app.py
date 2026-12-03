import hmac
import json
import os
import re
import secrets
import sqlite3
import unicodedata
from datetime import timedelta
from pathlib import Path

from flask import Flask, abort, jsonify, redirect, render_template, request, session, url_for


DIACRITICS = re.compile(r"[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]")


def normalize_arabic_word(word):
    return DIACRITICS.sub("", unicodedata.normalize("NFC", word))


def is_arabic_character(character):
    return "ARABIC" in unicodedata.name(character, "")


def has_script(text, script):
    return any(script in unicodedata.name(character, "") for character in text)


def validate_entries(entries):
    if not isinstance(entries, dict):
        raise ValueError("המילון חייב להיות אובייקט JSON.")

    validated = {}
    normalized_words = set()
    for word, value in entries.items():
        if (
            not isinstance(word, str)
            or not word
            or any(character.isspace() for character in word)
            or not any(is_arabic_character(character) for character in word)
            or any(
                not (
                    unicodedata.category(character)[0] in ("L", "M")
                    or character == "\u0640"
                )
                for character in word
            )
        ):
            raise ValueError(f"מפתח לא תקין במילון: {word!r}. יש להזין מילה אחת בערבית.")

        normalized = normalize_arabic_word(word)
        if not normalized or normalized in normalized_words:
            raise ValueError(f"יש כמה ערכים לאותה מילה לאחר הסרת ניקוד: {word!r}.")
        normalized_words.add(normalized)

        if isinstance(value, str):
            transliteration = value.strip()
            if not transliteration or not has_script(transliteration, "HEBREW"):
                raise ValueError(f"התעתיק עבור {word!r} חייב להיות בעברית.")
            if has_script(transliteration, "ARABIC"):
                raise ValueError(f"התעתיק עבור {word!r} אינו יכול לכלול אותיות ערביות.")
            validated[word] = transliteration
            continue

        if not isinstance(value, dict) or set(value) - {
            "transliteration",
            "translation",
            "approved",
        }:
            raise ValueError(f"הערך עבור {word!r} אינו תקין.")

        transliteration = value.get("transliteration")
        translation = value.get("translation")
        approved = value.get("approved", True)
        if not isinstance(transliteration, str) or not transliteration.strip():
            raise ValueError(f"התעתיק עבור {word!r} חייב להיות טקסט בעברית.")
        if not has_script(transliteration, "HEBREW") or has_script(
            transliteration, "ARABIC"
        ):
            raise ValueError(f"התעתיק עבור {word!r} חייב להיות טקסט בעברית.")
        if not isinstance(translation, str):
            raise ValueError(f"התרגום עבור {word!r} חייב להיות טקסט.")
        if not isinstance(approved, bool):
            raise ValueError(f"מצב האישור עבור {word!r} אינו תקין.")
        if approved and not translation.strip():
            raise ValueError(f"נדרש תרגום בעברית עבור {word!r}.")
        if translation and (
            not has_script(translation, "HEBREW") or has_script(translation, "ARABIC")
        ):
            raise ValueError(f"התרגום עבור {word!r} חייב להיות בעברית.")

        validated[word] = {
            "transliteration": transliteration.strip(),
            "translation": translation.strip(),
            **({"approved": False} if approved is False else {}),
        }

    return validated


def create_app(test_config=None):
    app = Flask(__name__)
    app.config.from_mapping(
        SECRET_KEY=os.environ.get("DICTIONARY_WEB_SECRET"),
        API_TOKEN=os.environ.get("DICTIONARY_API_TOKEN"),
        ADMIN_PASSWORD=os.environ.get("DICTIONARY_ADMIN_PASSWORD"),
        MAX_CONTENT_LENGTH=2 * 1024 * 1024,
        DATABASE=os.environ.get(
            "DICTIONARY_DB_PATH",
            str(Path(__file__).resolve().parent / "data" / "dictionary.sqlite3"),
        ),
        SESSION_COOKIE_SECURE=True,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        PERMANENT_SESSION_LIFETIME=timedelta(hours=8),
    )
    if test_config:
        app.config.update(test_config)

    missing = [
        key
        for key in ("SECRET_KEY", "API_TOKEN", "ADMIN_PASSWORD")
        if not app.config.get(key)
    ]
    if missing:
        raise RuntimeError(
            "Missing required configuration: " + ", ".join(missing)
        )
    if (
        len(app.config["SECRET_KEY"]) < 32
        or len(app.config["API_TOKEN"]) < 32
        or len(app.config["ADMIN_PASSWORD"]) < 12
        or any(
            marker in value
            for value in (
                app.config["SECRET_KEY"],
                app.config["API_TOKEN"],
                app.config["ADMIN_PASSWORD"],
            )
            for marker in ("YOUR_USERNAME", "GENERATE_", "CHOOSE_")
        )
    ):
        raise RuntimeError(
            "Use unique secrets: the web secret and API token must be at least "
            "32 characters, and the admin password at least 12 characters."
        )

    def connect_database():
        database_path = Path(app.config["DATABASE"])
        database_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE IF NOT EXISTS dictionary_state "
            "(id INTEGER PRIMARY KEY CHECK (id = 1), "
            "revision INTEGER NOT NULL, entries TEXT NOT NULL)"
        )
        connection.execute(
            "INSERT OR IGNORE INTO dictionary_state (id, revision, entries) "
            "VALUES (1, 0, '{}')"
        )
        connection.commit()
        return connection

    def read_state(connection):
        row = connection.execute(
            "SELECT revision, entries FROM dictionary_state WHERE id = 1"
        ).fetchone()
        return {"revision": row["revision"], "entries": json.loads(row["entries"])}

    def write_state(entries, expected_revision):
        connection = connect_database()
        try:
            connection.execute("BEGIN IMMEDIATE")
            current = read_state(connection)
            if current["revision"] != expected_revision:
                connection.rollback()
                return current, False
            if current["entries"] == entries:
                connection.commit()
                return current, True
            revision = current["revision"] + 1
            connection.execute(
                "UPDATE dictionary_state SET revision = ?, entries = ? WHERE id = 1",
                (revision, json.dumps(entries, ensure_ascii=False, separators=(",", ":"))),
            )
            connection.commit()
            return {"revision": revision, "entries": entries}, True
        finally:
            connection.close()

    def api_authorized():
        header = request.headers.get("Authorization", "")
        scheme, separator, token = header.partition(" ")
        return (
            separator == " "
            and scheme.lower() == "bearer"
            and hmac.compare_digest(token, app.config["API_TOKEN"])
        )

    def browser_authorized(write=False):
        if session.get("authenticated") is not True:
            return False
        if not write:
            return True
        provided = request.headers.get(
            "X-CSRF-Token", request.form.get("csrf_token", "")
        )
        expected = session.get("csrf_token", "")
        return bool(expected) and hmac.compare_digest(provided, expected)

    def current_state():
        connection = connect_database()
        try:
            return read_state(connection)
        finally:
            connection.close()

    def update_response():
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify(error="נדרשת בקשת JSON תקינה."), 400
        expected_revision = body.get("expectedRevision")
        if (
            not isinstance(expected_revision, int)
            or isinstance(expected_revision, bool)
            or expected_revision < 0
        ):
            return jsonify(error="מספר הגרסה הצפוי אינו תקין."), 400
        try:
            entries = validate_entries(body.get("entries"))
        except ValueError as error:
            return jsonify(error=str(error)), 400

        state, updated = write_state(entries, expected_revision)
        if not updated:
            return jsonify(
                error="המילון השתנה במקביל. טען את הגרסה העדכנית ונסה שוב.",
                **state,
            ), 409
        return jsonify(state)

    @app.after_request
    def add_security_headers(response):
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "connect-src 'self'; form-action 'self'; base-uri 'none'; "
            "frame-ancestors 'none'; object-src 'none'"
        )
        return response

    @app.get("/")
    def home():
        if not session.get("authenticated"):
            return redirect(url_for("login"))
        return render_template(
            "dictionary.html", csrf_token=session.get("csrf_token", "")
        )

    @app.route("/login", methods=["GET", "POST"])
    def login():
        if request.method == "GET":
            session.setdefault("login_csrf_token", secrets.token_urlsafe(32))
            return render_template("login.html", csrf_token=session["login_csrf_token"])

        csrf = request.form.get("csrf_token", "")
        expected = session.get("login_csrf_token", "")
        if not expected or not hmac.compare_digest(csrf, expected):
            abort(400)
        password = request.form.get("password", "")
        if not hmac.compare_digest(password, app.config["ADMIN_PASSWORD"]):
            return render_template(
                "login.html",
                csrf_token=expected,
                error="סיסמה שגויה.",
            ), 401
        session.clear()
        session.permanent = True
        session["authenticated"] = True
        session["csrf_token"] = secrets.token_urlsafe(32)
        return redirect(url_for("home"))

    @app.post("/logout")
    def logout():
        if not browser_authorized(write=True):
            abort(403)
        session.clear()
        return redirect(url_for("login"))

    @app.get("/api/dictionary")
    def get_dictionary():
        if not api_authorized():
            return jsonify(error="נדרש מפתח API תקין."), 401
        return jsonify(current_state())

    @app.put("/api/dictionary")
    def put_dictionary():
        if not api_authorized():
            return jsonify(error="נדרש מפתח API תקין."), 401
        return update_response()

    @app.get("/api/browser/dictionary")
    def get_browser_dictionary():
        if not browser_authorized():
            return jsonify(error="יש להתחבר כדי לצפות במילון."), 401
        return jsonify(current_state())

    @app.put("/api/browser/dictionary")
    def put_browser_dictionary():
        if not browser_authorized(write=True):
            return jsonify(error="הבקשה אינה מאושרת או שפג תוקף האימות."), 403
        return update_response()

    return app
