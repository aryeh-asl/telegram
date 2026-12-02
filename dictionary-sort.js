function sortDictionaryEntries(entries, order) {
  const sortBy = order === "arabic" ? "word" : "transliteration";
  const primaryCollator = new Intl.Collator(sortBy === "word" ? "ar" : "he", {
    sensitivity: "base",
  });
  const arabicCollator = new Intl.Collator("ar", { sensitivity: "base" });
  return [...entries].sort(
    (left, right) =>
      primaryCollator.compare(left[sortBy], right[sortBy]) ||
      arabicCollator.compare(left.word, right.word)
  );
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { sortDictionaryEntries };
}
if (typeof window !== "undefined") {
  window.sortDictionaryEntries = sortDictionaryEntries;
}
