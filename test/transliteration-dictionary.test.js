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

function noHebrew() {
  const error = new Error("LibreTranslate לא החזיר טקסט בעברית.");
  error.code = "NO_HEBREW";
  return error;
}

test("keeps a short untranslated piece instead of failing the whole message", async () => {
  const dictionary = parseTransliterationDictionary({
    الله: { transliteration: "אַללָה", translation: "אלוהים" },
  });
  const result = await translateWithDictionary(
    "صلى الله عليه وسلم",
    dictionary,
    async (segment) => {
      if (segment === "صلى") throw noHebrew();
      return "עליו השלום";
    }
  );

  assert.equal(result, "صلى אלוהים עליו השלום");
});

test("still fails when no part of the message comes back in Hebrew", async () => {
  const dictionary = parseTransliterationDictionary({});
  await assert.rejects(
    translateWithDictionary("صلى", dictionary, async () => {
      throw noHebrew();
    }),
    /לאף חלק מההודעה/
  );
});

test("still fails when LibreTranslate cannot be reached", async () => {
  const dictionary = parseTransliterationDictionary({
    الله: { transliteration: "אַללָה", translation: "אלוהים" },
  });
  await assert.rejects(
    translateWithDictionary("صلى الله", dictionary, async () => {
      throw new Error("לא ניתן להתחבר ל-LibreTranslate");
    }),
    /לא ניתן להתחבר/
  );
});
