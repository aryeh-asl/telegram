const sourceForm = document.querySelector("#source-form");
const sourceInput = document.querySelector("#source-url");
const addSourceButton = document.querySelector("#add-button");
const sourceStatus = document.querySelector("#status");
const sourceList = document.querySelector("#source-list");
const destinationForm = document.querySelector("#destination-form");
const destinationInput = document.querySelector("#destination-url");
const addDestinationButton = document.querySelector("#add-destination-button");
const destinationStatus = document.querySelector("#destination-status");
const destinationList = document.querySelector("#destination-list");
const settingsForm = document.querySelector("#settings-form");
const intervalMinutesInput = document.querySelector("#interval-minutes");
const settingsSaveButton = document.querySelector("#settings-save-button");
const settingsStatus = document.querySelector("#settings-status");
const sendCountdown = document.querySelector("#send-countdown");
const pendingCount = document.querySelector("#pending-count");
const dictionarySyncStatus = document.querySelector("#dictionary-sync-status");
const sendingIndicator = document.querySelector("#sending-indicator");
const heldLink = document.querySelector("#held-link");
const syncConflicts = document.querySelector("#sync-conflicts");
const conflictList = document.querySelector("#conflict-list");
const conflictsStatus = document.querySelector("#conflicts-status");
const conflictsAllLocal = document.querySelector("#conflicts-all-local");
const conflictsAllRemote = document.querySelector("#conflicts-all-remote");
let currentConflicts = [];
let renderedConflictsKey = "";
const dictionaryForm = document.querySelector("#dictionary-form");
const dictionaryOriginalWord = document.querySelector("#dictionary-original-word");
const dictionaryWord = document.querySelector("#dictionary-word");
const dictionaryTransliteration = document.querySelector("#dictionary-transliteration");
const dictionaryTranslation = document.querySelector("#dictionary-translation");
const dictionarySaveButton = document.querySelector("#dictionary-save-button");
const dictionaryCancelButton = document.querySelector("#dictionary-cancel-button");
const dictionaryStatus = document.querySelector("#dictionary-status");
const dictionaryList = document.querySelector("#dictionary-list");
const dictionaryLetterTabs = document.querySelector("#dictionary-letter-tabs");
const dictionaryFilterSummary = document.querySelector("#dictionary-filter-summary");
const dictionarySearch = document.querySelector("#dictionary-search");
const dictionarySortOrder = document.querySelector("#dictionary-sort-order");
const dictionarySortStorageKey = "telegram-dictionary-sort-order";
let selectedDictionaryLetter = "all";
let currentDictionaryEntries = [];
let nextSendAt = null;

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
const arabicCollator = new Intl.Collator("ar");

function dictionaryInitial(word) {
  const firstLetter = [...word.normalize("NFC").replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/gu, "")][0] || "";
  return ({ "آ": "ا", "أ": "ا", "إ": "ا", "ٱ": "ا", "ؤ": "و", "ئ": "ي", "ى": "ي" })[firstLetter] || firstLetter;
}

function normalizeDictionarySearchText(text) {
  return text.normalize("NFC")
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u0591-\u05C7]/gu, "")
    .toLocaleLowerCase();
}

function renderDictionaryTab(label, key, entries, selected, hebrewLetter = "") {
  const approvedCount = entries.filter((entry) => entry.approved !== false).length;
  const button = document.createElement("button");
  const letterLabel = document.createElement("span");
  const arabicLetter = document.createElement("span");
  const hebrewTransliteration = document.createElement("span");
  const count = document.createElement("span");
  button.type = "button";
  button.id = `dictionary-letter-${key}`;
  button.setAttribute("role", "tab");
  button.setAttribute("aria-controls", "dictionary-list-panel");
  button.setAttribute("aria-selected", String(selected));
  button.setAttribute(
    "aria-label",
    `${label}${hebrewLetter ? ` ${hebrewLetter}` : ""}: ${entries.length} מילים בסך הכול, ${approvedCount} מאושרות`
  );
  button.tabIndex = selected ? 0 : -1;
  button.dataset.letter = key;
  letterLabel.className = "dictionary-tab-letters";
  arabicLetter.textContent = label;
  letterLabel.append(arabicLetter);
  if (hebrewLetter) {
    hebrewTransliteration.className = "dictionary-tab-hebrew";
    hebrewTransliteration.textContent = hebrewLetter;
    letterLabel.append(hebrewTransliteration);
  }
  count.className = "dictionary-tab-count";
  count.textContent = `${entries.length}/${approvedCount}`;
  button.append(letterLabel, count);
  dictionaryLetterTabs.append(button);
}

