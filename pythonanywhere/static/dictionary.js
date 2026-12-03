const form = document.querySelector("#entry-form");
const originalWordInput = document.querySelector("#original-word");
const wordInput = document.querySelector("#word");
const transliterationInput = document.querySelector("#transliteration");
const translationInput = document.querySelector("#translation");
const saveButton = document.querySelector("#save-button");
const cancelButton = document.querySelector("#cancel-button");
const statusElement = document.querySelector("#status");
const entryList = document.querySelector("#entries");
const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
const collator = new Intl.Collator("he", { sensitivity: "base" });
let dictionaryState = { revision: 0, entries: {} };

function normalizeWord(word) {
  return word.normalize("NFC").replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/gu, "");
}

function showStatus(message, isError = false) {
  statusElement.textContent = message;
  statusElement.classList.toggle("error", isError);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
      ...(options.method ? { "X-CSRF-Token": csrfToken } : {}),
    },
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || `שגיאת שרת (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return result;
}

function clearForm() {
  form.reset();
  originalWordInput.value = "";
  saveButton.textContent = "הוסף למילון";
  cancelButton.hidden = true;
}

function renderEntries() {
  entryList.replaceChildren();
  const entries = Object.entries(dictionaryState.entries).sort(([first], [second]) =>
    collator.compare(first, second)
  );
  if (!entries.length) {
    const empty = document.createElement("li");
    empty.textContent = "המילון עדיין ריק.";
    entryList.append(empty);
    return;
  }

  for (const [word, value] of entries) {
    const entry = typeof value === "string"
      ? { transliteration: value, translation: "", approved: true }
      : { ...value, approved: value.approved !== false };
    const item = document.createElement("li");
    const details = document.createElement("div");
    const wordLine = document.createElement("div");
    const wordLabel = document.createElement("span");
    const values = document.createElement("div");
    const actions = document.createElement("div");
    const editButton = document.createElement("button");
    const deleteButton = document.createElement("button");

    details.className = "entry-values";
    wordLine.className = "word";
    wordLabel.textContent = `${word}${entry.approved ? "" : " *"}`;
    if (!entry.approved) wordLabel.classList.add("unapproved");
    wordLine.append(wordLabel);
    values.className = "muted";
    values.textContent = `תעתיק: ${entry.transliteration} · תרגום: ${entry.translation || "לא הוגדר"}`;
    details.append(wordLine, values);

    actions.className = "entry-actions";
    editButton.type = "button";
    editButton.className = "secondary";
    editButton.textContent = "ערוך";
    editButton.addEventListener("click", () => {
      originalWordInput.value = word;
      wordInput.value = word;
      transliterationInput.value = entry.transliteration;
      translationInput.value = entry.translation;
      saveButton.textContent = "שמור שינויים";
      cancelButton.hidden = false;
      wordInput.focus();
    });
    deleteButton.type = "button";
    deleteButton.className = "remove";
    deleteButton.textContent = "מחק";
    deleteButton.addEventListener("click", async () => {
      if (!window.confirm(`למחוק את "${word}" מהמילון?`)) return;
      const nextEntries = { ...dictionaryState.entries };
      delete nextEntries[word];
      await saveEntries(nextEntries, `המילה "${word}" הוסרה.`);
    });
    actions.append(editButton);

    if (!entry.approved) {
      const approveButton = document.createElement("button");
      approveButton.type = "button";
      approveButton.textContent = "אשר";
      approveButton.disabled = !entry.translation;
      approveButton.addEventListener("click", async () => {
        const nextEntries = {
          ...dictionaryState.entries,
          [word]: { ...entry, approved: true },
        };
        await saveEntries(nextEntries, `המילה "${word}" אושרה.`);
      });
      actions.append(approveButton);
    }

    actions.append(deleteButton);
    item.append(details, actions);
    entryList.append(item);
  }
}

async function loadEntries() {
  dictionaryState = await request("/api/browser/dictionary");
  renderEntries();
  showStatus(`${Object.keys(dictionaryState.entries).length} ערכים · גרסה ${dictionaryState.revision}`);
}

async function saveEntries(entries, successMessage) {
  saveButton.disabled = true;
  showStatus("שומר בענן...");
  try {
    dictionaryState = await request("/api/browser/dictionary", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entries,
        expectedRevision: dictionaryState.revision,
      }),
    });
    renderEntries();
    showStatus(successMessage);
  } catch (error) {
    if (error.status === 409) {
      try {
        await loadEntries();
        showStatus("המילון עודכן במקום אחר. טענתי את הגרסה העדכנית; בדוק את הערך ונסה שוב.", true);
      } catch (refreshError) {
        showStatus(`המילון השתנה במקביל ולא ניתן לטעון אותו: ${refreshError.message}`, true);
      }
    } else {
      showStatus(error.message, true);
    }
  } finally {
    saveButton.disabled = false;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const word = wordInput.value.trim();
  const entry = {
    transliteration: transliterationInput.value.trim(),
    translation: translationInput.value.trim(),
  };
  const originalWord = originalWordInput.value;
  const nextEntries = { ...dictionaryState.entries };
  const originalEntry = originalWord ? nextEntries[originalWord] : null;
  if (originalWord) delete nextEntries[originalWord];
  if (
    Object.keys(nextEntries).some(
      (candidate) => normalizeWord(candidate) === normalizeWord(word)
    )
  ) {
    showStatus("המילה כבר קיימת במילון.", true);
    return;
  }
  nextEntries[word] = {
    ...entry,
    ...(originalEntry &&
    typeof originalEntry === "object" &&
    originalEntry.approved === false
      ? { approved: false }
      : {}),
  };
  await saveEntries(nextEntries, `הערך "${word}" נשמר.`);
  if (!statusElement.classList.contains("error")) clearForm();
});

cancelButton.addEventListener("click", clearForm);
loadEntries().catch((error) => showStatus(error.message, true));
