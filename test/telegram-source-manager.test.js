const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { parseTelegramLink: parseAgentTelegramLink } = require("../telegram-agent");
const {
  createSourceManagerServer,
  loadSourceUrls,
  normalizeSourceUrl,
  preservePendingSourceUrl,
} = require("../telegram-source-manager");

function makeTempDir(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-source-manager-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("resolves Telegram public, invite, and preview links to joinable targets", () => {
  assert.deepEqual(parseAgentTelegramLink("https://t.me/NewsSource"), {
    username: "NewsSource",
  });
  assert.deepEqual(parseAgentTelegramLink("https://t.me/+InviteHash"), {
    inviteHash: "InviteHash",
  });
  assert.deepEqual(parseAgentTelegramLink("https://t.me/joinchat/InviteHash"), {
    inviteHash: "InviteHash",
  });
  assert.deepEqual(parseAgentTelegramLink("https://t.me/s/NewsSource"), {
    username: "NewsSource",
  });
  assert.throws(
    () => parseAgentTelegramLink("https://t.me/c/123456789/42"),
    /קישור ציבורי/
  );
});

test("normalizes usernames and Telegram links pasted without a scheme", () => {
  assert.equal(normalizeSourceUrl("@NewsSource"), "https://t.me/NewsSource");
  assert.equal(normalizeSourceUrl("t.me/NewsSource"), "https://t.me/NewsSource");
});

test("migrates environment links once and removes duplicate usernames", (t) => {
  const directory = makeTempDir(t);
  const configFile = path.join(directory, "sources.json");
  const sources = loadSourceUrls(
    configFile,
    ["t.me/NewsSource", "https://t.me/s/newssource"],
    parseAgentTelegramLink
  );

  assert.deepEqual(sources, ["https://t.me/NewsSource"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, "utf8")), sources);
});

test("reports invalid source configuration instead of replacing it", (t) => {
  const directory = makeTempDir(t);
  const configFile = path.join(directory, "sources.json");
  fs.writeFileSync(configFile, "{", "utf8");

  assert.throws(
    () => loadSourceUrls(configFile, ["https://t.me/NewsSource"], parseAgentTelegramLink),
    /JSON/
  );
  assert.equal(fs.readFileSync(configFile, "utf8"), "{");
});

test("keeps queued messages and records the source link when removing a source", () => {
  const pending = [
    { sourceId: "123", messageId: 1 },
    { sourceId: "456", messageId: 2 },
    { sourceId: "123", messageId: 3, sourceUrl: "https://t.me/old-link" },
  ];

  assert.equal(
    preservePendingSourceUrl(pending, "123", "https://t.me/source"),
    2
  );
  assert.equal(pending.length, 3);
  assert.equal(pending[0].sourceUrl, "https://t.me/source");
  assert.equal(pending[2].sourceUrl, "https://t.me/old-link");
});

