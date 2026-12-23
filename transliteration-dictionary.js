const fs = require("fs");

// An entry is one Arabic word or a phrase of several words separated by spaces.
const MAX_PHRASE_WORDS = 8;
const ENTRY_KEY_PATTERN = /^[\p{L}\p{M}\u0640]+(?:\s+[\p{L}\p{M}\u0640]+)*$/u;
const WORD_PATTERN = /[\p{L}\p{M}\u0640]+/gu;

// Removes diacritics and tatweel, and treats any run of spaces as one space,
// so a word or phrase matches however it is vowelled or spaced.
function normalizeArabicWord(word) {
  return word
    .normalize("NFC")
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeEntrySpacing(word) {
  return word.trim().replace(/\s+/gu, " ");
}

const phraseLengths = new WeakMap();
function longestPhraseLength(dictionary) {
  if (!phraseLengths.has(dictionary)) {
    let longest = 1;
    for (const key of dictionary.keys()) longest = Math.max(longest, key.split(" ").length);
    phraseLengths.set(dictionary, longest);
  }
  return phraseLengths.get(dictionary);
}

// Finds dictionary words and phrases in a text, longest match first, from
// left to right. A phrase matches only when its words are separated by
// spaces or line breaks in the text. `accept` can skip entries, for example
// those without a translation, so a shorter entry is used instead.
function findDictionaryMatches(text, dictionary, accept = () => true) {
  const words = [...text.matchAll(WORD_PATTERN)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const longest = longestPhraseLength(dictionary);
  const matches = [];
  let index = 0;
  while (index < words.length) {
    let found = null;
    for (let count = Math.min(longest, words.length - index); count >= 1; count--) {
      let separatedBySpaces = true;
      for (let next = index + 1; next < index + count; next++) {
        if (!/^\s+$/u.test(text.slice(words[next - 1].end, words[next].start))) {
          separatedBySpaces = false;
          break;
        }
      }
      if (!separatedBySpaces) continue;
      const start = words[index].start;
      const end = words[index + count - 1].end;
      const phrase = text.slice(start, end);
      if (!/\p{Script=Arabic}/u.test(phrase)) continue;
      const key = normalizeArabicWord(phrase);
      const entry = dictionary.get(key);
      if (entry && accept(entry)) {
        found = { start, end, text: phrase, key, entry, wordCount: count };
        break;
      }
    }
    if (found) {
      matches.push(found);
      index += found.wordCount;
    } else {
      index++;
    }
  }
  return matches;
}

function parseTransliterationDictionary(entries) {
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    throw new Error("מילון התעתיק חייב להיות אובייקט JSON של מילה בערבית לפרטים בעברית.");
  }

  const dictionary = new Map();
  for (const [word, entry] of Object.entries(entries)) {
    const normalizedWord = normalizeArabicWord(word);
    if (
      !ENTRY_KEY_PATTERN.test(word) ||
      !/\p{Script=Arabic}/u.test(word) ||
      !normalizedWord ||
      normalizedWord.split(" ").length > MAX_PHRASE_WORDS
    ) {
      throw new Error(
        `מפתח לא תקין במילון התעתיק: "${word}". יש להזין מילה או ביטוי בערבית (עד ${MAX_PHRASE_WORDS} מילים, מופרדות ברווח).`
      );
    }

    let transliteration;
    let translation = "";
    let hasTranslation = false;
    let approved = true;
    if (typeof entry === "string") {
      transliteration = entry;
    } else if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof entry.transliteration === "string" &&
      typeof entry.translation === "string" &&
      (entry.approved === undefined || typeof entry.approved === "boolean")
    ) {
      transliteration = entry.transliteration;
      translation = entry.translation;
      hasTranslation = true;
      approved = entry.approved !== false;
    } else {
      throw new Error(`הערך עבור "${word}" חייב לכלול תעתיק בעברית ותרגום לעברית.`);
    }

    if (
      typeof transliteration !== "string" ||
      !transliteration.trim() ||
      !/\p{Script=Hebrew}/u.test(transliteration) ||
      /\p{Script=Arabic}/u.test(transliteration)
    ) {
      throw new Error(`התעתיק עבור "${word}" חייב להיות טקסט בעברית.`);
    }
    if (
      hasTranslation &&
      ((approved && !translation.trim()) ||
        (translation &&
          (!/\p{Script=Hebrew}/u.test(translation) ||
            /\p{Script=Arabic}/u.test(translation))))
    ) {
      throw new Error(`התרגום עבור "${word}" חייב להיות טקסט בעברית.`);
    }
    if (dictionary.has(normalizedWord)) {
      throw new Error(`יש כמה ערכים לאותה מילה לאחר הסרת ניקוד: "${word}".`);
    }
    dictionary.set(normalizedWord, {
      transliteration: transliteration.trim(),
      translation: translation.trim(),
      approved,
    });
  }
  return dictionary;
}

