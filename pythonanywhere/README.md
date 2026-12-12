# PythonAnywhere shared dictionary

This service stores only the Arabic-Hebrew dictionary. Telegram credentials,
sessions, message queues, and forwarding remain on the local Windows computer.
The SQLite database is private to the PythonAnywhere account; the browser UI
requires an administrator password, and the local agent uses a separate API
token over HTTPS.

## Deploy

1. Create a PythonAnywhere account and a manual web app using Python 3.11 or
   newer. The public URL will be `https://YOUR_USERNAME.pythonanywhere.com`.
2. Upload or clone this repository into your home directory. The service files
   are in `pythonanywhere/`.
3. In a PythonAnywhere Bash console, create a virtual environment and install
   the service dependency:

   ```sh
   python3.11 -m venv ~/venvs/telegram-dictionary
   ~/venvs/telegram-dictionary/bin/pip install -r ~/telegram/pythonanywhere/requirements.txt
   mkdir -p ~/telegram-data
   ```

   If you use another checkout directory, update the paths accordingly. Select
   `~/venvs/telegram-dictionary` as the virtualenv in the PythonAnywhere Web tab.
4. Edit the WSGI configuration file shown in the Web tab. Add the following,
   replacing `YOUR_USERNAME` and the three generated secret values. Generate a
   different random value for each secret with
   `python3.11 -c "import secrets; print(secrets.token_urlsafe(32))"`.

   ```python
   import os
   import sys

   project_home = "/home/YOUR_USERNAME/telegram"
   sys.path.insert(0, os.path.join(project_home, "pythonanywhere"))

   os.environ["DICTIONARY_DB_PATH"] = "/home/YOUR_USERNAME/telegram-data/dictionary.sqlite3"
   os.environ["DICTIONARY_API_TOKEN"] = "GENERATE_A_LONG_RANDOM_API_TOKEN"
   os.environ["DICTIONARY_ADMIN_PASSWORD"] = "CHOOSE_A_LONG_PRIVATE_PASSWORD"
   os.environ["DICTIONARY_WEB_SECRET"] = "GENERATE_A_DIFFERENT_RANDOM_SECRET"

   from wsgi import application
   ```

   Keep these values private. Do not put them in GitHub or share them in chat.
5. Reload the web app in the PythonAnywhere Web tab. Open
   `https://YOUR_USERNAME.pythonanywhere.com/` and sign in with the administrator
   password. The API itself is not publicly readable without its bearer token.
6. On the local Windows computer, add these values to the ignored `.env` file:

   ```dotenv
   DICTIONARY_API_URL=https://YOUR_USERNAME.pythonanywhere.com
   DICTIONARY_API_TOKEN=THE_SAME_RANDOM_API_TOKEN
   DICTIONARY_SYNC_INTERVAL_MS=30000
   ```

7. Restart the Telegram service. If the cloud database is empty, the local
   dictionary is uploaded on the first successful connection. If it already
   contains entries, the first sync merges both copies, keeping entries that
   exist on only one side. Words that exist in both copies with different
   values wait for your approval (see below). The local manager reports whether
   the dictionary is synced, pending, waiting for approval, or temporarily
   offline.

## Users and permissions

Sign in with a username and password. Each user has one permission level:

- **View only** (`viewer`): search and browse the dictionary; cannot change it.
- **View and edit** (`editor`): also add, edit, approve, and delete words.
- **Administrator** (`admin`): everything above, plus managing users.

The built-in administrator always exists: username `admin` with the
`DICTIONARY_ADMIN_PASSWORD` from the WSGI file. It is not stored in the
database, so it can always get back in. Use it to open **Users** (ניהול
משתמשים) and add the other users with an initial password of at least 10
characters. Users can change their own password from the dictionary page.

Permission changes and deleted users take effect immediately, also in
browsers that are already signed in. Resetting a user's password signs out
their other sessions. An administrator cannot demote or delete their own
account; use another administrator or the built-in `admin`.

User passwords are stored as salted hashes in the same SQLite database as the
dictionary. The local Windows program still uses the separate API token and is
not affected by users.

To update an existing site: pull the repository in a PythonAnywhere Bash
console, then click **Reload** in the Web tab. The users table is created
automatically on the first request.

## Reviewing changes

Every change to the dictionary is recorded with who made it, when, and the
word's value before and after.

- Changes by **view and edit** users take effect immediately but wait for an
  administrator. Until then the word is highlighted green in the dictionary
  (administrators also see who edited it), and **Changes to approve**
  (שינויים לאישור) on the dictionary page shows how many are waiting.
- On that page an administrator can **approve** a change or **revert** it,
  which puts the word back as it was (a deleted word is restored, an added
  word is removed). Words saved together, such as a rename, are approved or
  reverted together.
- A revert is refused if the word changed again afterwards; handle the later
  change first, or edit the word by hand.
- Changes by administrators and by the local computer's sync are recorded in
  the history without needing approval.
- Reverts reach the local computer through the normal sync.

## Synchronization behavior

- The cloud database is the shared source; the local JSON remains available for
  translation when the network is down.
- Local and remote changes to different words are merged automatically.
- If both copies change the same word differently (including a deletion on one
  side and an edit on the other), synchronization pauses and the local manager
  page lists those words with both versions. Choose the computer's or the
  cloud's version for each word, or for all of them at once; the chosen version
  is saved on both sides. A choice is ignored if either version changes again
  before it is applied, and the word is shown again with the new values.
- A remote browser edit that races with another remote edit receives a conflict
  notice and reloads the newest revision before another attempt.
- The sync-state JSON and SQLite database are local runtime data and are
  intentionally ignored by Git. Back up the dictionary through the authenticated
  browser page or the repository's dictionary JSON, not by committing database
  files or credentials.

## Tests

From the project directory, run the Node synchronization tests:

```powershell
npm.cmd run test:telegram-dictionary
```

Run the Python service tests with a Python environment that has Flask installed:

```sh
python -m unittest discover -s pythonanywhere/tests
```
