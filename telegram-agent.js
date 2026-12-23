require("dotenv").config();

const fs = require("fs");
const path = require("path");
const readline = require("readline/promises");
const { stdin, stdout } = require("process");
const { TelegramClient, Api } = require("teleproto");
const { getInputChannel, getPeerId } = require("teleproto/Utils");
const { StringSession } = require("teleproto/sessions");
const { NewMessage } = require("teleproto/events");
const { createDictionaryCloudSync } = require("./dictionary-cloud-sync");
const {
  createSourceManagerServer,
  loadIntervalMinutes,
  loadSourceUrls,
  normalizeSourceUrl,
  preservePendingSourceUrl,
  saveIntervalMinutes,
  saveSourceUrls,
  sourceKey,
} = require("./telegram-source-manager");
const {
  approveDictionaryEntry,
  addTransliterationDictionaryEntry: addDictionaryEntry,
  addUnapprovedDictionaryEntry,
  findDictionaryMatches,
  listTransliterationDictionaryEntries: listDictionaryEntries,
  loadTransliterationDictionary: loadDictionaryFromFile,
  normalizeArabicWord,
  parseTransliterationDictionary,
  removeTransliterationDictionaryEntry: removeDictionaryEntry,
  updateDictionaryTranslation,
  updateTransliterationDictionaryEntry: updateDictionaryEntry,
} = require("./transliteration-dictionary");

const STATE_FILE = path.join(__dirname, "telegram-state.json");
const SESSION_FILE = path.join(__dirname, ".telegram-session");
const SOURCE_FILE = path.join(__dirname, "telegram-sources.json");
const DESTINATION_FILE = path.join(__dirname, "telegram-destinations.json");
const SETTINGS_FILE = path.join(__dirname, "telegram-settings.json");
const SOURCE_MANAGER_PAGE = path.join(__dirname, "telegram-source-manager.html");
const SOURCE_MANAGER_CLIENT = path.join(__dirname, "telegram-source-manager-client.js");
const SYSTEM_CONTROL_PORT = Number(process.env.TELEGRAM_CONTROL_PORT || 8764);
const DICTIONARY_SORT_SCRIPT = path.join(__dirname, "dictionary-sort.js");
// Maps single Arabic words to their Hebrew-script transliterations and translations.
const TRANSLITERATION_DICTIONARY_FILE = path.join(__dirname, "transliteration-dictionary.json");
const ENV_SOURCE_URLS = (process.env.TELEGRAM_SOURCE_URLS || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const ENV_DESTINATION_URLS = (process.env.TELEGRAM_DESTINATION_URL || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const DEFAULT_INTERVAL_MINUTES = Number(process.env.TELEGRAM_INTERVAL_MINUTES || 10);
const SOURCE_MANAGER_PORT = Number(process.env.TELEGRAM_MANAGER_PORT || 8765);
const LIBRETRANSLATE_URL = (
  process.env.LIBRETRANSLATE_URL || "http://127.0.0.1:5001"
).replace(/\/+$/, "");
const ARABIC_TO_HEBREW = {
  "ء": "א",
  "آ": "א",
  "أ": "א",
  "ؤ": "א",
  "إ": "א",
  "ئ": "א",
  "ا": "א",
  "ٱ": "א",
  "ب": "ב",
  "ة": "ה",
  "ت": "ת",
  "ث": "ת׳",
  "ج": "ג׳",
  "ح": "ח",
  "خ": "ח׳",
  "د": "ד",
  "ذ": "ד׳",
  "ر": "ר",
  "ز": "ז",
  "س": "ס",
  "ش": "ש",
  "ص": "צ",
  "ض": "ד׳",
  "ط": "ט",
  "ظ": "ז׳",
  "ع": "ע",
  "غ": "ע׳",
  "ف": "פ",
  "ق": "ק",
  "ك": "כ",
  "ل": "ל",
  "م": "מ",
  "ن": "נ",
  "ه": "ה",
  "و": "ו",
  "ى": "א",
  "ي": "י",
  "پ": "פ",
  "چ": "צ׳",
  "ژ": "ז׳",
  "گ": "ג",
  "ک": "כ",
  "ی": "י",
  "ﷲ": "אללה",
};
const ARABIC_VOWELS = {
  "ً": "ַן",
  "ٌ": "ֻן",
  "ٍ": "ִן",
  "َ": "ַ",
  "ُ": "ֻ",
  "ِ": "ִ",
  "ْ": "",
  "ٰ": "ָ",
};
const HEBREW_FINAL_LETTERS = {
  כ: "ך",
  מ: "ם",
  נ: "ן",
  פ: "ף",
  צ: "ץ",
};

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    return {
      pendingItems: [],
      failedItems: [],
      seenIds: [],
    };
  }
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return {
      pendingItems: Array.isArray(state.pendingItems) ? state.pendingItems : [],
      failedItems: Array.isArray(state.failedItems) ? state.failedItems : [],
      seenIds: Array.isArray(state.seenIds) ? state.seenIds : [],
    };
  } catch (error) {
    throw new Error(`לא ניתן לקרוא את מצב Telegram המקומי: ${error.message}`);
  }
}

function saveState(state) {
  state.seenIds = [...new Set(state.seenIds)].slice(-10000);
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
}

function loadTransliterationDictionary() {
  return loadDictionaryFromFile(TRANSLITERATION_DICTIONARY_FILE);
}

