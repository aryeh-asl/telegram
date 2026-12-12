const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDictionaryCloudSync, mergeEntries } = require("../dictionary-cloud-sync");

function createFiles(t, localEntries, syncState) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "dictionary-cloud-sync-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dictionaryFile = path.join(directory, "dictionary.json");
  const stateFile = path.join(directory, "sync-state.json");
  fs.writeFileSync(dictionaryFile, `${JSON.stringify(localEntries, null, 2)}\n`);
  if (syncState) {
    fs.writeFileSync(stateFile, `${JSON.stringify(syncState, null, 2)}\n`);
  }
  return { dictionaryFile, stateFile };
}

async function createCloudServer(t, initialEntries = {}, initialRevision = 0) {
  let entries = initialEntries;
  let revision = initialRevision;
  const server = http.createServer(async (request, response) => {
    if (request.headers.authorization !== "Bearer test-token") {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ entries, revision }));
      return;
    }

    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body.expectedRevision !== revision) {
      response.writeHead(409, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        error: "Conflict",
        entries,
        revision,
      }));
      return;
    }
    if (JSON.stringify(body.entries) !== JSON.stringify(entries)) revision++;
    entries = body.entries;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ entries, revision }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    getEntries: () => entries,
    setState(nextEntries, nextRevision) {
      entries = nextEntries;
      revision = nextRevision;
    },
  };
}

test("disabled cloud sync leaves local dictionary behavior unchanged", async () => {
  const sync = createDictionaryCloudSync({ apiUrl: "", token: "" });
  assert.equal((await sync.start()).state, "disabled");
  assert.equal(sync.getStatus().enabled, false);
});

test("initially seeds an empty cloud dictionary from the local dictionary", async (t) => {
  const files = createFiles(t, {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
  });
  const cloud = await createCloudServer(t);
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    ...files,
  });
  t.after(sync.stop);

  const status = await sync.start();

  assert.equal(status.state, "synced");
  assert.deepEqual(cloud.getEntries(), {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
  });
});

test("first connection holds overlapping words for approval, then merges", async (t) => {
  const local = {
    سفر: { transliteration: "סֵפֶר", translation: "טיול" },
    مدينة: { transliteration: "מַדִינָה", translation: "עיר" },
  };
  const cloudEntries = {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
    كتاب: { transliteration: "כִּתַאבּ", translation: "ספר" },
  };
  const files = createFiles(t, local);
  const cloud = await createCloudServer(t, cloudEntries, 2);
  const warnings = [];
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    logger: { error: assert.fail, warn: (message) => warnings.push(message) },
    ...files,
  });
  t.after(sync.stop);

  const held = await sync.start();

  assert.equal(held.state, "conflicts");
  assert.deepEqual(held.conflicts, [
    { word: "سفر", local: local.سفر, remote: cloudEntries.سفر },
  ]);
  assert.deepEqual(cloud.getEntries(), cloudEntries);
  assert.deepEqual(JSON.parse(fs.readFileSync(files.dictionaryFile, "utf8")), local);
  assert.equal(fs.existsSync(files.stateFile), false);
  assert.equal(warnings.length, 1);

  const status = await sync.resolveConflicts({ سفر: "remote" });

  assert.equal(status.state, "synced");
  assert.deepEqual(status.conflicts, []);
  assert.deepEqual(cloud.getEntries(), {
    سفر: cloudEntries.سفر,
    مدينة: local.مدينة,
    كتاب: cloudEntries.كتاب,
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(files.dictionaryFile, "utf8")), cloud.getEntries());
});

test("downloads remote edits to the local dictionary", async (t) => {
  const baseline = {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
  };
  const remote = {
    ...baseline,
    كتاب: { transliteration: "כִּתַאבּ", translation: "ספר" },
  };
  const files = createFiles(t, baseline, { revision: 1, entries: baseline });
  const cloud = await createCloudServer(t, remote, 2);
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    ...files,
  });
  t.after(sync.stop);

  const status = await sync.start();

  assert.equal(status.state, "synced");
  assert.deepEqual(JSON.parse(fs.readFileSync(files.dictionaryFile, "utf8")), remote);
});

test("merges separate local and remote edits without losing either", async (t) => {
  const base = {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
    كتاب: { transliteration: "כִּתַאבּ", translation: "ספר" },
  };
  const local = {
    ...base,
    سفر: { transliteration: "סֵפֶר", translation: "טיול" },
  };
  const remote = {
    ...base,
    كتاب: { transliteration: "כִּתַאבּ", translation: "ספרים" },
  };
  const files = createFiles(t, local, { revision: 4, entries: base });
  const cloud = await createCloudServer(t, remote, 5);
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    ...files,
  });
  t.after(sync.stop);

  const status = await sync.start();

  assert.equal(status.state, "synced");
  assert.deepEqual(cloud.getEntries(), {
    سفر: { transliteration: "סֵפֶר", translation: "טיול" },
    كتاب: { transliteration: "כִּתַאבּ", translation: "ספרים" },
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(files.dictionaryFile, "utf8")), cloud.getEntries());
});

