const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  collectUnknownDictionaryWords,
  transliterateArabicToHebrew,
  translateWithDictionary,
} = require("../telegram-agent");
const {
  approveDictionaryEntry,
  addUnapprovedDictionaryEntry,
  listTransliterationDictionaryEntries,
  loadTransliterationDictionary,
  updateDictionaryTranslation,
} = require("../transliteration-dictionary");

function createDictionaryFile(t, entries = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-auto-dictionary-"));
  const filePath = path.join(directory, "dictionary.json");
  fs.writeFileSync(filePath, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return filePath;
}

test("adds unknown words as unapproved entries and translates normalized words once", async (t) => {
  const dictionaryFile = createDictionaryFile(t, {
    مرحبا: { transliteration: "מַרְחַבָּא", translation: "שלום" },
  });
  const dictionary = loadTransliterationDictionary(dictionaryFile);
  const translatedWords = [];
  const errors = [];

  await collectUnknownDictionaryWords("مرحبا، خبر خَبَر", dictionary, {
    dictionaryFile,
    translateWord: async (word) => {
      translatedWords.push(word);
      return "ידיעה";
    },
    transliterateWord: () => "חַ׳בַּר",
    logger: { error: (message) => errors.push(message) },
  });

  const entries = listTransliterationDictionaryEntries(dictionaryFile);
  assert.deepEqual(entries.map((entry) => entry.word), ["مرحبا", "خبر"]);
  assert.deepEqual(translatedWords, ["خبر"]);
  assert.deepEqual(entries[1], {
    word: "خبر",
    transliteration: "חַ׳בַּר",
    translation: "ידיעה",
    approved: false,
  });
  assert.equal(errors.length, 0);

  const activeDictionary = loadTransliterationDictionary(dictionaryFile);
  assert.equal(transliterateArabicToHebrew("خبر", activeDictionary), "חַ׳בַּר");
  assert.equal(
    await translateWithDictionary("خبر", activeDictionary, async () => "חדשות", {
      wordCache: new Map(),
    }),
    "ידיעה"
  );
});

test("keeps a starred entry when word translation fails and retries it on later messages", async (t) => {
  const dictionaryFile = createDictionaryFile(t);
  const dictionary = loadTransliterationDictionary(dictionaryFile);
  const errors = [];
  const notes = [];
  const reportedWords = new Set();
  const failingRun = (text) => collectUnknownDictionaryWords(
    text,
    loadTransliterationDictionary(dictionaryFile),
    {
      dictionaryFile,
      translateWord: async () => {
        throw new Error("LibreTranslate unavailable");
      },
      transliterateWord: () => "מַדִינָה",
      logger: { error: (message) => errors.push(message), log: (message) => notes.push(message) },
      reportedWords,
    }
  );

  await failingRun("مدينة");

  assert.deepEqual(listTransliterationDictionaryEntries(dictionaryFile), [
    {
      word: "مدينة",
      transliteration: "מַדִינָה",
      translation: "",
      approved: false,
    },
  ]);
  // A failed word translation is a note, not an error.
  assert.equal(errors.length, 0);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /נוספה למילון בלי תרגום/);

  // The same word in later messages: not "added" again, and reported once.
  await failingRun("مدينة");
  await failingRun("مَدِينَة");
  assert.equal(listTransliterationDictionaryEntries(dictionaryFile).length, 1);
  assert.equal(notes.length, 1);

  // A word that was already in the dictionary is reported as such.
  const otherRun = new Set();
  await collectUnknownDictionaryWords("مدينة", loadTransliterationDictionary(dictionaryFile), {
    dictionaryFile,
    translateWord: async () => {
      throw new Error("LibreTranslate unavailable");
    },
    transliterateWord: () => "מַדִינָה",
    logger: { error: (message) => errors.push(message), log: (message) => notes.push(message) },
    reportedWords: otherRun,
  });
  assert.equal(notes.length, 2);
  assert.match(notes[1], /כבר נמצאת במילון בלי תרגום/);
  assert.equal(errors.length, 0);

  assert.equal(addUnapprovedDictionaryEntry(dictionaryFile, {
    word: "مَدِينَة",
    transliteration: "מַדִינָה",
  }), false);

  await collectUnknownDictionaryWords(
    "مدينة",
    loadTransliterationDictionary(dictionaryFile),
    {
      dictionaryFile,
      translateWord: async () => "עיר",
      transliterateWord: () => "מַדִינָה",
      logger: { error: (message) => errors.push(message) },
    }
  );
  assert.equal(listTransliterationDictionaryEntries(dictionaryFile)[0].translation, "עיר");
});

test("does not overwrite manual corrections and requires a translation before approval", (t) => {
  const dictionaryFile = createDictionaryFile(t);
  addUnapprovedDictionaryEntry(dictionaryFile, {
    word: "خبر",
    transliteration: "חַ׳בַּר",
  });
  assert.throws(() => approveDictionaryEntry(dictionaryFile, "خبر"), /להוסיף תרגום/);
  assert.equal(updateDictionaryTranslation(dictionaryFile, "خبر", "ידיעה ידנית"), true);
  assert.equal(updateDictionaryTranslation(dictionaryFile, "خبر", "תרגום אוטומטי"), false);
  assert.equal(approveDictionaryEntry(dictionaryFile, "خبر").word, "خبر");
  assert.deepEqual(listTransliterationDictionaryEntries(dictionaryFile)[0], {
    word: "خبر",
    transliteration: "חַ׳בַּר",
    translation: "ידיעה ידנית",
    approved: true,
  });
});
