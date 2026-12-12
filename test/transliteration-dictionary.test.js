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

// A stand-in for LibreTranslate: known phrases, otherwise no Hebrew.
function fakeLibre(translations) {
  const calls = [];
  const translate = async (text) => {
    calls.push(text);
    if (Object.prototype.hasOwnProperty.call(translations, text)) return translations[text];
    const error = new Error("LibreTranslate לא החזיר טקסט בעברית.");
    error.code = "NO_HEBREW";
    throw error;
  };
  return { calls, translate };
}

test("translates the whole message first, then applies the dictionary", async () => {
  const dictionary = parseTransliterationDictionary({
    الاحتلال: { transliteration: "אלאִחְתִלַאל", translation: "הכיבוש" },
  });
  const libre = fakeLibre({
    "اقتحام قوات الاحتلال لمدينة جنين": "פשיטת כוחות הכיבוש הישראלי על העיר ג׳נין",
    "الاحتلال": "הכיבוש הישראלי",
  });

  const result = await translateWithDictionary(
    "اقتحام قوات الاحتلال لمدينة جنين",
    dictionary,
    libre.translate,
    { wordCache: new Map() }
  );

  assert.equal(result, "פשיטת כוחות הכיבוש על העיר ג׳נין");
  assert.deepEqual(libre.calls, ["اقتحام قوات الاحتلال لمدينة جنين", "الاحتلال"]);
});

test("words not in the dictionary keep the LibreTranslate translation", async () => {
  const libre = fakeLibre({ "خبر عاجل": "ידיעה דחופה" });
  const result = await translateWithDictionary(
    "خبر عاجل",
    parseTransliterationDictionary({}),
    libre.translate,
    { wordCache: new Map() }
  );
  assert.equal(result, "ידיעה דחופה");
  assert.deepEqual(libre.calls, ["خبر عاجل"]);
});

test("replaces a dictionary word that has a Hebrew prefix attached", async () => {
  const dictionary = parseTransliterationDictionary({
    الجيش: { transliteration: "אלגֵ׳יש", translation: "צה״ל" },
  });
  const libre = fakeLibre({
    "انسحب الجيش": "והצבא נסוג",
    "الجيش": "הצבא",
  });
  const result = await translateWithDictionary("انسحب الجيش", dictionary, libre.translate, {
    wordCache: new Map(),
  });
  // "ו" stays, "הצבא" is not matched inside a longer word.
  assert.equal(result, "וצה״ל נסוג");
});

test("does not replace inside other words or replace a replacement again", async () => {
  const dictionary = parseTransliterationDictionary({
    بيت: { transliteration: "בֵּית", translation: "בית מגורים" },
    منزل: { transliteration: "מַנְזִל", translation: "בית" },
  });
  const libre = fakeLibre({
    "بيت منزل": "בית ביתי בית",
    "بيت": "בית",
    "منزل": "בית",
  });
  const result = await translateWithDictionary("بيت منزل", dictionary, libre.translate, {
    wordCache: new Map(),
  });
  assert.equal(result, "בית מגורים ביתי בית מגורים");
});

test("asks LibreTranslate about each dictionary word only once", async () => {
  const dictionary = parseTransliterationDictionary({
    الاحتلال: { transliteration: "אלאִחְתִלַאל", translation: "הכיבוש" },
  });
  const libre = fakeLibre({
    "الاحتلال": "הכיבוש הישראלי",
    "قوات الاحتلال": "כוחות הכיבוש הישראלי",
    "جيش الاحتلال": "צבא הכיבוש הישראלי",
  });
  const wordCache = new Map();
  assert.equal(
    await translateWithDictionary("قوات الاحتلال", dictionary, libre.translate, { wordCache }),
    "כוחות הכיבוש"
  );
  assert.equal(
    await translateWithDictionary("جيش الاحتلال", dictionary, libre.translate, { wordCache }),
    "צבא הכיבוש"
  );
  assert.deepEqual(libre.calls, ["قوات الاحتلال", "الاحتلال", "جيش الاحتلال"]);
});

test("a dictionary word LibreTranslate cannot translate alone is left as translated", async () => {
  const dictionary = parseTransliterationDictionary({
    صلى: { transliteration: "צַלַּא", translation: "התפלל" },
  });
  const libre = fakeLibre({ "صلى الله عليه وسلم": "עליו השלום" });
  const result = await translateWithDictionary(
    "صلى الله عليه وسلم",
    dictionary,
    libre.translate,
    { wordCache: new Map() }
  );
  assert.equal(result, "עליו השלום");
});

test("fails when the whole message gets no Hebrew or LibreTranslate is unreachable", async () => {
  await assert.rejects(
    translateWithDictionary("صلى", parseTransliterationDictionary({}), fakeLibre({}).translate, {
      wordCache: new Map(),
    }),
    /לא החזיר טקסט בעברית/
  );
  await assert.rejects(
    translateWithDictionary("صلى", parseTransliterationDictionary({}), async () => {
      throw new Error("לא ניתן להתחבר ל-LibreTranslate");
    }),
    /לא ניתן להתחבר/
  );
});

test("keeps surrounding whitespace and skips text without letters", async () => {
  const libre = fakeLibre({ "خبر": "ידיעה" });
  assert.equal(
    await translateWithDictionary("\n خبر \n", parseTransliterationDictionary({}), libre.translate),
    "\n ידיעה \n"
  );
  assert.equal(
    await translateWithDictionary("🌸 123", parseTransliterationDictionary({}), libre.translate),
    "🌸 123"
  );
});
