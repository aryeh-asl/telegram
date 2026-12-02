const sourceForm = document.querySelector("#source-form");
const sourceInput = document.querySelector("#source-url");
const addSourceButton = document.querySelector("#add-button");
const sourceStatus = document.querySelector("#status");
const sourceList = document.querySelector("#source-list");
const dictionaryForm = document.querySelector("#dictionary-form");
const dictionaryOriginalWord = document.querySelector("#dictionary-original-word");
const dictionaryWord = document.querySelector("#dictionary-word");
const dictionaryTransliteration = document.querySelector("#dictionary-transliteration");
const dictionaryTranslation = document.querySelector("#dictionary-translation");
const dictionarySaveButton = document.querySelector("#dictionary-save-button");
const dictionaryCancelButton = document.querySelector("#dictionary-cancel-button");
const dictionaryStatus = document.querySelector("#dictionary-status");
const dictionaryList = document.querySelector("#dictionary-list");
const dictionarySortOrder = document.querySelector("#dictionary-sort-order");
const dictionarySortStorageKey = "telegram-dictionary-sort-order";
let currentDictionaryEntries = [];

async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `שגיאת שרת (${response.status}).`);
  return result;
}

function showStatus(element, message, isError) {
  element.textContent = message;
  element.classList.toggle("error", Boolean(isError));
}

function setActiveTab(tabId) {
  const selectedTab = document.querySelector(`#${tabId}`);
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  for (const tab of tabs) {
    const active = tab === selectedTab;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    document.querySelector(`#${tab.getAttribute("aria-controls")}`).hidden = !active;
  }
}

for (const tab of document.querySelectorAll('[role="tab"]')) {
  tab.addEventListener("click", () => setActiveTab(tab.id));
}

function renderSources(sources) {
  sourceList.replaceChildren();
  if (!sources.length) {
    const empty = document.createElement("li");
    empty.textContent = "עדיין לא נוספו קבוצות מקור.";
    sourceList.append(empty);
    return;
  }

  for (const source of sources) {
    const item = document.createElement("li");
    const details = document.createElement("div");
    const name = document.createElement("div");
    const url = document.createElement("a");
    const removeButton = document.createElement("button");

    details.className = "source-details";
    name.className = "source-name";
    name.textContent = source.name;
    url.className = "source-url";
    url.href = source.url;
    url.target = "_blank";
    url.rel = "noopener noreferrer";
    url.textContent = source.url;
    removeButton.className = "remove";
    removeButton.type = "button";
    removeButton.textContent = "הסר";
    removeButton.addEventListener("click", () => removeSource(source));

    details.append(name, url);
    item.append(details, removeButton);
    sourceList.append(item);
  }
}

async function refreshSources() {
  const result = await request("/api/sources");
  renderSources(result.sources);
}

async function removeSource(source) {
  if (!window.confirm(`להפסיק להאזין ל"${source.name}"?`)) return;
  showStatus(sourceStatus, "מסיר את הקבוצה...", false);
  try {
    const result = await request("/api/sources", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: source.url }),
    });
    await refreshSources();
    showStatus(
      sourceStatus,
      `ההאזנה הופסקה. ${result.source.preservedCount} הודעות שכבר נאספו נשארו בתור.`,
      false
    );
  } catch (error) {
    showStatus(sourceStatus, error.message, true);
  }
}

sourceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  let url = sourceInput.value.trim();
  const username = url.match(/^@([A-Za-z0-9_]{5,})$/);
  if (username) {
    url = `https://t.me/${username[1]}`;
  } else if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    url = `https://${url}`;
  }

  addSourceButton.disabled = true;
  showStatus(sourceStatus, "מצטרף לקבוצה ומפעיל האזנה...", false);
  try {
    const result = await request("/api/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    sourceInput.value = "";
    await refreshSources();
    showStatus(sourceStatus, `ההאזנה ל"${result.source.name}" התחילה.`, false);
  } catch (error) {
    showStatus(sourceStatus, error.message, true);
  } finally {
    addSourceButton.disabled = false;
  }
});

function resetDictionaryForm() {
  dictionaryForm.reset();
  dictionaryOriginalWord.value = "";
  dictionarySaveButton.textContent = "הוסף למילון";
  dictionaryCancelButton.hidden = true;
}

function editDictionaryEntry(entry) {
  dictionaryOriginalWord.value = entry.word;
  dictionaryWord.value = entry.word;
  dictionaryTransliteration.value = entry.transliteration;
  dictionaryTranslation.value = entry.translation;
  dictionarySaveButton.textContent = "שמור שינויים";
  dictionaryCancelButton.hidden = false;
  showStatus(dictionaryStatus, `עורך את "${entry.word}".`, false);
  dictionaryWord.focus();
}

async function removeDictionaryEntry(entry) {
  if (!window.confirm(`למחוק את "${entry.word}" מהמילון?`)) return;
  showStatus(dictionaryStatus, "מוחק את הערך...", false);
  try {
    await request("/api/dictionary", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ word: entry.word }),
    });
    await refreshDictionary();
    if (dictionaryOriginalWord.value === entry.word) resetDictionaryForm();
    showStatus(dictionaryStatus, `המילה "${entry.word}" הוסרה מהמילון.`, false);
  } catch (error) {
    showStatus(dictionaryStatus, error.message, true);
  }
}

