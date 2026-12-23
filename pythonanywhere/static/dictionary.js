const form = document.querySelector("#entry-form");
const originalWordInput = document.querySelector("#original-word");
const wordInput = document.querySelector("#word");
const transliterationInput = document.querySelector("#transliteration");
const translationInput = document.querySelector("#translation");
const saveButton = document.querySelector("#save-button");
const cancelButton = document.querySelector("#cancel-button");
const statusElement = document.querySelector("#status");
const entryList = document.querySelector("#entries");
const searchInput = document.querySelector("#dictionary-search");
const letterTabs = document.querySelector("#letter-tabs");
const filterSummary = document.querySelector("#filter-summary");
const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
const canEdit = document.querySelector('meta[name="can-edit"]').content === "true";
const isAdmin = document.querySelector('meta[name="is-admin"]').content === "true";
const collator = new Intl.Collator("he", { sensitivity: "base" });
let dictionaryState = { revision: 0, entries: {} };
let selectedLetter = "all";

const arabicAlphabet = [
  "ا", "ب", "ت", "ث", "ج", "ح", "خ", "د", "ذ", "ر", "ز", "س", "ش",
  "ص", "ض", "ط", "ظ", "ع", "غ", "ف", "ق", "ك", "ل", "م", "ن", "ه",
  "و", "ي",
];
const hebrewLetterTransliterations = {
  "ا": "אְ", "ب": "בְּ", "ت": "תְּ", "ث": "ת׳ְ", "ج": "ג׳ְ",
  "ح": "חְ", "خ": "ח׳ְ", "د": "דְּ", "ذ": "ד׳ְ", "ر": "רְ",
  "ز": "זְ", "س": "סְ", "ش": "שְ", "ص": "צְ", "ض": "דְ",
  "ط": "טְ", "ظ": "ז׳ְ", "ع": "עְ", "غ": "ע׳ְ", "ف": "פְ",
  "ق": "קְ", "ك": "כְּ", "ل": "לְ", "م": "מְ", "ن": "נְ",
  "ه": "הְ", "و": "וְ", "ي": "יְ",
};

function normalizeWord(word) {
  return word.normalize("NFC")
    .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeSearchText(text) {
  return text.normalize("NFC")
    .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640\u0591-\u05c7]/gu, "")
    .toLocaleLowerCase();
}

