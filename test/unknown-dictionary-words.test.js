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

test("adds unseen words to the active dictionary and translates each normalized word once", async (t) => {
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
    await translateWithDictionary("خبر", activeDictionary, async () => {
      throw new Error("Dictionary translation should be used.");
    }),
    "ידיעה"
  );
});

test("retains an unapproved usable entry when translation fails and retries later", async (t) => {
  const dictionaryFile = createDictionaryFile(t);
  const dictionary = loadTransliterationDictionary(dictionaryFile);
  const errors = [];
  await collectUnknownDictionaryWords("مدينة", dictionary, {
    dictionaryFile,
    translateWord: async () => {
      throw new Error("LibreTranslate unavailable");
    },
    transliterateWord: () => "מַדִינָה",
    logger: { error: (message) => errors.push(message) },
  });

  assert.deepEqual(listTransliterationDictionaryEntries(dictionaryFile), [
    {
      word: "مدينة",
      transliteration: "מַדִינָה",
      translation: "",
      approved: false,
    },
  ]);
  assert.equal(errors.length, 1);
  assert.equal(addUnapprovedDictionaryEntry(dictionaryFile, {
    word: "مَدِينَة",
    transliteration: "מַדִינָה",
  }), false);

  const retryDictionary = loadTransliterationDictionary(dictionaryFile);
  await collectUnknownDictionaryWords("مدينة", retryDictionary, {
    dictionaryFile,
    translateWord: async () => "עיר",
    transliterateWord: () => "מַדִינָה",
    logger: { error: (message) => errors.push(message) },
  });
  assert.equal(listTransliterationDictionaryEntries(dictionaryFile)[0].translation, "עיר");
});

test("does not overwrite manual corrections and requires Hebrew translation to approve", (t) => {
  const dictionaryFile = createDictionaryFile(t);
  addUnapprovedDictionaryEntry(dictionaryFile, {
    word: "خبر",
    transliteration: "חַ׳בַּר",
  });
  assert.throws(
    () => approveDictionaryEntry(dictionaryFile, "خبر"),
    /להוסיף תרגום/
  );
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
