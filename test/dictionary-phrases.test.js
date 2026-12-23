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
  addTransliterationDictionaryEntry,
  findDictionaryMatches,
  listTransliterationDictionaryEntries,
  loadTransliterationDictionary,
  parseTransliterationDictionary,
} = require("../transliteration-dictionary");

function createDictionaryFile(t, entries = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-phrases-"));
  const filePath = path.join(directory, "dictionary.json");
  fs.writeFileSync(filePath, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return filePath;
}

const phraseDictionary = () => parseTransliterationDictionary({
  "قوات الاحتلال": { transliteration: "קֻוַּאת אלאִחְתִלַאל", translation: "צה״ל" },
  الاحتلال: { transliteration: "אלאִחְתִלַאל", translation: "הכיבוש" },
  جنين: { transliteration: "גֶ׳נִין", translation: "ג׳נין" },
});

test("accepts phrases of up to 8 words and rejects other keys", () => {
  assert.equal(phraseDictionary().get("قوات الاحتلال").translation, "צה״ל");
  assert.doesNotThrow(() => parseTransliterationDictionary({
    "ا ب ت ث ج ح خ د": { transliteration: "א", translation: "א" },
  }));
  for (const key of ["ا ب ت ث ج ح خ د ذ", "قوات-الاحتلال", " قوات", "قوات, الاحتلال"]) {
    assert.throws(
      () => parseTransliterationDictionary({ [key]: { transliteration: "א", translation: "א" } }),
      /מילה או ביטוי/,
      key
    );
  }
  // The same phrase with other diacritics or spacing is a duplicate.
  assert.throws(
    () => parseTransliterationDictionary({
      "قوات الاحتلال": { transliteration: "א", translation: "א" },
      "قُوَّات  الاحتلال": { transliteration: "א", translation: "א" },
    }),
    /כמה ערכים/
  );
});

test("adding a phrase from the manager collapses extra spaces", (t) => {
  const filePath = createDictionaryFile(t);
  addTransliterationDictionaryEntry(filePath, {
    word: "  قوات   الاحتلال ",
    transliteration: "קֻוַּאת אלאִחְתִלַאל",
    translation: "צה״ל",
  });
  assert.equal(listTransliterationDictionaryEntries(filePath)[0].word, "قوات الاحتلال");
});

test("finds the longest phrase first, across diacritics and line breaks", () => {
  const dictionary = phraseDictionary();
  const matches = findDictionaryMatches("اقتحام قُوّات\nالاحتلال جنين، والاحتلال", dictionary);
  assert.deepEqual(
    matches.map((match) => [match.text, match.key]),
    [
      ["قُوّات\nالاحتلال", "قوات الاحتلال"],
      ["جنين", "جنين"],
    ]
  );
  // Words separated by punctuation are not a phrase.
  assert.deepEqual(
    findDictionaryMatches("قوات، الاحتلال", dictionary).map((match) => match.key),
    ["الاحتلال"]
  );
});

test("transliterates a phrase with its own transliteration", () => {
  assert.equal(
    transliterateArabicToHebrew("قوات الاحتلال في جنين", phraseDictionary()),
    "קֻוַּאת אלאִחְתִלַאל פִי גֶ׳נִין"
  );
});

test("translates a phrase as a whole, before the single words in it", async () => {
  const calls = [];
  const libre = {
    "دخلت قوات الاحتلال جنين": "כוחות הכיבוש הישראלי נכנסו לג׳נין",
    "قوات الاحتلال": "כוחות הכיבוש הישראלי",
    "جنين": "ג׳נין",
  };
  const result = await translateWithDictionary(
    "دخلت قوات الاحتلال جنين",
    phraseDictionary(),
    async (text) => {
      calls.push(text);
      return libre[text];
    },
    { wordCache: new Map() }
  );
  assert.equal(result, "צה״ל נכנסו לג׳נין");
  assert.deepEqual(calls, ["دخلت قوات الاحتلال جنين", "قوات الاحتلال", "جنين"]);
});

test("a phrase without a translation does not hide the single words in it", async () => {
  const dictionary = parseTransliterationDictionary({
    "قوات الاحتلال": { transliteration: "קֻוַּאת אלאִחְתִלַאל", translation: "", approved: false },
    الاحتلال: { transliteration: "אלאִחְתִלַאל", translation: "הכיבוש" },
  });
  const libre = {
    "قوات الاحتلال": "כוחות הכיבוש הישראלי",
    "الاحتلال": "הכיבוש הישראלי",
  };
  const result = await translateWithDictionary(
    "قوات الاحتلال",
    dictionary,
    async (text) => libre[text],
    { wordCache: new Map() }
  );
  assert.equal(result, "כוחות הכיבוש");
});

test("words inside a known phrase are not added as unknown words", async (t) => {
  const dictionaryFile = createDictionaryFile(t, {
    "صلى الله عليه وسلم": { transliteration: "צַלַּא אַללָה עַלַיְהִ וַסַלַּם", translation: "עליו השלום" },
  });
  await collectUnknownDictionaryWords(
    "قال رسول الله صلى الله عليه وسلم",
    loadTransliterationDictionary(dictionaryFile),
    {
      dictionaryFile,
      translateWord: async () => "מילה",
      transliterateWord: () => "מִלָּה",
      logger: { error: assert.fail, log() {} },
      reportedWords: new Set(),
    }
  );
  // "الله" outside the phrase is still collected; the phrase's words are not.
  assert.deepEqual(
    listTransliterationDictionaryEntries(dictionaryFile).map((entry) => entry.word).sort(),
    ["الله", "رسول", "صلى الله عليه وسلم", "قال"].sort()
  );
});