function parseTelegramLink(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    throw new Error(`קישור Telegram לא תקין: ${link}`);
  }
  if (!["t.me", "www.t.me", "telegram.me", "www.telegram.me"].includes(url.hostname.toLowerCase())) {
    throw new Error(`הקישור אינו קישור Telegram נתמך: ${link}`);
  }

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] === "joinchat" && parts[1]) return { inviteHash: parts[1] };
  if (parts[0] && parts[0].startsWith("+")) {
    return { inviteHash: parts[0].slice(1) };
  }
  if (parts[0] === "s" && parts[1] && /^[A-Za-z0-9_]{5,}$/.test(parts[1])) {
    return { username: parts[1] };
  }
  if (parts[0] && /^[A-Za-z0-9_]{5,}$/.test(parts[0])) {
    return { username: parts[0] };
  }
  if (parts[0] === "c") {
    throw new Error("קישור /c/ הוא קישור להודעה פנימית; יש להשתמש בקישור ציבורי או בקישור הזמנה של הקבוצה.");
  }
  throw new Error(`הקישור אינו שם משתמש או קישור הצטרפות מוכר: ${link}`);
}

async function joinTelegramLink(client, link) {
  const parsed = parseTelegramLink(link);
  if (parsed.inviteHash) {
    const invite = await client.invoke(new Api.messages.CheckChatInvite({ hash: parsed.inviteHash }));
    if (invite.className === "ChatInviteAlready") return invite.chat;

    const joined = await client.invoke(new Api.messages.ImportChatInvite({ hash: parsed.inviteHash }));
    const chat = joined.chats && joined.chats[0];
    if (!chat) throw new Error(`Telegram לא החזיר את הקבוצה לאחר הצטרפות: ${link}`);
    return chat;
  }

  const entity = await client.getEntity(parsed.username);
  try {
    await client.invoke(
      new Api.channels.JoinChannel({ channel: getInputChannel(entity) })
    );
  } catch (error) {
    if (!String(error.message).includes("USER_ALREADY_PARTICIPANT")) throw error;
  }
  return entity;
}

function groupPendingMessages(items) {
  const groups = new Map();
  for (const item of items) {
    const separator = String(item.id).lastIndexOf(":");
    const sourceId = item.sourceId || String(item.id).slice(0, separator);
    const messageId = Number(item.messageId || String(item.id).slice(separator + 1));
    if (!/^\d+$/.test(sourceId) || !Number.isSafeInteger(messageId) || messageId < 1) {
      throw new Error(`מזהה הודעת Telegram לא תקין: ${item.id}`);
    }

    if (!groups.has(sourceId)) groups.set(sourceId, { sourceId, items: [] });
    groups.get(sourceId).items.push({ ...item, messageId });
  }
  return [...groups.values()];
}

function listManagedSources(activeSources) {
  return [...activeSources.values()].map(({ link, name }) => ({ url: link, name }));
}

function isInvalidMessageIdError(error) {
  return /MESSAGE_ID_INVALID|provided message id is invalid/i.test(
    String(error && error.message ? error.message : error)
  );
}

async function translateToHebrew(text) {
  let response;
  try {
    response = await fetch(`${LIBRETRANSLATE_URL}/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        q: text,
        source: /\p{Script=Arabic}/u.test(text) ? "ar" : "auto",
        target: "he",
        format: "text",
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    const startupHint =
      LIBRETRANSLATE_URL === "http://127.0.0.1:5001"
        ? "הפעל את השירות בחלון נפרד באמצעות npm.cmd run libretranslate."
        : "בדוק ש-LibreTranslate פועל ושהכתובת LIBRETRANSLATE_URL נכונה.";
    throw new Error(
      `לא ניתן להתחבר ל-LibreTranslate ב-${LIBRETRANSLATE_URL}: ${error.message}. ${startupHint}`
    );
  }

  if (!response.ok) {
    throw new Error(`LibreTranslate החזיר HTTP ${response.status}.`);
  }

  const result = await response.json();
  if (typeof result.translatedText !== "string" || !result.translatedText.trim()) {
    throw new Error("LibreTranslate לא החזיר תרגום בעברית.");
  }
  const translation = result.translatedText.trim();
  if (!/\p{Script=Hebrew}/u.test(translation)) {
    const error = new Error("LibreTranslate לא החזיר טקסט בעברית.");
    error.code = "NO_HEBREW";
    throw error;
  }
  return translation;
}

// LibreTranslate's translation of single dictionary words, so each word is
// asked about once per run.
const singleWordTranslations = new Map();
const HEBREW_PREFIXES = "[והבלמשכ]{0,3}";

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Translates the whole message with LibreTranslate first, then applies the
// user's dictionary: for each dictionary word in the message, LibreTranslate's
// translation of that word is replaced by the dictionary's translation.
// Words that are not in the dictionary keep LibreTranslate's translation.
async function translateWithDictionary(
  text,
  dictionary = loadTransliterationDictionary(),
  translateSegment = translateToHebrew,
  { wordCache = singleWordTranslations } = {}
) {
  if (!/\p{L}/u.test(text)) return text;
  const leadingWhitespace = text.match(/^\s*/u)[0];
  const trailingWhitespace = text.match(/\s*$/u)[0];
  let translation = await translateSegment(text.trim());

  // Dictionary words and phrases in the message, longest phrase first.
  const dictionaryWords = new Map();
  for (const match of findDictionaryMatches(text, dictionary, (entry) => Boolean(entry.translation))) {
    if (!dictionaryWords.has(match.key)) {
      dictionaryWords.set(match.key, {
        word: match.text.replace(/\s+/gu, " "),
        translation: match.entry.translation,
      });
    }
  }

  const replacements = [];
  for (const [key, { word, translation: ownTranslation }] of dictionaryWords) {
    let machineWord = wordCache.get(key);
    if (machineWord === undefined) {
      try {
        machineWord = (await translateSegment(word)).replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");
      } catch (error) {
        if (error.code !== "NO_HEBREW") throw error;
        machineWord = "";
      }
      if (wordCache.size > 5000) wordCache.clear();
      wordCache.set(key, machineWord);
    }
    if (machineWord && machineWord !== ownTranslation) {
      replacements.push({ machineWord, ownTranslation });
    }
  }

  // Longer phrases first, and all at once, so a replacement is never
  // replaced again by a shorter word inside it.
  replacements.sort((first, second) => second.machineWord.length - first.machineWord.length);
  if (replacements.length) {
    const byWord = new Map(replacements.map((item) => [item.machineWord, item.ownTranslation]));
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{M}])(${HEBREW_PREFIXES})(${replacements
        .map((item) => escapeRegExp(item.machineWord))
        .join("|")})(?=$|[^\\p{L}\\p{M}])`,
      "gu"
    );
    translation = translation.replace(
      pattern,
      (_, before, prefix, machineWord) => before + prefix + byWord.get(machineWord)
    );
  }
  return leadingWhitespace + translation + trailingWhitespace;
}

