const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  listManagedSources,
  parseTelegramLink: parseAgentTelegramLink,
} = require("../telegram-agent");
const {
  createSourceManagerServer,
  loadIntervalMinutes,
  loadSourceUrls,
  normalizeSourceUrl,
  preservePendingSourceUrl,
  saveIntervalMinutes,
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

test("lists active sources using their saved links for browser management", () => {
  const activeSources = new Map([
    ["source-1", { link: "https://t.me/NewsSource", name: "News source" }],
  ]);
  assert.deepEqual(listManagedSources(activeSources), [
    { url: "https://t.me/NewsSource", name: "News source" },
  ]);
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

test("persists a validated interval and uses the environment value before the first save", (t) => {
  const directory = makeTempDir(t);
  const settingsFile = path.join(directory, "settings.json");

  assert.equal(loadIntervalMinutes(settingsFile, 10), 10);
  assert.equal(saveIntervalMinutes(settingsFile, 1.5), 1.5);
  assert.equal(loadIntervalMinutes(settingsFile, 10), 1.5);
  assert.throws(() => saveIntervalMinutes(settingsFile, 0), /בין 1 ל-1440/);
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
  const directory = makeTempDir(t);
  const settingsFile = path.join(directory, "settings.json");
  let intervalMinutes = loadIntervalMinutes(settingsFile, 10);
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
        approved: false,
      };
      return entries[index];
    },
    approveDictionaryEntry: async (word) => {
      const entry = entries.find((candidate) => candidate.word === word);
      if (!entry) throw new Error("Dictionary entry not found");
      entry.approved = true;
      return { word };
    },
    removeDictionaryEntry: async (word) => {
      entries = entries.filter((entry) => entry.word !== word);
    },
    getIntervalMinutes: () => intervalMinutes,
    getSystemStatus: () => ({
      pendingCount: 2,
      nextSendAt: 12345,
      sending: false,
      intervalMinutes,
      dictionarySync: {
        enabled: true,
        state: "synced",
        revision: 3,
      },
    }),
    updateIntervalMinutes: (value) => {
      intervalMinutes = saveIntervalMinutes(settingsFile, value);
      return intervalMinutes;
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
  assert.match(pageHtml, /dictionary-letter-tabs/);
  assert.match(pageHtml, /id="dictionary-search"/);
  assert.match(pageHtml, /id="settings-form"/);
  assert.match(pageHtml, /http:\/\/127\.0\.0\.1:8764\//);
  assert.match(pageHtml, /id="send-countdown"/);
  assert.match(pageHtml, /id="pending-count"/);
  assert.match(pageHtml, /id="dictionary-sync-status"/);
  assert.match(pageHtml, /grid-template-columns: repeat\(auto-fit, minmax\(42px, 1fr\)\)/);
  assert.doesNotMatch(pageHtml, /overflow-x:\s*auto/);

  const scriptResponse = await fetch(`${origin}/telegram-source-manager-client.js`);
  assert.equal(scriptResponse.status, 200);
  const scriptText = await scriptResponse.text();
  assert.match(scriptText, /\/api\/sources/);
  assert.match(scriptText, /\/api\/settings/);
  assert.match(scriptText, /\/api\/status/);
  assert.match(scriptText, /dictionarySync/);
  assert.match(scriptText, /\/api\/dictionary/);
  assert.match(scriptText, /\/api\/dictionary\/approve/);
  assert.match(scriptText, /מילים בסך הכול, .* מאושרות/);
  assert.match(scriptText, /selectedTab\.closest\('\[role="tablist"\]'\)/);
  assert.match(scriptText, /hebrewLetterTransliterations/);

  const dictionarySortResponse = await fetch(`${origin}/dictionary-sort.js`);
  assert.equal(dictionarySortResponse.status, 200);
  assert.match(await dictionarySortResponse.text(), /sortDictionaryEntries/);

  const addResponse = await fetch(`${origin}/api/sources`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://t.me/NewsSource" }),
  });
  assert.equal(addResponse.status, 200);
  assert.equal(sources.length, 1);

  const settingsResponse = await fetch(`${origin}/api/settings`);
  assert.equal(settingsResponse.status, 200);
  assert.deepEqual(await settingsResponse.json(), { intervalMinutes: 10 });

  const systemStatusResponse = await fetch(`${origin}/api/status`);
  assert.equal(systemStatusResponse.status, 200);
  assert.deepEqual(await systemStatusResponse.json(), {
    pendingCount: 2,
    nextSendAt: 12345,
    sending: false,
    intervalMinutes: 10,
    dictionarySync: {
      enabled: true,
      state: "synced",
      revision: 3,
    },
  });

  const updateSettingsResponse = await fetch(`${origin}/api/settings`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ intervalMinutes: 5 }),
  });
  assert.equal(updateSettingsResponse.status, 200);
  assert.deepEqual(await updateSettingsResponse.json(), { intervalMinutes: 5 });
  assert.equal(loadIntervalMinutes(settingsFile, 10), 5);

  const invalidSettingsResponse = await fetch(`${origin}/api/settings`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ intervalMinutes: 1441 }),
  });
  assert.equal(invalidSettingsResponse.status, 400);
  assert.equal(intervalMinutes, 5);

  const rejectedSettingsResponse = await fetch(`${origin}/api/settings`, {
    method: "POST",
    headers: { Origin: "http://example.invalid", "Content-Type": "application/json" },
    body: JSON.stringify({ intervalMinutes: 2 }),
  });
  assert.equal(rejectedSettingsResponse.status, 403);
  assert.equal(intervalMinutes, 5);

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
  assert.equal(entries[0].approved, false);

  const dictionaryApproveResponse = await fetch(`${origin}/api/dictionary/approve`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ word: "أهلا" }),
  });
  assert.equal(dictionaryApproveResponse.status, 200);
  assert.deepEqual(await dictionaryApproveResponse.json(), { entry: { word: "أهلا" } });
  assert.equal(entries[0].approved, true);

  const rejectedDictionaryApprovalResponse = await fetch(
    `${origin}/api/dictionary/approve`,
    {
      method: "POST",
      headers: { Origin: "http://example.invalid", "Content-Type": "application/json" },
      body: JSON.stringify({ word: "أهلا" }),
    }
  );
  assert.equal(rejectedDictionaryApprovalResponse.status, 403);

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
});

