const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  addTransliterationDictionaryEntry,
  listTransliterationDictionaryEntries,
  loadTransliterationDictionary,
  removeTransliterationDictionaryEntry,
  updateTransliterationDictionaryEntry,
} = require("../transliteration-dictionary");

function createDictionaryFile(t, entries = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-dictionary-"));
  const filePath = path.join(directory, "dictionary.json");
  fs.writeFileSync(filePath, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return filePath;
}

test("lists legacy and new entries in an editable shape", (t) => {
  const filePath = createDictionaryFile(t, {
    مرحبا: "מַרְחַבָּא",
    أهلا: {
      transliteration: "אַהְלַן",
      translation: "ברוך הבא",
    },
  });

  assert.deepEqual(listTransliterationDictionaryEntries(filePath), [
    { word: "مرحبا", transliteration: "מַרְחַבָּא", translation: "" },
    { word: "أهلا", transliteration: "אַהְלַן", translation: "ברוך הבא" },
  ]);
});

test("adds, edits, renames, and removes dictionary entries", (t) => {
  const filePath = createDictionaryFile(t);
  const firstEntry = {
    word: "مرحبا",
    transliteration: "מַרְחַבָּא",
    translation: "שלום",
  };
  assert.deepEqual(addTransliterationDictionaryEntry(filePath, firstEntry), firstEntry);

  const updatedEntry = {
    originalWord: "مرحبا",
    word: "أهلا",
    transliteration: "אַהְלַן",
    translation: "ברוך הבא",
  };
  assert.deepEqual(updateTransliterationDictionaryEntry(filePath, updatedEntry), {
    word: "أهلا",
    transliteration: "אַהְלַן",
    translation: "ברוך הבא",
  });
  assert.deepEqual(loadTransliterationDictionary(filePath).get("أهلا"), {
    transliteration: "אַהְלַן",
    translation: "ברוך הבא",
  });

  assert.deepEqual(removeTransliterationDictionaryEntry(filePath, "أهلا"), { word: "أهلا" });
  assert.deepEqual(listTransliterationDictionaryEntries(filePath), []);
});

test("rejects malformed entries and duplicate words after normalization", (t) => {
  const filePath = createDictionaryFile(t, {
    "مَرْحَبَا": {
      transliteration: "מַרְחַבָּא",
      translation: "שלום",
    },
  });
  const originalContents = fs.readFileSync(filePath, "utf8");

  assert.throws(
    () =>
      addTransliterationDictionaryEntry(filePath, {
        word: "مرحبا",
        transliteration: "מַרְחַבָּא",
        translation: "שלום",
      }),
    (error) => error.statusCode === 409
  );
  assert.throws(
    () =>
      addTransliterationDictionaryEntry(filePath, {
        word: "بيت",
        transliteration: "bayt",
        translation: "בית",
      }),
    (error) => error.statusCode === 400
  );
  assert.equal(fs.readFileSync(filePath, "utf8"), originalContents);
});

test("requires a Hebrew translation when a legacy entry is edited", (t) => {
  const filePath = createDictionaryFile(t, { مرحبا: "מַרְחַבָּא" });

  assert.throws(
    () =>
      updateTransliterationDictionaryEntry(filePath, {
        originalWord: "مرحبا",
        word: "مرحبا",
        transliteration: "מַרְחַבָּא",
        translation: "",
      }),
    (error) => error.statusCode === 400
  );

  updateTransliterationDictionaryEntry(filePath, {
    originalWord: "مرحبا",
    word: "مرحبا",
    transliteration: "מַרְחַבָּא",
    translation: "שלום",
  });
  assert.deepEqual(listTransliterationDictionaryEntries(filePath), [
    { word: "مرحبا", transliteration: "מַרְחַבָּא", translation: "שלום" },
  ]);
});