test("serves the local page and accepts only same-origin source changes", async (t) => {
  let sources = [];
  let entries = [];
  const server = await createSourceManagerServer({
    port: 0,
    pageFile: path.join(__dirname, "..", "telegram-source-manager.html"),
    scriptFile: path.join(__dirname, "..", "telegram-source-manager-client.js"),
    dictionarySortScriptFile: path.join(__dirname, "..", "dictionary-sort.js"),
    listSources: () => sources,
    addSource: async (url) => {
      const source = { url, name: "Example source" };
      sources.push(source);
      return source;
    },
    removeSource: async (url) => {
      const index = sources.findIndex((source) => source.url === url);
      if (index < 0) throw new Error("Source not found");
      return sources.splice(index, 1)[0];
    },
    listDictionary: () => entries,
    addDictionaryEntry: async (entry) => {
      entries.push(entry);
      return entry;
    },
    updateDictionaryEntry: async (entry) => {
      const index = entries.findIndex((candidate) => candidate.word === entry.originalWord);
      if (index < 0) throw new Error("Dictionary entry not found");
      entries[index] = {
        word: entry.word,
        transliteration: entry.transliteration,
        translation: entry.translation,
      };
      return entries[index];
    },
    removeDictionaryEntry: async (word) => {
      entries = entries.filter((entry) => entry.word !== word);
    },
    approveDictionaryEntry: async (word) => {
      const entry = entries.find((candidate) => candidate.word === word);
      if (!entry) throw new Error("Dictionary entry not found");
      entry.approved = true;
      return { word };
    },
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  assert.equal(server.address().address, "127.0.0.1");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const pageHtml = await page.text();
  assert.match(pageHtml, /telegram-source-manager-client\.js/);
  assert.match(pageHtml, /dictionary-sort\.js/);
  assert.match(pageHtml, /מילון ערבית/);

  const scriptResponse = await fetch(`${origin}/telegram-source-manager-client.js`);
  assert.equal(scriptResponse.status, 200);
  const scriptText = await scriptResponse.text();
  assert.match(scriptText, /\/api\/sources/);
  assert.match(scriptText, /\/api\/dictionary/);
  assert.match(scriptText, /\/api\/dictionary\/approve/);

  const sortScriptResponse = await fetch(`${origin}/dictionary-sort.js`);
  assert.equal(sortScriptResponse.status, 200);
  assert.match(await sortScriptResponse.text(), /sortDictionaryEntries/);

  const addResponse = await fetch(`${origin}/api/sources`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://t.me/NewsSource" }),
  });
  assert.equal(addResponse.status, 200);
  assert.equal(sources.length, 1);

  const rejectedResponse = await fetch(`${origin}/api/sources`, {
    method: "POST",
    headers: { Origin: "http://example.invalid", "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://t.me/OtherSource" }),
  });
  assert.equal(rejectedResponse.status, 403);
  assert.equal(sources.length, 1);

  const removeResponse = await fetch(`${origin}/api/sources`, {
    method: "DELETE",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://t.me/NewsSource" }),
  });
  assert.equal(removeResponse.status, 200);
  assert.equal(sources.length, 0);

  const dictionaryResponse = await fetch(`${origin}/api/dictionary`);
  assert.equal(dictionaryResponse.status, 200);
  assert.deepEqual(await dictionaryResponse.json(), { entries: [] });

  const dictionaryEntry = {
    word: "مرحبا",
    transliteration: "מַרְחַבָּא",
    translation: "שלום",
  };
  const dictionaryAddResponse = await fetch(`${origin}/api/dictionary`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(dictionaryEntry),
  });
  assert.equal(dictionaryAddResponse.status, 200);
  assert.deepEqual((await dictionaryAddResponse.json()).entry, dictionaryEntry);
  assert.equal(entries.length, 1);

  const dictionaryUpdateResponse = await fetch(`${origin}/api/dictionary`, {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      originalWord: "مرحبا",
      word: "أهلا",
      transliteration: "אַהְלַן",
      translation: "ברוך הבא",
    }),
  });
  assert.equal(dictionaryUpdateResponse.status, 200);
  assert.equal(entries[0].word, "أهلا");

  const rejectedDictionaryResponse = await fetch(`${origin}/api/dictionary`, {
    method: "DELETE",
    headers: { Origin: "http://example.invalid", "Content-Type": "application/json" },
    body: JSON.stringify({ word: "أهلا" }),
  });
  assert.equal(rejectedDictionaryResponse.status, 403);
  assert.equal(entries.length, 1);

  const oversizedDictionaryResponse = await fetch(`${origin}/api/dictionary`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      word: "أهلا",
      transliteration: "אַהְלַן",
      translation: "שלום".repeat(1500),
    }),
  });
  assert.equal(oversizedDictionaryResponse.status, 413);
  assert.equal(entries.length, 1);

  const dictionaryDeleteResponse = await fetch(`${origin}/api/dictionary`, {
    method: "DELETE",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ word: "أهلا" }),
  });
  assert.equal(dictionaryDeleteResponse.status, 200);
  assert.equal(entries.length, 0);

  entries.push({
    word: "خبر",
    transliteration: "חַ׳בַּר",
    translation: "חדשות",
    approved: false,
  });
  const approveDictionaryResponse = await fetch(`${origin}/api/dictionary/approve`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ word: "خبر" }),
  });
  assert.equal(approveDictionaryResponse.status, 200);
  assert.equal(entries[0].approved, true);
});