function renderDictionary(entries) {
  currentDictionaryEntries = entries;
  const sortedEntries = window.sortDictionaryEntries(entries, dictionarySortOrder.value);
  dictionaryList.replaceChildren();
  if (!sortedEntries.length) {
    const empty = document.createElement("li");
    empty.textContent = "המילון עדיין ריק.";
    dictionaryList.append(empty);
    return;
  }

  for (const entry of sortedEntries) {
    const item = document.createElement("li");
    const details = document.createElement("div");
    const word = document.createElement("div");
    const transliteration = document.createElement("span");
    const translation = document.createElement("span");
    const actions = document.createElement("div");
    const editButton = document.createElement("button");
    const removeButton = document.createElement("button");
    const approveButton = entry.approved ? null : document.createElement("button");

    details.className = "dictionary-details";
    word.className = "dictionary-word";
    word.textContent = entry.word;
    if (!entry.approved) {
      const marker = document.createElement("span");
      marker.className = "unapproved-marker";
      marker.textContent = " *";
      marker.setAttribute("aria-label", "עדיין לא אושרה");
      word.append(marker);
    }
    transliteration.className = "dictionary-value";
    transliteration.textContent = `תעתיק: ${entry.transliteration}`;
    translation.className = "dictionary-value";
    translation.textContent = `תרגום: ${entry.translation || "לא הוגדר"}`;
    actions.className = "dictionary-actions-inline";
    editButton.className = "edit";
    editButton.type = "button";
    editButton.textContent = "ערוך";
    editButton.addEventListener("click", () => editDictionaryEntry(entry));
    if (approveButton) {
      approveButton.className = "edit";
      approveButton.type = "button";
      approveButton.textContent = "אשר";
      approveButton.addEventListener("click", () =>
        approveDictionaryEntry(entry, approveButton)
      );
    }
    removeButton.className = "remove";
    removeButton.type = "button";
    removeButton.textContent = "מחק";
    removeButton.addEventListener("click", () => removeDictionaryEntry(entry));

    details.append(word, transliteration, translation);
    if (approveButton) actions.append(approveButton);
    actions.append(editButton, removeButton);
    item.append(details, actions);
    dictionaryList.append(item);
  }
}

async function refreshDictionary() {
  const result = await request("/api/dictionary");
  renderDictionary(result.entries);
}

async function approveDictionaryEntry(entry, button) {
  button.disabled = true;
  showStatus(dictionaryStatus, `מאשר את "${entry.word}"...`, false);
  try {
    await request("/api/dictionary/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ word: entry.word }),
    });
    await refreshDictionary();
    showStatus(dictionaryStatus, `המילה "${entry.word}" אושרה.`, false);
  } catch (error) {
    showStatus(dictionaryStatus, error.message, true);
    button.disabled = false;
  }
}

dictionarySortOrder.addEventListener("change", () => {
  renderDictionary(currentDictionaryEntries);
  try {
    localStorage.setItem(dictionarySortStorageKey, dictionarySortOrder.value);
  } catch (error) {
    showStatus(dictionaryStatus, `המיון עודכן, אך לא נשמר בדפדפן: ${error.message}`, true);
  }
});

try {
  const savedSortOrder = localStorage.getItem(dictionarySortStorageKey);
  if (savedSortOrder === "hebrew" || savedSortOrder === "arabic") {
    dictionarySortOrder.value = savedSortOrder;
  }
} catch (error) {
  showStatus(dictionaryStatus, `לא ניתן לקרוא את העדפת המיון מהדפדפן: ${error.message}`, true);
}

dictionaryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const originalWord = dictionaryOriginalWord.value;
  const entry = {
    word: dictionaryWord.value.trim(),
    transliteration: dictionaryTransliteration.value.trim(),
    translation: dictionaryTranslation.value.trim(),
  };
  const editing = Boolean(originalWord);
  dictionarySaveButton.disabled = true;
  showStatus(dictionaryStatus, editing ? "שומר את השינויים..." : "מוסיף למילון...", false);

  try {
    const result = await request("/api/dictionary", {
      method: editing ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editing ? { ...entry, originalWord } : entry),
    });
    resetDictionaryForm();
    await refreshDictionary();
    showStatus(
      dictionaryStatus,
      `הערך "${result.entry.word}" נשמר. הוא ישמש לתרגומים מעתה.`,
      false
    );
  } catch (error) {
    showStatus(dictionaryStatus, error.message, true);
  } finally {
    dictionarySaveButton.disabled = false;
  }
});

dictionaryCancelButton.addEventListener("click", () => {
  resetDictionaryForm();
  showStatus(dictionaryStatus, "העריכה בוטלה.", false);
});

refreshSources().catch((error) => showStatus(sourceStatus, error.message, true));
refreshDictionary().catch((error) => showStatus(dictionaryStatus, error.message, true));