function renderDictionaryTabs(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const initial = dictionaryInitial(entry.word);
    if (!groups.has(initial)) groups.set(initial, []);
    groups.get(initial).push(entry);
  }

  const letters = [...groups.keys()].sort((first, second) => {
    const firstIndex = arabicAlphabet.indexOf(first);
    const secondIndex = arabicAlphabet.indexOf(second);
    if (firstIndex !== -1 || secondIndex !== -1) {
      if (firstIndex === -1) return 1;
      if (secondIndex === -1) return -1;
      return firstIndex - secondIndex;
    }
    return arabicCollator.compare(first, second);
  });
  if (selectedDictionaryLetter !== "all" && !groups.has(selectedDictionaryLetter)) {
    selectedDictionaryLetter = "all";
  }

  dictionaryLetterTabs.replaceChildren();
  renderDictionaryTab("הכל", "all", entries, selectedDictionaryLetter === "all");
  for (const letter of letters) {
    renderDictionaryTab(
      letter,
      letter,
      groups.get(letter),
      selectedDictionaryLetter === letter,
      hebrewLetterTransliterations[letter] || ""
    );
  }

  return groups;
}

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
  const tabList = selectedTab.closest('[role="tablist"]');
  const tabs = [...tabList.querySelectorAll('[role="tab"]')];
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
  renderGroupList(sourceList, sources, "עדיין לא נוספו קבוצות מקור.", removeSource);
}

function renderGroupList(list, sources, emptyText, onRemove) {
  list.replaceChildren();
  if (!sources.length) {
    const empty = document.createElement("li");
    empty.textContent = emptyText;
    list.append(empty);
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
    removeButton.addEventListener("click", () => onRemove(source));

    details.append(name, url);
    item.append(details, removeButton);
    list.append(item);
  }
}

async function refreshDestinations() {
  const result = await request("/api/destinations");
  renderGroupList(
    destinationList,
    result.destinations,
    "עדיין לא נוספו קבוצות יעד. ההודעות נשמרות בתור עד שתוסיף אחת.",
    removeDestination
  );
}

async function removeDestination(destination) {
  if (!window.confirm(`להפסיק לשלוח הודעות אל "${destination.name}"?`)) return;
  showStatus(destinationStatus, "מסיר את קבוצת היעד...", false);
  try {
    await request("/api/destinations", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: destination.url }),
    });
    await refreshDestinations();
    showStatus(destinationStatus, `השליחה אל "${destination.name}" הופסקה.`, false);
  } catch (error) {
    showStatus(destinationStatus, error.message, true);
  }
}

destinationForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  let url = destinationInput.value.trim();
  const username = url.match(/^@([A-Za-z0-9_]{5,})$/);
  if (username) {
    url = `https://t.me/${username[1]}`;
  } else if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    url = `https://${url}`;
  }

  addDestinationButton.disabled = true;
  showStatus(destinationStatus, "מצטרף לקבוצה ומוסיף אותה ליעדים...", false);
  try {
    const result = await request("/api/destinations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    destinationInput.value = "";
    await refreshDestinations();
    showStatus(
      destinationStatus,
      `"${result.destination.name}" נוספה. ההודעות הבאות יישלחו גם אליה.`,
      false
    );
  } catch (error) {
    showStatus(destinationStatus, error.message, true);
  } finally {
    addDestinationButton.disabled = false;
  }
});

async function refreshSources() {
  const result = await request("/api/sources");
  renderSources(result.sources);
}

async function refreshSettings() {
  const result = await request("/api/settings");
  intervalMinutesInput.value = String(result.intervalMinutes);
}

