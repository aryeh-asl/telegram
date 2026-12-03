const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  transliterateArabicToHebrew,
  translateWithDictionary,
} = require("../telegram-agent");
const {
  addTransliterationDictionaryEntry,
  approveDictionaryEntry,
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

test("preserves unapproved entries through edits and requires Hebrew before approval", (t) => {
  const filePath = createDictionaryFile(t, {
    سفر: {
      transliteration: "סֵפֶר",
      translation: "",
      approved: false,
    },
  });

  assert.deepEqual(listTransliterationDictionaryEntries(filePath), [
    { word: "سفر", transliteration: "סֵפֶר", translation: "", approved: false },
  ]);
  assert.throws(
    () => approveDictionaryEntry(filePath, "سفر"),
    (error) => error.statusCode === 400
  );

  updateTransliterationDictionaryEntry(filePath, {
    originalWord: "سفر",
    word: "سفر",
    transliteration: "סֵפֶר",
    translation: "מסע",
  });
  assert.equal(listTransliterationDictionaryEntries(filePath)[0].approved, false);

  assert.deepEqual(approveDictionaryEntry(filePath, "سفر"), { word: "سفر" });
  assert.equal(listTransliterationDictionaryEntries(filePath)[0].approved, true);
});

test("uses edited local entries for both transliteration and translation", async (t) => {
  const filePath = createDictionaryFile(t, {
    مرحبا: { transliteration: "מַרְחַבָּא", translation: "שלום" },
  });
  let dictionary = loadTransliterationDictionary(filePath);
  assert.equal(transliterateArabicToHebrew("مرحبا", dictionary), "מַרְחַבָּא");
  assert.equal(
    await translateWithDictionary("مرحبا", dictionary, async () => {
      throw new Error("Translator should not be called for a dictionary word.");
    }),
    "שלום"
  );

  updateTransliterationDictionaryEntry(filePath, {
    originalWord: "مرحبا",
    word: "مرحبا",
    transliteration: "הֵי",
    translation: "היי",
  });
  dictionary = loadTransliterationDictionary(filePath);

  assert.equal(transliterateArabicToHebrew("مرحبا", dictionary), "הֵי");
  assert.equal(
    await translateWithDictionary("مرحبا", dictionary, async () => {
      throw new Error("Translator should not be called for an updated dictionary word.");
    }),
    "היי"
  );
});