// Words already reported as still lacking a translation, so a word that
// appears in many messages is reported once per run.
const reportedUntranslatedWords = new Set();

async function collectUnknownDictionaryWords(
  text,
  dictionary,
  {
    dictionaryFile,
    translateWord = translateToHebrew,
    transliterateWord = (word) => transliterateArabicToHebrew(word, dictionary),
    logger = console,
    reportedWords = reportedUntranslatedWords,
  }
) {
  // Words inside a dictionary phrase that has a translation are covered by
  // the phrase, so they are not added on their own.
  const coveredRanges = findDictionaryMatches(
    text,
    dictionary,
    (entry) => entry.approved !== false || Boolean(entry.translation)
  ).filter((match) => match.wordCount > 1);
  const words = [...text.matchAll(/[\p{L}\p{M}\u0640]+/gu)]
    .filter((match) => !coveredRanges.some(
      (range) => match.index >= range.start && match.index < range.end
    ))
    .map((match) => match[0]);
  const unknownWords = new Map();
  for (const word of words) {
    if (!/\p{Script=Arabic}/u.test(word)) continue;
    const key = normalizeArabicWord(word);
    const entry = dictionary.get(key);
    if (
      !key ||
      unknownWords.has(key) ||
      (entry && (entry.approved !== false || entry.translation))
    ) {
      continue;
    }
    unknownWords.set(key, word);
  }

  for (const word of unknownWords.values()) {
    try {
      const added = addUnapprovedDictionaryEntry(dictionaryFile, {
        word,
        transliteration: transliterateWord(word),
      });

      try {
        const translation = await translateWord(word);
        updateDictionaryTranslation(dictionaryFile, word, translation);
        reportedWords.delete(normalizeArabicWord(word));
      } catch (error) {
        // Not a system error: the word stays starred in the dictionary
        // without a translation, and is tried again in later messages.
        const key = normalizeArabicWord(word);
        if (added) {
          logger.log(
            `המילה "${word}" נוספה למילון בלי תרגום (מסומנת בכוכבית), כי התרגום האוטומטי נכשל: ${error.message}`
          );
          reportedWords.add(key);
        } else if (!reportedWords.has(key)) {
          logger.log(
            `המילה "${word}" כבר נמצאת במילון בלי תרגום, והתרגום האוטומטי נכשל שוב: ${error.message} אפשר להוסיף לה תרגום ידנית במילון.`
          );
          reportedWords.add(key);
        }
      }
    } catch (error) {
      logger.error(`לא ניתן להוסיף את המילה "${word}" למילון: ${error.message}`);
    }
  }
}

function getForwardedMessageId(messages) {
  const messageId = Array.isArray(messages) ? messages[0] && messages[0].id : undefined;
  if (!Number.isInteger(messageId) || messageId < 1) {
    throw new Error("Telegram לא החזיר מזהה להודעה שהועברה.");
  }
  return messageId;
}

function sendSupplementReply(client, destination, message, replyToMessageId) {
  if (!Number.isInteger(replyToMessageId) || replyToMessageId < 1) {
    throw new Error("לא ניתן להשיב לתרגום בלי מזהה ההודעה המקורית ביעד.");
  }
  return client.sendMessage(destination, {
    message,
    replyTo: replyToMessageId,
  });
}

// Moves the progress of a message queued before multiple destinations existed
// to the destination it was being sent to.
function migrateLegacyDelivery(item, legacyDestinationKey) {
  const hasLegacyProgress =
    Number.isInteger(item.originalForwardedMessageId) && item.originalForwardedMessageId > 0;
  if (hasLegacyProgress && legacyDestinationKey) {
    item.deliveries = item.deliveries || {};
    item.deliveries[legacyDestinationKey] = item.deliveries[legacyDestinationKey] || {
      forwardedMessageId: item.originalForwardedMessageId,
      sentChunks: item.hebrewSupplementSentChunks || 0,
    };
  }
  const changed =
    "originalForwardedMessageId" in item ||
    "originalForwarded" in item ||
    "hebrewSupplementSentChunks" in item;
  delete item.originalForwardedMessageId;
  delete item.originalForwarded;
  delete item.hebrewSupplementSentChunks;
  return changed;
}