function readTransliterationDictionaryEntries(filePath) {
  let contents;
  try {
    contents = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(`לא ניתן לקרוא את מילון התעתיק: ${error.message}`);
  }

  let entries;
  try {
    entries = JSON.parse(contents);
  } catch (error) {
    throw new Error(`קובץ מילון התעתיק אינו JSON תקין: ${error.message}`);
  }
  parseTransliterationDictionary(entries);
  return entries;
}

function loadTransliterationDictionary(filePath) {
  return parseTransliterationDictionary(readTransliterationDictionaryEntries(filePath));
}

function listTransliterationDictionaryEntries(filePath) {
  const entries = readTransliterationDictionaryEntries(filePath);
  return Object.entries(entries).map(([word, entry]) => ({
    word,
    transliteration: typeof entry === "string" ? entry : entry.transliteration,
    translation: typeof entry === "string" ? "" : entry.translation,
    approved: typeof entry === "string" ? true : entry.approved !== false,
  }));
}

function validateNewEntry(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    const error = new Error("נדרשת רשומת מילון תקינה.");
    error.statusCode = 400;
    throw error;
  }

  const word = typeof input.word === "string" ? normalizeEntrySpacing(input.word) : "";
  try {
    const dictionary = parseTransliterationDictionary({
      [word]: {
        transliteration: input.transliteration,
        translation: input.translation,
      },
    });
    const value = dictionary.get(normalizeArabicWord(word));
    return {
      word,
      transliteration: value.transliteration,
      translation: value.translation,
    };
  } catch (error) {
    error.statusCode = 400;
    throw error;
  }
}

function saveEntries(filePath, entries) {
  fs.writeFileSync(filePath, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
}

function addTransliterationDictionaryEntry(filePath, input) {
  const entry = validateNewEntry(input);
  const entries = readTransliterationDictionaryEntries(filePath);
  const dictionary = parseTransliterationDictionary(entries);
  const normalizedWord = normalizeArabicWord(entry.word);
  if (dictionary.has(normalizedWord)) {
    const error = new Error("המילה כבר קיימת במילון.");
    error.statusCode = 409;
    throw error;
  }

  entries[entry.word] = {
    transliteration: entry.transliteration,
    translation: entry.translation,
  };
  saveEntries(filePath, entries);
  return entry;
}

function addUnapprovedDictionaryEntry(filePath, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    const error = new Error("נדרשת רשומת מילון אוטומטית תקינה.");
    error.statusCode = 400;
    throw error;
  }
  const word = typeof input.word === "string" ? input.word.trim() : "";
  const transliteration = typeof input.transliteration === "string"
    ? input.transliteration.trim()
    : "";
  try {
    parseTransliterationDictionary({
      [word]: {
        transliteration,
        translation: "",
        approved: false,
      },
    });
  } catch (error) {
    error.statusCode = 400;
    throw error;
  }

  const entries = readTransliterationDictionaryEntries(filePath);
  const dictionary = parseTransliterationDictionary(entries);
  const key = normalizeArabicWord(word);
  if (dictionary.has(key)) return false;
  entries[word] = { transliteration, translation: "", approved: false };
  saveEntries(filePath, entries);
  return true;
}