test("retries a cloud revision conflict with the latest remote dictionary", async (t) => {
  const local = {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
  };
  const remote = {
    كتاب: { transliteration: "כִּתַאבּ", translation: "ספר" },
  };
  const racedRemote = {
    ...remote,
    مدينة: { transliteration: "מַדִינָה", translation: "עיר" },
  };
  const files = createFiles(t, local, { revision: 1, entries: {} });
  const cloud = await createCloudServer(t, remote, 1);
  let race = true;
  const fetchImpl = async (url, options) => {
    if (options.method === "PUT" && race) {
      race = false;
      cloud.setState(racedRemote, 2);
    }
    return fetch(url, options);
  };
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    fetchImpl,
    ...files,
  });
  t.after(sync.stop);

  const status = await sync.start();

  assert.equal(status.state, "synced");
  assert.deepEqual(cloud.getEntries(), {
    ...racedRemote,
    ...local,
  });
});

test("same-word edits wait for approval and apply the chosen local copy", async (t) => {
  const base = { سفر: { transliteration: "סַפַר", translation: "נסיעה" } };
  const local = { سفر: { transliteration: "סֵפֶר", translation: "טיול" } };
  const remote = { سفر: { transliteration: "סַפַר", translation: "מסע" } };
  const files = createFiles(t, local, { revision: 2, entries: base });
  const cloud = await createCloudServer(t, remote, 3);
  const warnings = [];
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    logger: { error: assert.fail, warn: (message) => warnings.push(message) },
    ...files,
  });
  t.after(sync.stop);

  const held = await sync.start();
  assert.equal(held.state, "conflicts");
  assert.deepEqual(cloud.getEntries(), remote);

  // A second sync with the same conflict does not log it again.
  await sync.syncNow();
  assert.equal(warnings.length, 1);

  await assert.rejects(sync.resolveConflicts({ سفر: "both" }), /must be "local" or "remote"/);
  await assert.rejects(sync.resolveConflicts({ بيت: "local" }), /not waiting for approval/);

  const status = await sync.resolveConflicts({ سفر: "local" });

  assert.equal(status.state, "synced");
  assert.deepEqual(cloud.getEntries(), local);
  assert.deepEqual(JSON.parse(fs.readFileSync(files.dictionaryFile, "utf8")), local);
});

test("a choice is not applied if the cloud value changed after it was shown", async (t) => {
  const base = { سفر: { transliteration: "סַפַר", translation: "נסיעה" } };
  const local = { سفر: { transliteration: "סֵפֶר", translation: "טיול" } };
  const remote = { سفر: { transliteration: "סַפַר", translation: "מסע" } };
  const newerRemote = { سفر: { transliteration: "סַפַר", translation: "מסע ארוך" } };
  const files = createFiles(t, local, { revision: 2, entries: base });
  const cloud = await createCloudServer(t, remote, 3);
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    logger: { error: assert.fail, warn() {} },
    ...files,
  });
  t.after(sync.stop);

  await sync.start();
  cloud.setState(newerRemote, 4);
  const status = await sync.resolveConflicts({ سفر: "local" });

  assert.equal(status.state, "conflicts");
  assert.deepEqual(status.conflicts, [
    { word: "سفر", local: local.سفر, remote: newerRemote.سفر },
  ]);
  assert.deepEqual(cloud.getEntries(), newerRemote);
});

test("a word deleted on one side and edited on the other needs approval", async (t) => {
  const base = { سفر: { transliteration: "סַפַר", translation: "נסיעה" } };
  const remote = { سفر: { transliteration: "סַפַר", translation: "מסע" } };
  const files = createFiles(t, {}, { revision: 2, entries: base });
  const cloud = await createCloudServer(t, remote, 3);
  const sync = createDictionaryCloudSync({
    apiUrl: cloud.url,
    token: "test-token",
    intervalMs: 60_000,
    logger: { error: assert.fail, warn() {} },
    ...files,
  });
  t.after(sync.stop);

  const held = await sync.start();
  assert.deepEqual(held.conflicts, [{ word: "سفر", local: null, remote: remote.سفر }]);

  const status = await sync.resolveConflicts({ سفر: "local" });

  assert.equal(status.state, "synced");
  assert.deepEqual(cloud.getEntries(), {});
  assert.deepEqual(JSON.parse(fs.readFileSync(files.dictionaryFile, "utf8")), {});
});

test("mergeEntries preserves one-sided additions and removals", () => {
  const base = {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
    بيت: { transliteration: "בֵּית", translation: "בית" },
  };
  const local = {
    سفر: { transliteration: "סַפַר", translation: "נסיעה" },
  };
  const remote = {
    ...base,
    كتاب: { transliteration: "כִּתַאבּ", translation: "ספר" },
  };

  assert.deepEqual(mergeEntries(base, local, remote), {
    entries: {
      سفر: base.سفر,
      كتاب: remote.كتاب,
    },
    conflicts: [],
  });
});

test("requires HTTPS for non-local cloud endpoints and paired credentials", () => {
  assert.throws(
    () => createDictionaryCloudSync({ apiUrl: "http://example.com", token: "secret" }),
    /must use HTTPS/
  );
  assert.throws(
    () => createDictionaryCloudSync({ apiUrl: "https://example.com", token: "" }),
    /must be configured together/
  );
});

test("keeps local translation available when the cloud is offline", async (t) => {
  const local = { سفر: { transliteration: "סַפַר", translation: "נסיעה" } };
  const files = createFiles(t, local);
  const sync = createDictionaryCloudSync({
    apiUrl: "https://dictionary.example",
    token: "test-token",
    intervalMs: 60_000,
    fetchImpl: async () => {
      throw new Error("offline");
    },
    logger: { error() {}, warn() {} },
    ...files,
  });
  t.after(sync.stop);

  const status = await sync.start();

  assert.equal(status.state, "offline");
  assert.equal(status.pendingChanges, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(files.dictionaryFile, "utf8")), local);
});