// Sends one queued message to every destination that has not received it yet.
// Progress is saved per destination, so a failure in one group never causes
// a message to be sent twice to the others.
async function deliverToDestinations({
  client,
  item,
  source,
  destinations,
  buildSupplement,
  saveProgress,
}) {
  item.deliveries = item.deliveries || {};
  const errors = [];
  let supplementChunks = null;
  for (const destination of destinations) {
    const delivery = item.deliveries[destination.key] || {};
    item.deliveries[destination.key] = delivery;
    if (delivery.done) continue;
    try {
      if (!Number.isInteger(delivery.forwardedMessageId) || delivery.forwardedMessageId < 1) {
        const forwardedMessages = await client.forwardMessages(destination.entity, {
          messages: [item.messageId],
          fromPeer: source,
        });
        delivery.forwardedMessageId = getForwardedMessageId(forwardedMessages);
        saveProgress();
      }

      if (item.text && item.text.trim()) {
        if (!supplementChunks) supplementChunks = chunkText(await buildSupplement());
        for (let i = delivery.sentChunks || 0; i < supplementChunks.length; i++) {
          await sendSupplementReply(
            client,
            destination.entity,
            supplementChunks[i],
            delivery.forwardedMessageId
          );
          delivery.sentChunks = i + 1;
          saveProgress();
        }
      }
      delivery.done = true;
      saveProgress();
    } catch (error) {
      if (!delivery.forwardedMessageId && isInvalidMessageIdError(error)) {
        return { complete: false, invalidMessageError: error, errors };
      }
      errors.push({ destination: destination.name, message: error.message });
    }
  }
  return {
    complete: destinations.every((destination) => item.deliveries[destination.key].done),
    invalidMessageError: null,
    errors,
  };
}

const HELD_TRANSLATION_UNAVAILABLE = "לא זמין. ההודעה נשלחה ללא תרגום.";

// Stops a message that failed to send, so it waits for the user's decision
// in the failed-messages window instead of being retried automatically.
function holdPendingItem(item, errors, now = Date.now()) {
  item.held = true;
  item.problem = { at: now, errors };
}

function listHeldItems(pendingItems, destinations, transliterate) {
  return pendingItems
    .filter((item) => item.held)
    .map((item) => ({
      id: item.id,
      source: item.source,
      sourceUrl: item.sourceUrl || "",
      text: item.text || "",
      date: Number.isFinite(item.date) ? item.date * 1000 : null,
      problem: item.problem || { at: null, errors: [] },
      transliteration: item.text ? transliterate(item.text) : "",
      deliveredTo: destinations
        .filter((destination) => item.deliveries && item.deliveries[destination.key]
          && item.deliveries[destination.key].done)
        .map((destination) => destination.name),
      waitingFor: destinations
        .filter((destination) => !(item.deliveries && item.deliveries[destination.key]
          && item.deliveries[destination.key].done))
        .map((destination) => destination.name),
    }));
}

// Applies the user's decision for a held message. Returns a short Hebrew
// confirmation. "retry", "translation" and "no-translation" release the
// message for the next scheduled send; "discard" removes it from the queue.
function resolveHeldItem(state, { id, action, translation }, transliterate) {
  const item = state.pendingItems.find((queued) => queued.id === id && queued.held);
  if (!item) {
    const error = new Error("ההודעה כבר אינה ממתינה להחלטה.");
    error.statusCode = 404;
    throw error;
  }
  const setSupplement = (text) => {
    item.hebrewSupplementText = formatHebrewSupplement(transliterate(item.text || ""), text);
    for (const delivery of Object.values(item.deliveries || {})) {
      if (!delivery.done) delivery.sentChunks = 0;
    }
  };

  if (action === "discard") {
    state.pendingItems = state.pendingItems.filter((queued) => queued !== item);
    state.seenIds.push(item.id);
    return "ההודעה נמחקה מהתור ולא תישלח.";
  }
  if (action === "translation") {
    const value = typeof translation === "string" ? translation.trim() : "";
    if (!/\p{Script=Hebrew}/u.test(value) || value.length > 3000) {
      const error = new Error("יש להזין תרגום בעברית (עד 3000 תווים).");
      error.statusCode = 400;
      throw error;
    }
    setSupplement(value);
  } else if (action === "no-translation") {
    setSupplement(HELD_TRANSLATION_UNAVAILABLE);
  } else if (action !== "retry") {
    const error = new Error("הפעולה שנבחרה אינה מוכרת.");
    error.statusCode = 400;
    throw error;
  }
  delete item.held;
  delete item.problem;
  return "ההודעה תישלח בשליחה הבאה.";
}

function formatHebrewSupplement(transliteration, translation) {
  const sections = [];
  if (transliteration) {
    sections.push(`תעתיק פונטי מקורב לעברית:\n${transliteration}`);
  }
  sections.push(`תרגום לעברית:\n${translation}`);
  return sections.join("\n\n");
}

function hasHebrewSupplementTranslation(text) {
  const marker = "תרגום לעברית:\n";
  const markerIndex = text.lastIndexOf(marker);
  return markerIndex >= 0 && /\p{Script=Hebrew}/u.test(text.slice(markerIndex + marker.length));
}