function updateDictionaryTranslation(filePath, word, translation) {
  if (
    typeof translation !== "string" ||
    !translation.trim() ||
    !/\p{Script=Hebrew}/u.test(translation) ||
    /\p{Script=Arabic}/u.test(translation)
  ) {
    throw new Error(`התרגום עבור "${word}" חייב להיות טקסט בעברית.`);
  }

  const entries = readTransliterationDictionaryEntries(filePath);
  const key = normalizeArabicWord(word);
  const originalWord = Object.keys(entries).find(
    (candidate) => normalizeArabicWord(candidate) === key
  );
  if (!originalWord) return false;

  const existing = entries[originalWord];
  if (
    typeof existing === "object" &&
    (existing.approved !== false || existing.translation)
  ) {
    return false;
  }
  if (typeof existing === "string") {
    entries[originalWord] = {
      transliteration: existing,
      translation: translation.trim(),
    };
  } else {
    existing.translation = translation.trim();
  }
  saveEntries(filePath, entries);
  return true;
}

function updateTransliterationDictionaryEntry(filePath, input) {
  if (!input || typeof input.originalWord !== "string" || !input.originalWord.trim()) {
    const error = new Error("לא נמסרה המילה המקורית לעריכה.");
    error.statusCode = 400;
    throw error;
  }

  const originalWord = input.originalWord.trim();
  const entry = validateNewEntry(input);
  const entries = readTransliterationDictionaryEntries(filePath);
  if (!Object.prototype.hasOwnProperty.call(entries, originalWord)) {
    const error = new Error("המילה לעריכה אינה נמצאת במילון.");
    error.statusCode = 404;
    throw error;
  }

  const remainingEntries = { ...entries };
  delete remainingEntries[originalWord];
  const remainingDictionary = parseTransliterationDictionary(remainingEntries);
  if (remainingDictionary.has(normalizeArabicWord(entry.word))) {
    const error = new Error("המילה כבר קיימת במילון.");
    error.statusCode = 409;
    throw error;
  }

  const originalEntry = entries[originalWord];
  delete entries[originalWord];
  entries[entry.word] = {
    transliteration: entry.transliteration,
    translation: entry.translation,
    ...(typeof originalEntry === "object" && originalEntry.approved === false
      ? { approved: false }
      : {}),
  };
  saveEntries(filePath, entries);
  return entry;
}

function approveDictionaryEntry(filePath, word) {
  if (typeof word !== "string" || !word.trim()) {
    const error = new Error("יש לציין איזו מילה לאשר.");
    error.statusCode = 400;
    throw error;
  }
  const entries = readTransliterationDictionaryEntries(filePath);
  const key = normalizeArabicWord(word.trim());
  const originalWord = Object.keys(entries).find(
    (candidate) => normalizeArabicWord(candidate) === key
  );
  if (!originalWord) {
    const error = new Error("המילה אינה נמצאת במילון.");
    error.statusCode = 404;
    throw error;
  }

  const current = entries[originalWord];
  const entry = typeof current === "string"
    ? { transliteration: current, translation: "", approved: true }
    : current;
  if (
    !entry.translation ||
    !/\p{Script=Hebrew}/u.test(entry.translation) ||
    /\p{Script=Arabic}/u.test(entry.translation)
  ) {
    const error = new Error("יש להוסיף תרגום תקין בעברית לפני אישור המילה.");
    error.statusCode = 400;
    throw error;
  }
  entry.approved = true;
  entries[originalWord] = entry;
  saveEntries(filePath, entries);
  return { word: originalWord };
}

function removeTransliterationDictionaryEntry(filePath, word) {
  if (typeof word !== "string" || !word.trim()) {
    const error = new Error("יש לציין איזו מילה להסיר מהמילון.");
    error.statusCode = 400;
    throw error;
  }

  const key = word.trim();
  const entries = readTransliterationDictionaryEntries(filePath);
  if (!Object.prototype.hasOwnProperty.call(entries, key)) {
    const error = new Error("המילה אינה נמצאת במילון.");
    error.statusCode = 404;
    throw error;
  }
  delete entries[key];
  saveEntries(filePath, entries);
  return { word: key };
}

module.exports = {
  MAX_PHRASE_WORDS,
  findDictionaryMatches,
  addTransliterationDictionaryEntry,
  addUnapprovedDictionaryEntry,
  approveDictionaryEntry,
  listTransliterationDictionaryEntries,
  loadTransliterationDictionary,
  normalizeArabicWord,
  parseTransliterationDictionary,
  readTransliterationDictionaryEntries,
  removeTransliterationDictionaryEntry,
  updateDictionaryTranslation,
  updateTransliterationDictionaryEntry,
};