function formatTimeRemaining(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function renderSendCountdown() {
  sendCountdown.textContent = Number.isFinite(nextSendAt)
    ? formatTimeRemaining(nextSendAt - Date.now())
    : "לא זמין";
}

function renderDictionarySyncStatus(sync) {
  if (!sync || !sync.enabled) {
    dictionarySyncStatus.textContent = "מקומי בלבד";
    dictionarySyncStatus.removeAttribute("title");
    return;
  }
  const labels = {
    starting: "מתחבר לענן...",
    syncing: "מסנכרן...",
    synced: "מסונכרן",
    pending: "יש שינויים ממתינים",
    offline: "לא זמין — נשמר מקומית",
    conflicts: `ממתין לאישורך (${(sync.conflicts || []).length} מילים)`,
  };
  dictionarySyncStatus.textContent = labels[sync.state] || "מצב לא ידוע";
  dictionarySyncStatus.title = sync.error || "";
}

function formatConflictValue(value) {
  if (value === null || value === undefined) return "המילה נמחקה כאן";
  if (typeof value === "string") return `תעתיק: ${value}`;
  const parts = [`תעתיק: ${value.transliteration || ""}`];
  parts.push(`תרגום: ${value.translation || "לא הוגדר"}`);
  if (value.approved === false) parts.push("לא מאושרת");
  return parts.join(" · ");
}

function renderDictionaryConflicts(sync) {
  const conflicts = sync && sync.state === "conflicts" ? sync.conflicts || [] : [];
  const key = JSON.stringify(conflicts);
  if (key === renderedConflictsKey) return;
  renderedConflictsKey = key;
  currentConflicts = conflicts;
  syncConflicts.hidden = !conflicts.length;
  conflictList.replaceChildren();

  for (const conflict of conflicts) {
    const item = document.createElement("li");
    const word = document.createElement("div");
    const options = document.createElement("div");
    word.className = "conflict-word";
    word.textContent = conflict.word;
    options.className = "conflict-options";
    for (const [side, label, buttonText, value] of [
      ["local", "במחשב שלך", "שמור גרסה זו", conflict.local],
      ["remote", "בענן (PythonAnywhere)", "קח גרסה זו", conflict.remote],
    ]) {
      const option = document.createElement("div");
      const optionLabel = document.createElement("span");
      const optionValue = document.createElement("span");
      const button = document.createElement("button");
      option.className = "conflict-option";
      optionLabel.className = "conflict-option-label";
      optionLabel.textContent = label;
      optionValue.className = "conflict-value";
      optionValue.textContent = formatConflictValue(value);
      button.type = "button";
      if (side === "remote") button.className = "edit";
      button.textContent = buttonText;
      button.addEventListener("click", () => resolveConflicts({ [conflict.word]: side }));
      option.append(optionLabel, optionValue, button);
      options.append(option);
    }
    item.append(word, options);
    conflictList.append(item);
  }
}

async function resolveConflicts(choices) {
  const buttons = syncConflicts.querySelectorAll("button");
  for (const button of buttons) button.disabled = true;
  showStatus(conflictsStatus, "שומר את הבחירה ומסנכרן...", false);
  try {
    const result = await request("/api/dictionary/sync-conflicts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ choices }),
    });
    renderDictionarySyncStatus(result.dictionarySync);
    renderDictionaryConflicts(result.dictionarySync);
    const remaining = (result.dictionarySync.conflicts || []).length;
    showStatus(
      conflictsStatus,
      result.dictionarySync.state === "offline"
        ? `הבחירה נשמרה, אך הסנכרון נכשל: ${result.dictionarySync.error}`
        : remaining
          ? `נותרו ${remaining} מילים לאישור.`
          : "כל המילים אושרו והמילון סונכרן.",
      result.dictionarySync.state === "offline"
    );
    await refreshDictionary();
  } catch (error) {
    showStatus(conflictsStatus, error.message, true);
  } finally {
    for (const button of syncConflicts.querySelectorAll("button")) button.disabled = false;
  }
}

function resolveAllConflicts(side) {
  if (!currentConflicts.length) return;
  const message = side === "local"
    ? `לשמור את הגרסה מהמחשב עבור כל ${currentConflicts.length} המילים?`
    : `לקחת את הגרסה מהענן עבור כל ${currentConflicts.length} המילים?`;
  if (!window.confirm(message)) return;
  resolveConflicts(Object.fromEntries(currentConflicts.map((conflict) => [conflict.word, side])));
}

conflictsAllLocal.addEventListener("click", () => resolveAllConflicts("local"));
conflictsAllRemote.addEventListener("click", () => resolveAllConflicts("remote"));