test("forwards dictionary sync conflict choices from the same origin only", async (t) => {
  const received = [];
  const server = await createSourceManagerServer({
    port: 0,
    pageFile: path.join(__dirname, "..", "telegram-source-manager.html"),
    scriptFile: path.join(__dirname, "..", "telegram-source-manager-client.js"),
    dictionarySortScriptFile: path.join(__dirname, "..", "dictionary-sort.js"),
    resolveDictionaryConflicts: async (choices) => {
      if (choices.بيت) throw new Error('"بيت" is not waiting for approval.');
      received.push(choices);
      return { enabled: true, state: "synced", conflicts: [] };
    },
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = { Origin: origin }) =>
    fetch(`${origin}/api/dictionary/sync-conflicts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  assert.equal((await post({ choices: { سفر: "local" } }, {})).status, 403);
  assert.deepEqual(received, []);

  const accepted = await post({ choices: { سفر: "remote" } });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).dictionarySync.state, "synced");
  assert.deepEqual(received, [{ سفر: "remote" }]);

  const rejected = await post({ choices: { بيت: "local" } });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /not waiting for approval/);

  // Choosing a side for thousands of words at once must fit in one request.
  const many = Object.fromEntries(
    Array.from({ length: 3000 }, (_, index) => [`كلمة${index}`, "local"])
  );
  assert.equal((await post({ choices: many })).status, 200);
});

test("manages destination groups from the same origin only", async (t) => {
  const destinations = [];
  const server = await createSourceManagerServer({
    port: 0,
    pageFile: path.join(__dirname, "..", "telegram-source-manager.html"),
    scriptFile: path.join(__dirname, "..", "telegram-source-manager-client.js"),
    dictionarySortScriptFile: path.join(__dirname, "..", "dictionary-sort.js"),
    listDestinations: () => destinations,
    addDestination: async (url) => {
      const destination = { url, name: "Destination" };
      destinations.push(destination);
      return destination;
    },
    removeDestination: async (url) => {
      const index = destinations.findIndex((destination) => destination.url === url);
      return destinations.splice(index, 1)[0];
    },
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const send = (method, url, headers = { Origin: origin }) =>
    fetch(`${origin}/api/destinations`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ url }),
    });

  const pageHtml = await (await fetch(origin)).text();
  assert.match(pageHtml, /id="destinations-tab"/);
  assert.match(pageHtml, /id="destination-form"/);

  assert.equal((await send("POST", "https://t.me/first", {})).status, 403);
  assert.equal((await send("POST", "https://t.me/first")).status, 200);
  assert.equal((await send("POST", "https://t.me/second")).status, 200);
  assert.deepEqual(
    (await (await fetch(`${origin}/api/destinations`)).json()).destinations.map((d) => d.url),
    ["https://t.me/first", "https://t.me/second"]
  );
  assert.equal((await send("DELETE", "https://t.me/first")).status, 200);
  assert.deepEqual(destinations.map((d) => d.url), ["https://t.me/second"]);
});

test("serves the held messages window and forwards decisions from the same origin", async (t) => {
  const decisions = [];
  const server = await createSourceManagerServer({
    port: 0,
    pageFile: path.join(__dirname, "..", "telegram-source-manager.html"),
    scriptFile: path.join(__dirname, "..", "telegram-source-manager-client.js"),
    dictionarySortScriptFile: path.join(__dirname, "..", "dictionary-sort.js"),
    listHeldMessages: () => [{ id: "1:7" }],
    resolveHeldMessage: async (decision) => {
      decisions.push(decision);
      return "ההודעה תישלח בשליחה הבאה.";
    },
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const page = await fetch(`${origin}/held`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /telegram-held-messages-client\.js/);
  assert.equal((await fetch(`${origin}/telegram-held-messages-client.js`)).status, 200);
  assert.deepEqual((await (await fetch(`${origin}/api/held-messages`)).json()).messages, [{ id: "1:7" }]);

  const post = (headers) => fetch(`${origin}/api/held-messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ id: "1:7", action: "translation", translation: "ש".repeat(3000) }),
  });
  assert.equal((await post({})).status, 403);
  const accepted = await post({ Origin: origin });
  assert.equal(accepted.status, 200);
  assert.match((await accepted.json()).message, /בשליחה הבאה/);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].action, "translation");
});
