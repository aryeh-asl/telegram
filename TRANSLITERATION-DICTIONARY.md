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

When a message contains a dictionary word, the bot uses its saved translation for that word and LibreTranslate for the remaining text. Its saved transliteration is used in the phonetic line. Manually entered object entries require both Hebrew fields. Automatically collected, unapproved entries may temporarily have an empty translation if LibreTranslate is unavailable; the message-level translation is then used as a fallback.

Arabic vowel marks and tatweel are ignored when matching, so a correction applies whether the source word has vowel marks or not. Matching is for the whole word; add separate entries for different word forms.

The bot reads this file whenever it transliterates or translates a message, so saved edits take effect without restarting it. Existing string entries such as `"مرحبا": "מַרְחַבָּא"` remain supported as transliteration-only entries; update them to the object format to add a translation.

You can also manage entries in the local browser interface: open the manager URL printed in the terminal while the bot is running, then choose **מילון ערבית–עברית**. The interface supports adding, editing, and deleting entries. Edits apply to messages translated after the change; already prepared or sent messages are not rewritten.

When the bot encounters a previously unseen Arabic single word, it immediately adds an active dictionary entry with an automatically generated transliteration and marks it as unapproved. The entry is used at once, even before review. An asterisk (`*`) next to a word in the manager identifies entries that have not been approved. The bot tries to fill in a Hebrew translation using LibreTranslate; if that fails, the word remains active for transliteration and falls back to translating the message normally. Edit the word, transliteration, or translation in the dictionary form, then choose **אשר** on the entry to remove the unapproved mark. Arabic vowel marks and tatweel are ignored when detecting duplicates.

Use the **סדר לפי** selector to sort dictionary entries by Hebrew transliteration or Arabic spelling. The choice is remembered in the browser.
