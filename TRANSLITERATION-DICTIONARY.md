# Arabic transliteration and translation dictionary

Edit `transliteration-dictionary.json` as a JSON object. Each key is one Arabic word. Give it both a Hebrew-script transliteration and a Hebrew translation:

```json
{
  "مرحبا": {
    "transliteration": "מַרְחַבָּא",
    "translation": "שלום"
  }
}
```

When a message contains a dictionary word, the bot uses its saved translation for that word and LibreTranslate for the remaining text. Its saved transliteration is used in the phonetic line. Both Hebrew fields are required for new object entries.

Arabic vowel marks and tatweel are ignored when matching, so a correction applies whether the source word has vowel marks or not. Matching is for the whole word; add separate entries for different word forms.

The bot reads this file whenever it transliterates or translates a message, so saved edits take effect without restarting it. Existing string entries such as `"مرحبا": "מַרְחַבָּא"` remain supported as transliteration-only entries; update them to the object format to add a translation.

You can also manage entries in the local browser interface: open the manager URL printed in the terminal while the bot is running, then choose **מילון ערבית–עברית**. The interface supports adding, editing, and deleting entries. Edits apply to messages translated after the change; already prepared or sent messages are not rewritten.
