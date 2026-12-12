const fs = require("fs");
const path = require("path");
const {
  parseTransliterationDictionary,
  readTransliterationDictionaryEntries,
} = require("./transliteration-dictionary");

const DEFAULT_STATE_FILE = path.join(__dirname, ".dictionary-sync-state.json");
const DEFAULT_INTERVAL_MS = 30_000;

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stableValue(value[key])])
  );
}

function entriesEqual(first, second) {
  return JSON.stringify(stableValue(first)) === JSON.stringify(stableValue(second));
}

function sameValue(first, second) {
  return entriesEqual({ value: first ?? null }, { value: second ?? null });
}

// Words edited differently on both sides are reported in `conflicts` unless
// `resolutions` holds a choice made for exactly these local and remote values.
function mergeEntries(base, local, remote, resolutions = {}) {
  const merged = {};
  const conflicts = [];
  const words = new Set([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(remote),
  ]);

  for (const word of words) {
    const hasBase = Object.prototype.hasOwnProperty.call(base, word);
    const hasLocal = Object.prototype.hasOwnProperty.call(local, word);
    const hasRemote = Object.prototype.hasOwnProperty.call(remote, word);
    const localChanged =
      hasBase !== hasLocal ||
      (hasBase && hasLocal && !entriesEqual({ value: base[word] }, { value: local[word] }));
    const remoteChanged =
      hasBase !== hasRemote ||
      (hasBase && hasRemote && !entriesEqual({ value: base[word] }, { value: remote[word] }));

    let takeLocal = localChanged;
    if (localChanged && remoteChanged) {
      if (
        hasLocal !== hasRemote ||
        (hasLocal && !entriesEqual({ value: local[word] }, { value: remote[word] }))
      ) {
        const resolution = Object.prototype.hasOwnProperty.call(resolutions, word)
          ? resolutions[word]
          : null;
        if (
          resolution &&
          sameValue(resolution.local, hasLocal ? local[word] : null) &&
          sameValue(resolution.remote, hasRemote ? remote[word] : null)
        ) {
          takeLocal = resolution.choice === "local";
        } else {
          conflicts.push(word);
          takeLocal = true;
        }
      } else {
        takeLocal = true;
      }
    } else if (!localChanged && remoteChanged) {
      takeLocal = false;
    } else if (!localChanged && !remoteChanged) {
      takeLocal = hasLocal;
    }

    const exists = takeLocal ? hasLocal : hasRemote;
    if (exists) merged[word] = takeLocal ? local[word] : remote[word];
  }

  return { entries: merged, conflicts };
}

function validateUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DICTIONARY_API_URL must be an absolute HTTPS URL.");
  }
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHost)) {
    throw new Error("The dictionary API must use HTTPS except on loopback.");
  }
  return url.origin;
}

