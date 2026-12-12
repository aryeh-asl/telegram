import hmac
import json
import os
import re
import secrets
import sqlite3
import unicodedata
from datetime import timedelta
from pathlib import Path

from flask import (
    Flask,
    abort,
    flash,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.security import check_password_hash, generate_password_hash


DIACRITICS = re.compile(r"[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]")


# The built-in administrator signs in with DICTIONARY_ADMIN_PASSWORD; it is
# not stored in the database, so it can always recover access.
BUILTIN_ADMIN = "admin"
ROLES = ("viewer", "editor", "admin")
ROLE_RANK = {role: rank for rank, role in enumerate(ROLES)}
ROLE_LABELS = {
    "viewer": "צפייה בלבד",
    "editor": "צפייה ועריכה",
    "admin": "מנהל (עריכה וניהול משתמשים)",
}
USERNAME_PATTERN = re.compile(r"^[\w.-]{3,32}$")
MIN_PASSWORD_LENGTH = 10
# Compared against when a username does not exist, so a wrong username takes
# as long to reject as a wrong password.
UNKNOWN_USER_HASH = generate_password_hash(secrets.token_urlsafe(32))


def validate_username(username):
    if not isinstance(username, str) or not USERNAME_PATTERN.fullmatch(username):
        raise ValueError(
            "שם המשתמש חייב להכיל 3–32 תווים: אותיות, ספרות, נקודה, מקף או קו תחתון."
        )
    if username.casefold() == BUILTIN_ADMIN:
        raise ValueError(f'השם "{BUILTIN_ADMIN}" שמור למנהל המובנה.')
    return username


def validate_password(password):
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError(f"הסיסמה חייבת להכיל לפחות {MIN_PASSWORD_LENGTH} תווים.")
    return password


def validate_role(role):
    if role not in ROLES:
        raise ValueError("ההרשאה שנבחרה אינה תקינה.")
    return role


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
        connection.execute(
            "CREATE TABLE IF NOT EXISTS users ("
            "id INTEGER PRIMARY KEY, "
            "username TEXT NOT NULL UNIQUE COLLATE NOCASE, "
            "password_hash TEXT NOT NULL, "
            "role TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'admin')), "
            "created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
        )
        connection.commit()
        return connection

    def query_users(sql, parameters=(), write=False):
        connection = connect_database()
        try:
            cursor = connection.execute(sql, parameters)
            rows = cursor.fetchall()
            if write:
                connection.commit()
                return cursor.rowcount
            return rows
        finally:
            connection.close()

    def find_user(user_id=None, username=None):
        if user_id is not None:
            rows = query_users("SELECT * FROM users WHERE id = ?", (user_id,))
        else:
            rows = query_users("SELECT * FROM users WHERE username = ?", (username,))
        return rows[0] if rows else None

    def password_stamp(password_hash):
        # Stored in the session; changes when the password does, which signs
        # out every other session of that user.
        return password_hash[-16:]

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

    def current_user():
        if session.get("builtin_admin") is True:
            return {"id": None, "username": BUILTIN_ADMIN, "role": "admin", "builtin": True}
        user_id = session.get("user_id")
        if not isinstance(user_id, int):
            return None
        row = find_user(user_id=user_id)
        if not row or session.get("password_stamp") != password_stamp(row["password_hash"]):
            session.clear()
            return None
        return {"id": row["id"], "username": row["username"], "role": row["role"], "builtin": False}

    def csrf_valid():
        provided = request.headers.get(
            "X-CSRF-Token", request.form.get("csrf_token", "")
        )
        expected = session.get("csrf_token", "")
        return bool(expected) and hmac.compare_digest(provided, expected)

    def browser_user(role="viewer", write=False):
        user = current_user()
        if not user or ROLE_RANK[user["role"]] < ROLE_RANK[role]:
            return None
        if write and not csrf_valid():
            return None
        return user

    def page_context(user):
        return {
            "csrf_token": session.get("csrf_token", ""),
            "user": user,
            "role_label": ROLE_LABELS[user["role"]],
            "can_edit": ROLE_RANK[user["role"]] >= ROLE_RANK["editor"],
            "is_admin": user["role"] == "admin",
        }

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
        user = current_user()
        if not user:
            return redirect(url_for("login"))
        return render_template("dictionary.html", **page_context(user))

    @app.route("/login", methods=["GET", "POST"])
    def login():
        if request.method == "GET":
            session.setdefault("login_csrf_token", secrets.token_urlsafe(32))
            return render_template("login.html", csrf_token=session["login_csrf_token"])

        csrf = request.form.get("csrf_token", "")
        expected = session.get("login_csrf_token", "")
        if not expected or not hmac.compare_digest(csrf, expected):
            abort(400)
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        row = None
        if username.casefold() == BUILTIN_ADMIN:
            authenticated = hmac.compare_digest(
                password.encode("utf-8"), app.config["ADMIN_PASSWORD"].encode("utf-8")
            )
        else:
            row = find_user(username=username) if username else None
            authenticated = check_password_hash(
                row["password_hash"] if row else UNKNOWN_USER_HASH, password
            ) and row is not None
        if not authenticated:
            return render_template(
                "login.html",
                csrf_token=expected,
                username=username,
                error="שם משתמש או סיסמה שגויים.",
            ), 401
        session.clear()
        session.permanent = True
        if row is None:
            session["builtin_admin"] = True
        else:
            session["user_id"] = row["id"]
            session["password_stamp"] = password_stamp(row["password_hash"])
        session["csrf_token"] = secrets.token_urlsafe(32)
        return redirect(url_for("home"))

    @app.post("/logout")
    def logout():
        if not csrf_valid():
            abort(403)
        session.clear()
        return redirect(url_for("login"))

    @app.get("/users")
    def users_page():
        user = browser_user("admin")
        if not user:
            return redirect(url_for("login")) if not current_user() else abort(403)
        users = query_users(
            "SELECT id, username, role, created_at FROM users ORDER BY username COLLATE NOCASE"
        )
        return render_template(
            "users.html", users=users, roles=ROLES, role_labels=ROLE_LABELS,
            builtin_admin=BUILTIN_ADMIN, min_password_length=MIN_PASSWORD_LENGTH,
            **page_context(user),
        )

    def admin_action():
        user = browser_user("admin", write=True)
        if not user:
            abort(403)
        return user

    def target_user(user_id, admin):
        target = find_user(user_id=user_id)
        if not target:
            abort(404)
        if admin["id"] == target["id"]:
            flash("אי אפשר לשנות את ההרשאה של עצמך או למחוק את עצמך. השתמש בחשבון מנהל אחר.", "error")
            return None
        return target

    @app.post("/users")
    def create_user():
        admin_action()
        try:
            username = validate_username(request.form.get("username", "").strip())
            password = validate_password(request.form.get("password", ""))
            role = validate_role(request.form.get("role", ""))
        except ValueError as error:
            flash(str(error), "error")
            return redirect(url_for("users_page"))
        try:
            query_users(
                "INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)",
                (username, generate_password_hash(password), role),
                write=True,
            )
        except sqlite3.IntegrityError:
            flash(f'המשתמש "{username}" כבר קיים.', "error")
            return redirect(url_for("users_page"))
        flash(f'המשתמש "{username}" נוצר עם הרשאת {ROLE_LABELS[role]}.', "success")
        return redirect(url_for("users_page"))

    @app.post("/users/<int:user_id>/role")
    def change_user_role(user_id):
        target = target_user(user_id, admin_action())
        if target:
            try:
                role = validate_role(request.form.get("role", ""))
            except ValueError as error:
                flash(str(error), "error")
                return redirect(url_for("users_page"))
            query_users("UPDATE users SET role = ? WHERE id = ?", (role, user_id), write=True)
            flash(f'ההרשאה של "{target["username"]}" עודכנה ל{ROLE_LABELS[role]}.', "success")
        return redirect(url_for("users_page"))

    @app.post("/users/<int:user_id>/password")
    def reset_user_password(user_id):
        admin = admin_action()
        target = find_user(user_id=user_id)
        if not target:
            abort(404)
        try:
            password = validate_password(request.form.get("password", ""))
        except ValueError as error:
            flash(str(error), "error")
            return redirect(url_for("users_page"))
        password_hash = generate_password_hash(password)
        query_users(
            "UPDATE users SET password_hash = ? WHERE id = ?", (password_hash, user_id), write=True
        )
        if admin["id"] == user_id:
            session["password_stamp"] = password_stamp(password_hash)
        flash(f'הסיסמה של "{target["username"]}" הוחלפה. החיבורים הקיימים שלו נותקו.', "success")
        return redirect(url_for("users_page"))

    @app.post("/users/<int:user_id>/delete")
    def delete_user(user_id):
        target = target_user(user_id, admin_action())
        if target:
            query_users("DELETE FROM users WHERE id = ?", (user_id,), write=True)
            flash(f'המשתמש "{target["username"]}" נמחק.', "success")
        return redirect(url_for("users_page"))

    @app.route("/account", methods=["GET", "POST"])
    def account():
        user = current_user()
        if not user:
            return redirect(url_for("login"))
        if request.method == "POST":
            if not csrf_valid():
                abort(403)
            if user["builtin"]:
                abort(400)
            row = find_user(user_id=user["id"])
            if not check_password_hash(row["password_hash"], request.form.get("current_password", "")):
                flash("הסיסמה הנוכחית שגויה.", "error")
                return redirect(url_for("account"))
            try:
                password = validate_password(request.form.get("new_password", ""))
            except ValueError as error:
                flash(str(error), "error")
                return redirect(url_for("account"))
            password_hash = generate_password_hash(password)
            query_users(
                "UPDATE users SET password_hash = ? WHERE id = ?",
                (password_hash, user["id"]),
                write=True,
            )
            session["password_stamp"] = password_stamp(password_hash)
            flash("הסיסמה שלך הוחלפה.", "success")
            return redirect(url_for("account"))
        return render_template(
            "account.html", min_password_length=MIN_PASSWORD_LENGTH, **page_context(user)
        )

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
        if not browser_user():
            return jsonify(error="יש להתחבר כדי לצפות במילון."), 401
        return jsonify(current_state())

    @app.put("/api/browser/dictionary")
    def put_browser_dictionary():
        user = current_user()
        if user and ROLE_RANK[user["role"]] < ROLE_RANK["editor"]:
            return jsonify(error="להרשאה שלך יש צפייה בלבד. אין אפשרות לשנות את המילון."), 403
        if not browser_user("editor", write=True):
            return jsonify(error="הבקשה אינה מאושרת או שפג תוקף האימות."), 403
        return update_response()

    return app
