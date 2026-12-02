const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  addTransliterationDictionaryEntry,
  addUnapprovedDictionaryEntry,
  approveDictionaryEntry,
  listTransliterationDictionaryEntries,
  loadTransliterationDictionary,
  removeTransliterationDictionaryEntry,
  updateDictionaryTranslation,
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
    { word: "مرحبا", transliteration: "מַרְחַבָּא", translation: "", approved: true },
    { word: "أهلا", transliteration: "אַהְלַן", translation: "ברוך הבא", approved: true },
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
    approved: true,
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
    { word: "مرحبا", transliteration: "מַרְחַבָּא", translation: "שלום", approved: true },
  ]);
});

test("adds unapproved but active entries, fills missing translation and approves them", (t) => {
  const filePath = createDictionaryFile(t);
  assert.equal(addUnapprovedDictionaryEntry(filePath, {
    word: "خبر",
    transliteration: "חַ׳בַּר",
  }), true);
  assert.deepEqual(loadTransliterationDictionary(filePath).get("خبر"), {
    transliteration: "חַ׳בַּר",
    translation: "",
    approved: false,
  });
  assert.equal(updateDictionaryTranslation(filePath, "خبر", "חדשות"), true);
  assert.equal(approveDictionaryEntry(filePath, "خبر").word, "خبر");
  assert.equal(listTransliterationDictionaryEntries(filePath)[0].approved, true);
});

test("keeps an automatically collected entry unapproved when it is edited", (t) => {
  const filePath = createDictionaryFile(t);
  addUnapprovedDictionaryEntry(filePath, {
    word: "خبر",
    transliteration: "חַ׳בַּר",
  });
  updateDictionaryTranslation(filePath, "خبر", "חדשות");
  updateTransliterationDictionaryEntry(filePath, {
    originalWord: "خبر",
    word: "خبر",
    transliteration: "ח׳בַּר",
    translation: "ידיעה",
  });

  assert.deepEqual(listTransliterationDictionaryEntries(filePath)[0], {
    word: "خبر",
    transliteration: "ח׳בַּר",
    translation: "ידיעה",
    approved: false,
  });
});