function dictionaryInitial(word) {
  const firstLetter = [...normalizeWord(word)][0] || "";
  return ({ "آ": "ا", "أ": "ا", "إ": "ا", "ٱ": "ا", "ؤ": "و", "ئ": "ي", "ى": "ي" })[firstLetter] || firstLetter;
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

function renderLetterTabs(entries) {
  const groups = new Map();
  for (const [word] of entries) {
    const initial = dictionaryInitial(word);
    if (!groups.has(initial)) groups.set(initial, []);
    groups.get(initial).push(word);
  }

  const letters = [...groups.keys()].sort((first, second) => {
    const firstIndex = arabicAlphabet.indexOf(first);
    const secondIndex = arabicAlphabet.indexOf(second);
    if (firstIndex !== -1 || secondIndex !== -1) {
      if (firstIndex === -1) return 1;
      if (secondIndex === -1) return -1;
      return firstIndex - secondIndex;
    }
    return new Intl.Collator("ar").compare(first, second);
  });
  if (selectedLetter !== "all" && !groups.has(selectedLetter)) selectedLetter = "all";

  letterTabs.replaceChildren();
  const addTab = (label, key, words, hebrewLabel = "") => {
    const approvedCount = words.filter((word) => {
      const value = dictionaryState.entries[word];
      return !value || typeof value !== "object" || value.approved !== false;
    }).length;
    const button = document.createElement("button");
    const letters = document.createElement("span");
    const arabicLabel = document.createElement("span");
    const count = document.createElement("span");
    button.type = "button";
    button.id = `letter-tab-${key}`;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", "entry-panel");
    button.setAttribute("aria-selected", String(selectedLetter === key));
    button.setAttribute("aria-label", `${label}${hebrewLabel ? ` ${hebrewLabel}` : ""}: ${words.length} מילים`);
    button.tabIndex = selectedLetter === key ? 0 : -1;
    button.dataset.letter = key;
    letters.className = "tab-letters";
    arabicLabel.textContent = label;
    letters.append(arabicLabel);
    if (hebrewLabel) {
      const hebrew = document.createElement("span");
      hebrew.className = "tab-hebrew";
      hebrew.textContent = hebrewLabel;
      letters.append(hebrew);
    }
    count.className = "tab-count";
    count.textContent = `${words.length}/${approvedCount}`;
    button.append(letters, count);
    letterTabs.append(button);
  };

  addTab("הכל", "all", entries.map(([word]) => word));
  for (const letter of letters) {
    addTab(letter, letter, groups.get(letter), hebrewLetterTransliterations[letter] || "");
  }
  return groups;
}

function renderEntries() {
  entryList.replaceChildren();
  const entries = Object.entries(dictionaryState.entries);
  const groups = renderLetterTabs(entries);
  const letterEntries = selectedLetter === "all"
    ? entries
    : (groups.get(selectedLetter) || []).map((word) => [word, dictionaryState.entries[word]]);
  const query = normalizeSearchText(searchInput.value.trim());
  const visibleEntries = letterEntries
    .map(([word, value]) => {
      const entry = typeof value === "string"
        ? { transliteration: value, translation: "", approved: true }
        : { ...value, approved: value.approved !== false };
      return { word, entry };
    })
    .filter(({ word, entry }) => !query || [
      word,
      entry.transliteration,
      entry.translation,
    ].some((value) => normalizeSearchText(value || "").includes(query)))
    .sort((left, right) => collator.compare(left.word, right.word));
  const approvedCount = visibleEntries.filter(({ entry }) => entry.approved).length;
  const heading = selectedLetter === "all" ? "כל המילים" : `מילים באות ${selectedLetter}`;
  filterSummary.textContent =
    `${heading}: ${visibleEntries.length} תוצאות, ${approvedCount} מאושרות`;

  if (!visibleEntries.length) {
    const empty = document.createElement("li");
    empty.textContent = entries.length
      ? "לא נמצאו מילים התואמות לחיפוש ולבחירת האות."
      : "המילון עדיין ריק.";
    entryList.append(empty);
    return;
  }

  for (const { word, entry } of visibleEntries) {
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
    const pendingUsers = (dictionaryState.pendingChanges || {})[word];
    if (pendingUsers) {
      const note = document.createElement("div");
      item.classList.add("pending-change");
      note.className = "pending-note";
      note.textContent = isAdmin
        ? `ממתין לאישור מנהל · נערך ע"י ${pendingUsers.join(", ")}`
        : "ממתין לאישור מנהל";
      details.append(note);
    }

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
    if (canEdit) item.append(details, actions);
    else item.append(details);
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
  const word = wordInput.value.trim().replace(/\s+/gu, " ");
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
searchInput.addEventListener("input", renderEntries);

letterTabs.addEventListener("click", (event) => {
  const button = event.target.closest('[role="tab"]');
  if (!button || !letterTabs.contains(button)) return;
  selectedLetter = button.dataset.letter;
  renderEntries();
});

letterTabs.addEventListener("keydown", (event) => {
  const tabs = [...letterTabs.querySelectorAll('[role="tab"]')];
  const currentIndex = tabs.indexOf(document.activeElement);
  if (currentIndex < 0) return;
  let nextIndex;
  if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
  else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = tabs.length - 1;
  else return;
  event.preventDefault();
  tabs[nextIndex].focus();
  tabs[nextIndex].click();
});

loadEntries().catch((error) => showStatus(error.message, true));