async function refreshSystemStatus() {
  try {
    const result = await request("/api/status");
    nextSendAt = Number.isFinite(result.nextSendAt) ? result.nextSendAt : null;
    pendingCount.textContent = Number.isInteger(result.pendingCount)
      ? String(result.pendingCount)
      : "לא זמין";
    renderDictionarySyncStatus(result.dictionarySync);
    renderDictionaryConflicts(result.dictionarySync);
    sendingIndicator.hidden = !result.sending;
    heldLink.hidden = !result.heldCount;
    heldLink.textContent = `הודעות שנכשלו: ${result.heldCount || 0} (פתח בחלון נפרד)`;
    renderSendCountdown();
  } catch {
    nextSendAt = null;
    pendingCount.textContent = "לא זמין";
    renderDictionarySyncStatus(null);
    sendingIndicator.hidden = true;
    renderSendCountdown();
  }
}

settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  settingsSaveButton.disabled = true;
  showStatus(settingsStatus, "שומר את תדירות השליחה...", false);
  try {
    const result = await request("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intervalMinutes: Number(intervalMinutesInput.value) }),
    });
    intervalMinutesInput.value = String(result.intervalMinutes);
    showStatus(
      settingsStatus,
      `תדירות השליחה עודכנה ל-${result.intervalMinutes} דקות ונשמרה להפעלות הבאות.`,
      false
    );
  } catch (error) {
    showStatus(settingsStatus, error.message, true);
  } finally {
    settingsSaveButton.disabled = false;
  }
});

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

function renderDictionary(entries) {
  currentDictionaryEntries = entries;
  const groups = renderDictionaryTabs(entries);
  const letterEntries = selectedDictionaryLetter === "all"
    ? entries
    : groups.get(selectedDictionaryLetter) || [];
  const query = normalizeDictionarySearchText(dictionarySearch.value.trim());
  const visibleEntries = letterEntries.filter((entry) => !query || [
    entry.word,
    entry.transliteration,
    entry.translation,
  ].some((value) => normalizeDictionarySearchText(value || "").includes(query)));
  const approvedCount = visibleEntries.filter((entry) => entry.approved !== false).length;
  const heading = selectedDictionaryLetter === "all"
    ? "כל המילים"
    : `מילים באות ${selectedDictionaryLetter}`;
  dictionaryFilterSummary.textContent =
    `${heading}: ${visibleEntries.length} מילים, ${approvedCount} מאושרות`;
  const sortedEntries = window.sortDictionaryEntries(
    visibleEntries,
    dictionarySortOrder.value
  );
  dictionaryList.replaceChildren();
  if (!sortedEntries.length) {
    const empty = document.createElement("li");
    empty.textContent = entries.length
      ? "לא נמצאו מילים התואמות לחיפוש ולבחירת האות."
      : "המילון עדיין ריק.";
    dictionaryList.append(empty);
    return;
  }

  for (const entry of sortedEntries) {
    const item = document.createElement("li");
    const details = document.createElement("div");
    const wordLine = document.createElement("div");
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
    transliteration.classList.add("dictionary-transliteration");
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

    wordLine.className = "dictionary-word-line";
    wordLine.append(word, transliteration);
    details.append(wordLine, translation);
    if (approveButton) actions.append(approveButton);
    actions.append(editButton, removeButton);
    item.append(details, actions);
    dictionaryList.append(item);
  }
}

dictionaryLetterTabs.addEventListener("click", (event) => {
  const button = event.target.closest('[role="tab"]');
  if (!button || !dictionaryLetterTabs.contains(button)) return;
  selectedDictionaryLetter = button.dataset.letter;
  renderDictionary(currentDictionaryEntries);
});

dictionarySearch.addEventListener("input", () => renderDictionary(currentDictionaryEntries));

dictionaryLetterTabs.addEventListener("keydown", (event) => {
  const tabs = [...dictionaryLetterTabs.querySelectorAll('[role="tab"]')];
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

async function refreshDictionary() {
  const result = await request("/api/dictionary");
  currentDictionaryEntries = result.entries;
  renderDictionary(result.entries);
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
refreshDestinations().catch((error) => showStatus(destinationStatus, error.message, true));
refreshSettings().catch((error) => showStatus(settingsStatus, error.message, true));
refreshDictionary().catch((error) => showStatus(dictionaryStatus, error.message, true));
refreshSystemStatus();
setInterval(refreshSystemStatus, 2000);
setInterval(renderSendCountdown, 1000);