function transliterateArabicToHebrew(text, dictionary = loadTransliterationDictionary()) {
  if (!/\p{Script=Arabic}/u.test(text)) return "";

  let usedDictionaryCorrection = false;
  let correctionMarker = "\uE000";
  while (
    text.includes(correctionMarker) ||
    [...dictionary.values()].some((value) =>
      value.transliteration.includes(correctionMarker)
    )
  ) {
    correctionMarker += "\uE000";
  }
  let correctedText = "";
  let position = 0;
  for (const match of findDictionaryMatches(text, dictionary)) {
    correctedText += text.slice(position, match.start) + match.entry.transliteration + correctionMarker;
    position = match.end;
    usedDictionaryCorrection = true;
  }
  correctedText += text.slice(position);

  let result = "";
  let hasArabicLetter = false;
  let previousLetter = "";
  const characters = [...correctedText];

  for (let i = 0; i < characters.length; i++) {
    const char = characters[i];
    const next = characters[i + 1];
    const next2 = characters[i + 2];
    const next3 = characters[i + 3];

    if (Object.prototype.hasOwnProperty.call(ARABIC_TO_HEBREW, char)) {
      previousLetter = ARABIC_TO_HEBREW[char];
      result += previousLetter;
      hasArabicLetter = true;

      const nextIsArabicLetter = Object.prototype.hasOwnProperty.call(ARABIC_TO_HEBREW, next);
      const nextHasExplicitVowel = Object.prototype.hasOwnProperty.call(ARABIC_VOWELS, next);
      if (!nextHasExplicitVowel && next !== "ّ") {
        if (char === "ا" && (i === 0 || !Object.prototype.hasOwnProperty.call(ARABIC_TO_HEBREW, characters[i - 1]))) {
          result += "ַ";
        } else if (char === "ة" && !nextIsArabicLetter) {
          result += "ָ";
        } else if (next === "ا" || next === "ى") {
          result += "ָ";
          i++;
        } else if (next === "و" && next2 && Object.prototype.hasOwnProperty.call(ARABIC_TO_HEBREW, next2)) {
          result += "וּ";
          i++;
        } else if (next === "ي") {
          const diphthong =
            Object.prototype.hasOwnProperty.call(ARABIC_TO_HEBREW, next2) &&
            Object.prototype.hasOwnProperty.call(ARABIC_TO_HEBREW, next3);
          result += diphthong ? "ַי" : "ִי";
          i++;
        } else if ((char === "ك" || char === "ه") && next === "م") {
          result += "ֻ";
        } else if (nextIsArabicLetter) {
          result += char === "ل" && characters[i - 1] === "ا" ? "ְ" : "ַ";
        }
      }
    } else if (char === "ّ") {
      if (previousLetter) result += previousLetter;
    } else if (Object.prototype.hasOwnProperty.call(ARABIC_VOWELS, char)) {
      result += ARABIC_VOWELS[char];
    } else if (char !== "ـ") {
      result += char;
      if (!/[\u064B-\u0652\u0670]/u.test(char)) previousLetter = "";
    }
  }

  if (!hasArabicLetter && !usedDictionaryCorrection) return "";
  return result.replace(
    /([כמנפצ])(\p{M}*)(?=$|[\s\p{P}\p{S}\p{N}])/gu,
    (_, letter, marks) => HEBREW_FINAL_LETTERS[letter] + marks
  ).split(correctionMarker).join("");
}

function chunkText(text, maxLength = 3700) {
  const chunks = [];
  for (let i = 0; i < text.length; i += maxLength) chunks.push(text.slice(i, i + maxLength));
  return chunks.length ? chunks : [text];
}

function formatCountdown(milliseconds, pendingCount) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const time = hours
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  const queued = pendingCount === 0 ? "0 messages waiting" : `${pendingCount} message(s) waiting`;
  return `Next send/check in ${time} | ${queued}`;
}

