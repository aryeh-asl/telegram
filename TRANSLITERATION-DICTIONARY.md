# Arabic transliteration and translation dictionary

Edit `transliteration-dictionary.json` as a JSON object. Each key is one Arabic word, or a phrase of up to 8 Arabic words separated by single spaces (for example `"قوات الاحتلال"`). Words and phrases match regardless of diacritics, and a phrase also matches when its words are separated by a line break in the message, but not by punctuation. When a message contains a phrase from the dictionary, the phrase is used before the single words inside it, for both the transliteration and the translation, and words inside a translated phrase are not collected as new unknown words. Give it both a Hebrew-script transliteration and a Hebrew translation:

```json
{
  "مرحبا": {
    "transliteration": "מַרְחַבָּא",
    "translation": "שלום"
  }
}
```

Each message is translated as a whole by LibreTranslate first, so sentences read naturally. Then the dictionary is applied: for every dictionary word in the message, the bot asks LibreTranslate how it translates that word alone (asked once per word while the bot runs), finds that translation in the full translation, and replaces it with the dictionary's translation, also when a Hebrew prefix such as ו, ה or ב is attached. Words that are not in the dictionary keep LibreTranslate's translation. If LibreTranslate rendered a word differently inside the sentence than on its own, it cannot be found and keeps LibreTranslate's translation. Its saved transliteration is used in the phonetic line. Both Hebrew fields are required for new object entries.

Arabic vowel marks and tatweel are ignored when matching, so a correction applies whether the source word has vowel marks or not. Matching is for the whole word; add separate entries for different word forms.

Entries with `"approved": false` are still used by the bot and appear with an asterisk in the manager. They may temporarily have an empty translation; edit the entry to add a Hebrew translation, then use **אשר** to approve it. Entries without this field are treated as approved.

The bot reads this file whenever it transliterates or translates a message, so saved edits take effect without restarting it. Existing string entries such as `"مرحبا": "מַרְחַבָּא"` remain supported as transliteration-only entries; update them to the object format to add a translation.

When a new source message contains an Arabic word with no usable dictionary translation, the agent adds it to the dictionary with an automatic Hebrew transliteration and an unapproved marker (`*`), then asks LibreTranslate for a word-level translation. The entry is still used by the bot while it awaits review. If the word-level request fails, its starred entry remains without a translation and is retried when it appears again.

You can also manage entries in the local browser interface: open the manager URL printed in the terminal while the bot is running, then choose **מילון ערבית–עברית**. The interface supports adding, editing, and deleting entries. Edits apply to messages translated after the change; already prepared or sent messages are not rewritten.

In the **קבוצות מקור** tab, set the message sending interval in minutes (1–1440). Changes apply immediately and are saved locally in `telegram-settings.json`. Each Hebrew transliteration and translation is sent as a reply to the forwarded source message in each destination chat.

In the **קבוצות יעד** tab, add or remove destination groups. Every message is forwarded to all of them. The list is saved locally in `telegram-destinations.json`; on first run it is filled from `TELEGRAM_DESTINATION_URL`. Progress is saved per destination, so a group that fails is retried on the next send without resending to the others.

If a message cannot be sent (for example, LibreTranslate returns no Hebrew text, or a group refuses the message), it stops in the queue instead of being retried automatically. The control panel and the manager page then show a link to the **הודעות שנכשלו** window (`/held` on the manager port), which opens separately. For each message it shows the source, the Arabic text, the error, and which groups already received it. You can retry it, type the Hebrew translation yourself, send it without a translation, or delete it from the queue. A released message is sent at the next scheduled send, only to the groups that have not received it.

For browser-based system control on Windows, double-click `start-telegram-system.bat`. It opens the local control panel at `http://127.0.0.1:8764/`. Select **הפעל את כל המערכת** to start LibreTranslate and the Telegram forwarder, or start/stop either service separately. The panel shows service readiness, errors, local dictionary counts, the countdown to the next send, and the number of queued messages; it also guides Telegram sign-in in the browser if needed. The dictionary manager link appears when Telegram is ready. The groups/dictionary manager keeps the countdown and queue visible while switching tabs and includes a link back to the control panel. Use **עצור שירותים שהופעלו כאן** to stop processes started by the panel. Keep its command window open while using the panel; closing that window stops the locally managed services. Services that were already running outside the panel are detected but are not stopped by it.

Use the **סדר לפי** selector to sort dictionary entries by Hebrew transliteration or Arabic spelling. The choice is remembered in the browser.

## Optional PythonAnywhere synchronization

The local JSON file remains the offline cache. To edit the shared dictionary from anywhere, deploy the authenticated service in [`pythonanywhere/README.md`](./pythonanywhere/README.md), then set `DICTIONARY_API_URL` and `DICTIONARY_API_TOKEN` in the local `.env`. The Telegram agent seeds a newly created cloud dictionary from the local JSON file, then synchronizes local and remote changes every 30 seconds. The local manager shows the sync state. If both copies change the same word while offline, the local value wins and the agent logs the conflict; changes to different words are merged.

The Telegram control panel is bound to the local computer only. Because browsers cannot start local programs directly, launch the panel once with the batch file; all subsequent service controls are available in the browser.

LibreTranslate is a separate local service and does not start automatically with the Telegram agent. On Windows, run `npm.cmd run libretranslate` in a second terminal and keep it open while the agent is running. It serves only the local API at `127.0.0.1:5001`; the web UI is disabled. The dictionary manager is a separate service on port `8765`. Each message is translated by LibreTranslate as a whole, and then dictionary translations replace LibreTranslate's for the words they cover. If you use another LibreTranslate server, set `LIBRETRANSLATE_URL` in `.env`.
