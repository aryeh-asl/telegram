const assert = require("node:assert/strict");
const test = require("node:test");
const {
  parseTransliterationDictionary,
  transliterateArabicToHebrew,
  translateWithDictionary,
} = require("../telegram-agent");

test("loads Hebrew transliteration and translation for Arabic words", () => {
  const dictionary = parseTransliterationDictionary({
    "مَرْحَبَا": {
      transliteration: "מַרְחַבָּא",
      translation: "שלום",
    },
  });

  assert.equal(transliterateArabicToHebrew("مرحبا", dictionary), "מַרְחַבָּא");
});

test("keeps legacy transliteration-only entries working", () => {
  const dictionary = parseTransliterationDictionary({
    مرحبا: "מַרְחַבָּא",
  });

  assert.equal(dictionary.get("مرحبا").translation, "");
  assert.equal(transliterateArabicToHebrew("مرحبا", dictionary), "מַרְחַבָּא");
});

test("requires a Hebrew translation in new dictionary entries", () => {
  assert.throws(
    () =>
      parseTransliterationDictionary({
        مرحبا: { transliteration: "מַרְחַבָּא", translation: "" },
      }),
    /התרגום/
  );
  assert.throws(
    () =>
      parseTransliterationDictionary({
        مرحبا: { transliteration: "מַרְחַבָּא", translation: "hello" },
      }),
    /התרגום/
  );
});

test("uses saved translations and translates only remaining text", async () => {
  const dictionary = parseTransliterationDictionary({
    مرحبا: {
      transliteration: "מַרְחַבָּא",
      translation: "שלום",
    },
  });
  const translatedSegments = [];
  const result = await translateWithDictionary(
    "مرحبا، جديد",
    dictionary,
    async (segment) => {
      translatedSegments.push(segment);
      return "، חדש";
    }
  );

  assert.equal(result, "שלום، חדש");
  assert.deepEqual(translatedSegments, ["، جديد"]);
});

test("does not call the translator for a message fully covered by the dictionary", async () => {
  const dictionary = parseTransliterationDictionary({
    مرحبا: { transliteration: "מַרְחַבָּא", translation: "שלום" },
  });
  let translatorCalled = false;
  const result = await translateWithDictionary("مرحبا!", dictionary, async () => {
    translatorCalled = true;
    return "";
  });

  assert.equal(result, "שלום!");
  assert.equal(translatorCalled, false);
});

test("preserves spaces around translated text next to dictionary words", async () => {
  const dictionary = parseTransliterationDictionary({
    مرحبا: { transliteration: "מַרְחַבָּא", translation: "שלום" },
  });
  const translatedSegments = [];
  const result = await translateWithDictionary(
    "مرحبا جديد",
    dictionary,
    async (segment) => {
      translatedSegments.push(segment);
      return "חדש";
    }
  );

  assert.equal(result, "שלום חדש");
  assert.deepEqual(translatedSegments, ["جديد"]);
});