function createDictionaryCloudSync({
  apiUrl = process.env.DICTIONARY_API_URL,
  token = process.env.DICTIONARY_API_TOKEN,
  dictionaryFile = path.join(__dirname, "transliteration-dictionary.json"),
  stateFile = DEFAULT_STATE_FILE,
  intervalMs = Number(process.env.DICTIONARY_SYNC_INTERVAL_MS || DEFAULT_INTERVAL_MS),
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  if (Boolean(apiUrl) !== Boolean(token)) {
    throw new Error("DICTIONARY_API_URL and DICTIONARY_API_TOKEN must be configured together.");
  }
  if (apiUrl && (!Number.isInteger(intervalMs) || intervalMs < 5_000 || intervalMs > 3_600_000)) {
    throw new Error("DICTIONARY_SYNC_INTERVAL_MS must be between 5000 and 3600000.");
  }
  if (apiUrl && typeof fetchImpl !== "function") {
    throw new Error("This Node.js version does not provide fetch for dictionary synchronization.");
  }

  const enabled = Boolean(apiUrl && token);
  const baseUrl = enabled ? validateUrl(apiUrl) : "";
  let timer = null;
  let inFlight = null;
  let resolutions = {};
  let status = {
    enabled,
    state: enabled ? "starting" : "disabled",
    revision: null,
    lastSyncedAt: null,
    pendingChanges: false,
    error: null,
    conflicts: [],
  };

  // Merges, or stops the sync until the user chooses a side for every word
  // that was changed differently on this computer and in the cloud.
  function mergeOrHold(base, local, remote) {
    const merged = mergeEntries(base, local, remote, resolutions);
    if (!merged.conflicts.length) return merged;
    const error = new Error("Dictionary sync is waiting for conflict approval.");
    error.conflicts = merged.conflicts.map((word) => ({
      word,
      local: Object.prototype.hasOwnProperty.call(local, word) ? local[word] : null,
      remote: Object.prototype.hasOwnProperty.call(remote, word) ? remote[word] : null,
    }));
    throw error;
  }

  function readLocalEntries() {
    const entries = readTransliterationDictionaryEntries(dictionaryFile);
    parseTransliterationDictionary(entries);
    return entries;
  }

  function readSyncState() {
    if (!fs.existsSync(stateFile)) return null;
    let state;
    try {
      state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    } catch (error) {
      throw new Error(`Cannot read dictionary sync state: ${error.message}`);
    }
    if (
      !state ||
      !Number.isInteger(state.revision) ||
      state.revision < 0 ||
      !state.entries ||
      typeof state.entries !== "object" ||
      Array.isArray(state.entries)
    ) {
      throw new Error("Dictionary sync state file is invalid.");
    }
    parseTransliterationDictionary(state.entries);
    return state;
  }

  function writeSyncState(cloudState) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const temporaryFile = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(
      temporaryFile,
      `${JSON.stringify(cloudState, null, 2)}\n`,
      "utf8"
    );
    fs.renameSync(temporaryFile, stateFile);
  }

  function writeLocalEntries(entries) {
    parseTransliterationDictionary(entries);
    const temporaryFile = `${dictionaryFile}.${process.pid}.sync.tmp`;
    fs.writeFileSync(temporaryFile, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
    fs.renameSync(temporaryFile, dictionaryFile);
  }

  async function request(method, body) {
    const options = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetchImpl(`${baseUrl}/api/dictionary`, options);
    } catch (error) {
      throw new Error(`Dictionary cloud request failed: ${error.message}`);
    }
    let result;
    try {
      result = await response.json();
    } catch (error) {
      throw new Error(`Dictionary cloud returned invalid JSON: ${error.message}`);
    }
    if (!response.ok) {
      const error = new Error(
        result.error || `Dictionary cloud returned HTTP ${response.status}.`
      );
      error.statusCode = response.status;
      throw error;
    }
    if (
      !result ||
      !Number.isInteger(result.revision) ||
      result.revision < 0 ||
      !result.entries ||
      typeof result.entries !== "object" ||
      Array.isArray(result.entries)
    ) {
      throw new Error("Dictionary cloud returned an invalid dictionary snapshot.");
    }
    parseTransliterationDictionary(result.entries);
    return result;
  }

  async function pushWithConflictResolution(entries, base, revision) {
    let currentEntries = entries;
    let currentRevision = revision;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await request("PUT", {
          entries: currentEntries,
          expectedRevision: currentRevision,
        });
      } catch (error) {
        if (error.statusCode !== 409 || attempt === 2) throw error;
        const latest = await request("GET");
        currentEntries = mergeOrHold(base, entries, latest.entries).entries;
        currentRevision = latest.revision;
      }
    }
    throw new Error("Could not synchronize dictionary after concurrent updates.");
  }

  async function synchronize() {
    const remote = await request("GET");
    const local = readLocalEntries();
    const previous = readSyncState();

    if (!previous) {
      let initial = remote;
      if (remote.revision === 0 && Object.keys(remote.entries).length === 0) {
        if (Object.keys(local).length) {
          initial = await pushWithConflictResolution(local, {}, remote.revision);
        }
      } else {
        const merged = mergeOrHold({}, local, remote.entries);
        initial = entriesEqual(merged.entries, remote.entries)
          ? remote
          : await pushWithConflictResolution(
              merged.entries,
              remote.entries,
              remote.revision
            );
        if (entriesEqual(readLocalEntries(), local)) {
          writeLocalEntries(initial.entries);
        }
      }
      writeSyncState({ revision: initial.revision, entries: initial.entries });
      status.revision = initial.revision;
      status.pendingChanges = !entriesEqual(readLocalEntries(), initial.entries);
      return;
    }

    const localChanged = !entriesEqual(local, previous.entries);
    const remoteChanged =
      remote.revision !== previous.revision ||
      !entriesEqual(remote.entries, previous.entries);

    if (!localChanged && !remoteChanged) {
      status.revision = remote.revision;
      status.pendingChanges = false;
      return;
    }

    if (!localChanged) {
      if (entriesEqual(readLocalEntries(), local)) writeLocalEntries(remote.entries);
      writeSyncState({ revision: remote.revision, entries: remote.entries });
      status.revision = remote.revision;
      status.pendingChanges = !entriesEqual(readLocalEntries(), remote.entries);
      return;
    }

    const merged = remoteChanged
      ? mergeOrHold(previous.entries, local, remote.entries)
      : { entries: local, conflicts: [] };
    const result = entriesEqual(merged.entries, remote.entries)
      ? remote
      : await pushWithConflictResolution(
          merged.entries,
          previous.entries,
          remote.revision
        );

    if (entriesEqual(readLocalEntries(), local)) {
      writeLocalEntries(result.entries);
    }
    writeSyncState({ revision: result.revision, entries: result.entries });
    status.revision = result.revision;
    status.pendingChanges = !entriesEqual(readLocalEntries(), result.entries);
  }

  async function syncNow() {
    if (!enabled) return getStatus();
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const wasOffline = status.state === "offline";
      const previousError = status.error;
      status.state = "syncing";
      status.error = null;
      try {
        await synchronize();
        resolutions = {};
        status.conflicts = [];
        status.state = status.pendingChanges ? "pending" : "synced";
        status.lastSyncedAt = Date.now();
        if (wasOffline) logger.info("Dictionary cloud synchronization recovered.");
      } catch (error) {
        if (error.conflicts) {
          const words = error.conflicts.map((conflict) => conflict.word);
          if (!entriesEqual(words, status.conflicts.map((conflict) => conflict.word))) {
            logger.warn(
              `Dictionary sync is waiting for your approval of overlapping words: ${words.join(", ")}`
            );
          }
          status.state = "conflicts";
          status.conflicts = error.conflicts;
          status.pendingChanges = true;
          return getStatus();
        }
        status.conflicts = [];
        status.state = "offline";
        status.error = error.message;
        status.pendingChanges = true;
        if (!wasOffline || previousError !== error.message) {
          logger.error(`Dictionary cloud synchronization failed: ${error.message}`);
        }
      } finally {
        inFlight = null;
      }
      return getStatus();
    })();
    return inFlight;
  }

  function start() {
    if (!enabled) return Promise.resolve(getStatus());
    if (!timer) {
      timer = setInterval(() => {
        syncNow();
      }, intervalMs);
      timer.unref?.();
    }
    return syncNow();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  // choices: { word: "local" | "remote" } for words in status.conflicts.
  // A choice applies only while both values still match what was shown.
  async function resolveConflicts(choices) {
    if (!choices || typeof choices !== "object" || Array.isArray(choices)) {
      throw new Error("Conflict choices must be an object of word to \"local\" or \"remote\".");
    }
    const pending = new Map(status.conflicts.map((conflict) => [conflict.word, conflict]));
    for (const [word, choice] of Object.entries(choices)) {
      if (choice !== "local" && choice !== "remote") {
        throw new Error(`Choice for "${word}" must be "local" or "remote".`);
      }
      const conflict = pending.get(word);
      if (!conflict) throw new Error(`"${word}" is not waiting for approval.`);
      resolutions[word] = { choice, local: conflict.local, remote: conflict.remote };
    }
    if (inFlight) await inFlight;
    return syncNow();
  }

  function getStatus() {
    return { ...status, conflicts: status.conflicts.map((conflict) => ({ ...conflict })) };
  }

  return { getStatus, resolveConflicts, start, stop, syncNow };
}

module.exports = {
  createDictionaryCloudSync,
  entriesEqual,
  mergeEntries,
};