async function prompt(question) {
  const terminal = readline.createInterface({ input: stdin, output: stdout });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

async function main() {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH;
  if (!Number.isInteger(apiId) || apiId <= 0 || !apiHash) {
    throw new Error("יש להגדיר TELEGRAM_API_ID ו-TELEGRAM_API_HASH בקובץ .env (my.telegram.org).");
  }
  if (!Number.isInteger(SOURCE_MANAGER_PORT) || SOURCE_MANAGER_PORT < 1024 || SOURCE_MANAGER_PORT > 65535) {
    throw new Error("TELEGRAM_MANAGER_PORT חייב להיות מספר בין 1024 ל-65535.");
  }
  const dictionarySync = createDictionaryCloudSync({
    dictionaryFile: TRANSLITERATION_DICTIONARY_FILE,
  });
  await dictionarySync.start();
  let intervalMinutes = loadIntervalMinutes(SETTINGS_FILE, DEFAULT_INTERVAL_MINUTES);
  let nextSendAt;

  let configuredSourceUrls = loadSourceUrls(SOURCE_FILE, ENV_SOURCE_URLS, parseTelegramLink);
  let configuredDestinationUrls = loadSourceUrls(
    DESTINATION_FILE,
    ENV_DESTINATION_URLS,
    parseTelegramLink,
    "קבוצות היעד"
  );
  const state = loadState();
  const legacyDestinationKey = ENV_DESTINATION_URLS.length
    ? sourceKey(normalizeSourceUrl(ENV_DESTINATION_URLS[0]), parseTelegramLink)
    : null;
  if (
    state.pendingItems
      .map((item) => migrateLegacyDelivery(item, legacyDestinationKey))
      .some(Boolean)
  ) {
    saveState(state);
  }
  const storedSession = fs.existsSync(SESSION_FILE) ? fs.readFileSync(SESSION_FILE, "utf8").trim() : "";
  const client = new TelegramClient(new StringSession(storedSession), apiId, apiHash, {
    connectionRetries: 5,
  });

  await client.start({
    phoneNumber: async () => prompt("מספר טלפון Telegram (כולל קידומת מדינה): "),
    phoneCode: async () => prompt("קוד האימות שנשלח מ-Telegram: "),
    password: async () => prompt("סיסמת אימות דו-שלבי: "),
    onError: (error) => console.error("שגיאת התחברות Telegram:", error.message),
  });
  fs.writeFileSync(SESSION_FILE, client.session.save(), "utf8");

  const activeDestinations = new Map();
  const sourceEntities = new Map();
  const activeSources = new Map();
  let dictionaryCollectionQueue = Promise.resolve();

  function sourceManagerError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
  }

  function parseManagedSource(value) {
    try {
      const link = normalizeSourceUrl(value);
      return { link, key: sourceKey(link, parseTelegramLink) };
    } catch (error) {
      error.statusCode = 400;
      throw error;
    }
  }

  async function subscribeToSource(link, key) {
    if (activeSources.has(key)) {
      throw sourceManagerError(409, "הקבוצה כבר נמצאת ברשימת המקורות.");
    }
    const source = await joinTelegramLink(client, link);
    const sourceId = String(source.id);
    const duplicateEntity = [...activeSources.values()].find(
      (subscription) => subscription.sourceId === sourceId
    );
    if (duplicateEntity) {
      throw sourceManagerError(409, "הקבוצה כבר נמצאת ברשימת המקורות דרך קישור אחר.");
    }

    const sourceName = source.title || source.username || link;
    const eventBuilder = new NewMessage({ chats: [getPeerId(source)], incoming: true });
    const handler = (event) => {
      const message = event.message;
      const id = `${source.id}:${message.id}`;
      if (
        state.seenIds.includes(id) ||
        state.pendingItems.some((item) => item.id === id)
      ) {
        return;
      }

      state.pendingItems.push({
        id,
        source: sourceName,
        sourceId,
        sourceUrl: link,
        messageId: message.id,
        date: message.date,
        text: message.message || "",
      });
      try {
        saveState(state);
      } catch (error) {
        state.pendingItems = state.pendingItems.filter((item) => item.id !== id);
        console.error("לא ניתן לשמור הודעה חדשה:", error.message);
        return;
      }
      dictionaryCollectionQueue = dictionaryCollectionQueue
        .then(() =>
          collectUnknownDictionaryWords(
            message.message || "",
            loadTransliterationDictionary(),
            { dictionaryFile: TRANSLITERATION_DICTIONARY_FILE }
          )
        )
        .catch((error) =>
          console.error("עדכון מילים לא מאושרות במילון נכשל:", error.message)
        );
    };

    client.addEventHandler(handler, eventBuilder);
    const subscription = { key, link, name: sourceName, sourceId, source, handler, eventBuilder };
    activeSources.set(key, subscription);
    sourceEntities.set(sourceId, source);
    console.log(`מאזין: ${sourceName}`);
    return subscription;
  }

  async function addManagedSource(value) {
    const { link, key } = parseManagedSource(value);
    if (activeSources.has(key)) {
      throw sourceManagerError(409, "הקבוצה כבר נמצאת ברשימת המקורות.");
    }
    const subscription = await subscribeToSource(link, key);
    const nextUrls = [...configuredSourceUrls, link];
    try {
      saveSourceUrls(SOURCE_FILE, nextUrls);
    } catch (error) {
      client.removeEventHandler(subscription.handler, subscription.eventBuilder);
      activeSources.delete(key);
      throw new Error(`הקבוצה נוספה זמנית אך לא ניתן לשמור את הרשימה: ${error.message}`);
    }
    configuredSourceUrls = nextUrls;
    return { url: link, name: subscription.name };
  }

  function removeManagedSource(value) {
    const { key } = parseManagedSource(value);
    const subscription = activeSources.get(key);
    if (!subscription) {
      throw sourceManagerError(404, "הקבוצה אינה נמצאת ברשימת המקורות.");
    }

    const preservedCount = preservePendingSourceUrl(
      state.pendingItems,
      subscription.sourceId,
      subscription.link
    );
    if (preservedCount) {
      saveState(state);
    }

    const nextUrls = configuredSourceUrls.filter(
      (url) => sourceKey(url, parseTelegramLink) !== key
    );
    saveSourceUrls(SOURCE_FILE, nextUrls);
    client.removeEventHandler(subscription.handler, subscription.eventBuilder);
    activeSources.delete(key);
    configuredSourceUrls = nextUrls;
    return { url: subscription.link, name: subscription.name, preservedCount };
  }

  async function connectDestination(link, key) {
    if (activeDestinations.has(key)) {
      throw sourceManagerError(409, "הקבוצה כבר נמצאת ברשימת היעדים.");
    }
    const entity = await joinTelegramLink(client, link);
    const entityId = String(entity.id);
    if ([...activeDestinations.values()].some((destination) => destination.entityId === entityId)) {
      throw sourceManagerError(409, "הקבוצה כבר נמצאת ברשימת היעדים דרך קישור אחר.");
    }
    const destination = {
      key,
      link,
      name: entity.title || entity.username || link,
      entity,
      entityId,
    };
    activeDestinations.set(key, destination);
    console.log(`יעד: ${destination.name}`);
    return destination;
  }

  async function addManagedDestination(value) {
    const { link, key } = parseManagedSource(value);
    const destination = await connectDestination(link, key);
    const nextUrls = [...configuredDestinationUrls, link];
    try {
      saveSourceUrls(DESTINATION_FILE, nextUrls);
    } catch (error) {
      activeDestinations.delete(key);
      throw new Error(`קבוצת היעד נוספה זמנית אך לא ניתן לשמור את הרשימה: ${error.message}`);
    }
    configuredDestinationUrls = nextUrls;
    return { url: link, name: destination.name };
  }

  function removeManagedDestination(value) {
    const { key } = parseManagedSource(value);
    const destination = activeDestinations.get(key);
    if (!destination) {
      throw sourceManagerError(404, "הקבוצה אינה נמצאת ברשימת היעדים.");
    }
    const nextUrls = configuredDestinationUrls.filter(
      (url) => sourceKey(url, parseTelegramLink) !== key
    );
    saveSourceUrls(DESTINATION_FILE, nextUrls);
    activeDestinations.delete(key);
    configuredDestinationUrls = nextUrls;
    return { url: destination.link, name: destination.name };
  }

  let sourceMutationQueue = Promise.resolve();
  function queueSourceMutation(action) {
    const operation = sourceMutationQueue.then(action);
    sourceMutationQueue = operation.catch(() => {});
    return operation;
  }

  for (const destinationUrl of configuredDestinationUrls) {
    const { link, key } = parseManagedSource(destinationUrl);
    await connectDestination(link, key);
  }

  for (const sourceUrl of configuredSourceUrls) {
    const { link, key } = parseManagedSource(sourceUrl);
    await subscribeToSource(link, key);
  }

  const pendingSourceUrls = new Map();
  for (const item of state.pendingItems) {
    if (!sourceEntities.has(item.sourceId) && item.sourceUrl) {
      pendingSourceUrls.set(item.sourceId, item.sourceUrl);
    }
  }
  for (const [sourceId, sourceUrl] of pendingSourceUrls) {
    const source = await joinTelegramLink(client, sourceUrl);
    if (String(source.id) !== sourceId) {
      throw new Error(`מזהה קבוצת המקור של הודעה ממתינה אינו תואם: ${sourceUrl}`);
    }
    sourceEntities.set(sourceId, source);
  }

  let sending = false;
  nextSendAt = Date.now() + intervalMinutes * 60 * 1000;
  const sourceManager = await createSourceManagerServer({
    port: SOURCE_MANAGER_PORT,
    controlPanelPort: SYSTEM_CONTROL_PORT,
    pageFile: SOURCE_MANAGER_PAGE,
    scriptFile: SOURCE_MANAGER_CLIENT,
    dictionarySortScriptFile: DICTIONARY_SORT_SCRIPT,
    listSources: () => listManagedSources(activeSources),
    addSource: (url) => queueSourceMutation(() => addManagedSource(url)),
    removeSource: (url) => queueSourceMutation(() => removeManagedSource(url)),
    listDestinations: () =>
      [...activeDestinations.values()].map(({ link, name }) => ({ url: link, name })),
    addDestination: (url) => queueSourceMutation(() => addManagedDestination(url)),
    removeDestination: (url) => queueSourceMutation(() => removeManagedDestination(url)),
    listDictionary: () => listDictionaryEntries(TRANSLITERATION_DICTIONARY_FILE),
    addDictionaryEntry: (entry) =>
      addDictionaryEntry(TRANSLITERATION_DICTIONARY_FILE, entry),
    updateDictionaryEntry: (entry) =>
      updateDictionaryEntry(TRANSLITERATION_DICTIONARY_FILE, entry),
    removeDictionaryEntry: (word) =>
      removeDictionaryEntry(TRANSLITERATION_DICTIONARY_FILE, word),
    approveDictionaryEntry: (word) =>
      approveDictionaryEntry(TRANSLITERATION_DICTIONARY_FILE, word),
    getIntervalMinutes: () => intervalMinutes,
    listHeldMessages: () =>
      listHeldItems(state.pendingItems, [...activeDestinations.values()], (text) =>
        transliterateArabicToHebrew(text, loadTransliterationDictionary())
      ),
    resolveHeldMessage: (decision) => {
      const message = resolveHeldItem(state, decision, (text) =>
        transliterateArabicToHebrew(text, loadTransliterationDictionary())
      );
      saveState(state);
      return message;
    },
    getSystemStatus: () => ({
      pendingCount: state.pendingItems.filter((item) => !item.held).length,
      heldCount: state.pendingItems.filter((item) => item.held).length,
      nextSendAt,
      sending,
      intervalMinutes,
      destinationCount: activeDestinations.size,
      dictionarySync: dictionarySync.getStatus(),
    }),
    resolveDictionaryConflicts: (choices) => dictionarySync.resolveConflicts(choices),
    updateIntervalMinutes: (value) => {
      intervalMinutes = saveIntervalMinutes(SETTINGS_FILE, value);
      nextSendAt = Date.now() + intervalMinutes * 60 * 1000;
      console.log(`תדירות השליחה עודכנה ל-${intervalMinutes} דקות.`);
      return intervalMinutes;
    },
  });
  sourceManager.on("error", (error) => {
    console.error("שרת ניהול הקבוצות נכשל:", error.message);
  });
  const managerUrl = `http://127.0.0.1:${sourceManager.address().port}`;
  console.log(`ניהול קבוצות המקור: ${managerUrl}`);
  if (!activeSources.size) {
    console.log("לא מוגדרות קבוצות מקור. הוסף קבוצות דרך הממשק המקומי.");
  }

  let warnedNoDestinations = false;
  async function forwardPendingMessages() {
    if (sending || !state.pendingItems.length) return;
    if (!activeDestinations.size) {
      if (!warnedNoDestinations) {
        console.log("אין קבוצות יעד. ההודעות נשמרות בתור עד שתוסיף יעד בלשונית 'קבוצות יעד'.");
        warnedNoDestinations = true;
      }
      return;
    }
    warnedNoDestinations = false;
    sending = true;
    let forwarded = 0;
    let held = 0;
    const destinations = [...activeDestinations.values()];
    try {
      await dictionaryCollectionQueue;
      for (const group of groupPendingMessages([...state.pendingItems])) {
        const source = sourceEntities.get(group.sourceId);
        if (!source) throw new Error(`לא נמצא צ'אט מקור עבור מזהה ${group.sourceId}`);

        for (const item of group.items) {
          const pendingItem = state.pendingItems.find((queued) => queued.id === item.id);
          if (!pendingItem || pendingItem.held) continue;
          const context = `מקור "${pendingItem.source || group.sourceId}", הודעה ${item.messageId}`;

          try {
            if (item.text && item.text.trim()) {
              await collectUnknownDictionaryWords(
                item.text,
                loadTransliterationDictionary(),
                { dictionaryFile: TRANSLITERATION_DICTIONARY_FILE }
              );
            }

            const result = await deliverToDestinations({
              client,
              item: Object.assign(pendingItem, { messageId: item.messageId }),
              source,
              destinations,
              saveProgress: () => saveState(state),
              buildSupplement: async () => {
                if (!hasHebrewSupplementTranslation(pendingItem.hebrewSupplementText || "")) {
                  const dictionary = loadTransliterationDictionary();
                  const transliteration = transliterateArabicToHebrew(item.text, dictionary);
                  const translation = await translateWithDictionary(item.text, dictionary);
                  pendingItem.hebrewSupplementText = formatHebrewSupplement(
                    transliteration,
                    translation
                  );
                  for (const delivery of Object.values(pendingItem.deliveries || {})) {
                    if (!delivery.done) delivery.sentChunks = 0;
                  }
                  saveState(state);
                }
                return pendingItem.hebrewSupplementText;
              },
            });

            if (result.invalidMessageError) {
              state.failedItems.push({
                ...pendingItem,
                failedAt: new Date().toISOString(),
                failureReason: result.invalidMessageError.message,
              });
              state.pendingItems = state.pendingItems.filter((queued) => queued.id !== item.id);
              state.seenIds.push(item.id);
              saveState(state);
              console.error(
                `Telegram דחה את ${context} כמזהה לא תקין; ההודעה נשמרה ברשימת failedItems ולא תועבר שוב: ${result.invalidMessageError.message}`
              );
            } else if (result.complete) {
              state.pendingItems = state.pendingItems.filter((queued) => queued.id !== item.id);
              state.seenIds.push(item.id);
              saveState(state);
              forwarded++;
            } else {
              holdPendingItem(pendingItem, result.errors);
              saveState(state);
              held++;
            }
          } catch (error) {
            holdPendingItem(pendingItem, [{ destination: "", message: error.message }]);
            saveState(state);
            held++;
          }
        }
      }
      if (forwarded) {
        console.log(
          `הועברו ${forwarded} הודעות אל ${destinations.length} קבוצות יעד, עם תעתיק ותרגום לעברית.`
        );
      }
      if (held) {
        console.log(
          `${held} הודעות לא נשלחו ונעצרו. הן ממתינות להחלטתך בחלון "הודעות שנכשלו".`
        );
      }
    } catch (error) {
      console.error("העברת הודעות נכשלה; ההודעות שלא הועברו נשמרו לניסיון חוזר:", error.message);
    } finally {
      sending = false;
    }
  }

  console.log(
    `Userbot פעיל. יעביר הודעות אל ${activeDestinations.size} קבוצות יעד כל ${intervalMinutes} דקות.`
  );
  console.log(`מקורות מחוברים: ${activeSources.size}. הודעות חדשות בלבד, כולל מדיה.`);
  let lastNonInteractiveUpdate = 0;
  const clearCountdown = () => {
    if (stdout.isTTY) stdout.write(`\r${" ".repeat(100)}\r`);
  };

  setInterval(() => {
    const now = Date.now();
    const intervalMs = intervalMinutes * 60 * 1000;
    if (now >= nextSendAt) {
      do {
        nextSendAt += intervalMs;
      } while (nextSendAt <= now);

      if (state.pendingItems.length) {
        clearCountdown();
        forwardPendingMessages().catch((error) =>
          console.error("העברת הודעות נכשלה:", error.message)
        );
      }
    }

    const line = formatCountdown(nextSendAt - Date.now(), state.pendingItems.filter((item) => !item.held).length);
    if (stdout.isTTY) {
      stdout.write(`\r${line.padEnd(100)}`);
    } else if (now - lastNonInteractiveUpdate >= 60000) {
      console.log(line);
      lastNonInteractiveUpdate = now;
    }
  }, 1000);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = {
  deliverToDestinations,
  holdPendingItem,
  listHeldItems,
  resolveHeldItem,
  migrateLegacyDelivery,
  formatCountdown,
  formatHebrewSupplement,
  collectUnknownDictionaryWords,
  getForwardedMessageId,
  groupPendingMessages,
  hasHebrewSupplementTranslation,
  isInvalidMessageIdError,
  listManagedSources,
  parseTransliterationDictionary,
  parseTelegramLink,
  transliterateArabicToHebrew,
  translateToHebrew,
  translateWithDictionary,
  sendSupplementReply,
};
