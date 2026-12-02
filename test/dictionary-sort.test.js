const assert = require("node:assert/strict");
const test = require("node:test");
const { sortDictionaryEntries } = require("../dictionary-sort");

const entries = [
  { word: "خبر", transliteration: "א׳בַּר", translation: "חדשות" },
  { word: "بيت", transliteration: "זַיְת", translation: "בית" },
  { word: "مدينة", transliteration: "מַדִינָה", translation: "עיר" },
];

test("sorts dictionary entries by Hebrew transliteration", () => {
  assert.deepEqual(
    sortDictionaryEntries(entries, "hebrew").map((entry) => entry.word),
    ["خبر", "بيت", "مدينة"]
  );
});

test("sorts dictionary entries by Arabic word without mutating the input", () => {
  assert.deepEqual(
    sortDictionaryEntries(entries, "arabic").map((entry) => entry.word),
    ["بيت", "خبر", "مدينة"]
  );
  assert.equal(entries[0].word, "خبر");
});
