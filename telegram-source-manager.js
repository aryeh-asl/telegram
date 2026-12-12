const fs = require("fs");
const http = require("http");
const path = require("path");

const PAGE_SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
};

function normalizeSourceUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("יש להזין קישור לקבוצת Telegram.");
  }
  const link = value.trim();
  const username = link.match(/^@([A-Za-z0-9_]{5,})$/);
  if (username) return `https://t.me/${username[1]}`;
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(link) ? link : `https://${link}`;
}

function sourceKey(link, parseTelegramLink) {
  const parsed = parseTelegramLink(link);
  return parsed.username
    ? `username:${parsed.username.toLowerCase()}`
    : `invite:${parsed.inviteHash}`;
}

function saveSourceUrls(filePath, urls) {
  fs.writeFileSync(filePath, `${JSON.stringify(urls, null, 2)}\n`, "utf8");
}

function validateIntervalMinutes(intervalMinutes) {
  if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440) {
    throw createRequestError(400, "תדירות השליחה חייבת להיות בין 1 ל-1440 דקות.");
  }
  return intervalMinutes;
}

function loadIntervalMinutes(filePath, fallback) {
  if (!fs.existsSync(filePath)) return validateIntervalMinutes(fallback);

  let contents;
  try {
    contents = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(`לא ניתן לקרוא את הגדרות השליחה: ${error.message}`);
  }

  let settings;
  try {
    settings = JSON.parse(contents);
  } catch (error) {
    throw new Error(`קובץ הגדרות השליחה אינו JSON תקין: ${error.message}`);
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("קובץ הגדרות השליחה חייב להכיל אובייקט JSON.");
  }
  return validateIntervalMinutes(settings.intervalMinutes);
}

function saveIntervalMinutes(filePath, intervalMinutes) {
  validateIntervalMinutes(intervalMinutes);
  fs.writeFileSync(filePath, `${JSON.stringify({ intervalMinutes }, null, 2)}\n`, "utf8");
  return intervalMinutes;
}

function preservePendingSourceUrl(pendingItems, sourceId, sourceUrl) {
  let preservedCount = 0;
  for (const item of pendingItems) {
    if (item.sourceId !== sourceId) continue;
    preservedCount++;
    if (!item.sourceUrl) item.sourceUrl = sourceUrl;
  }
  return preservedCount;
}

function loadSourceUrls(filePath, environmentUrls, parseTelegramLink, label = "קבוצות המקור") {
  let urls;
  if (fs.existsSync(filePath)) {
    let contents;
    try {
      contents = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      throw new Error(`לא ניתן לקרוא את רשימת ${label}: ${error.message}`);
    }

    try {
      urls = JSON.parse(contents);
    } catch (error) {
      throw new Error(`קובץ ${label} אינו JSON תקין: ${error.message}`);
    }
    if (!Array.isArray(urls)) {
      throw new Error(`קובץ ${label} חייב להכיל מערך של קישורי Telegram.`);
    }
  } else {
    urls = environmentUrls;
  }

  const uniqueUrls = [];
  const keys = new Set();
  for (const value of urls) {
    const link = normalizeSourceUrl(value);
    const key = sourceKey(link, parseTelegramLink);
    if (keys.has(key)) continue;
    keys.add(key);
    uniqueUrls.push(link);
  }

  if (!fs.existsSync(filePath) || uniqueUrls.length !== urls.length) {
    saveSourceUrls(filePath, uniqueUrls);
  }
  return uniqueUrls;
}

function createRequestError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function hasExpectedOrigin(request, expectedHost) {
  return request.headers.origin === `http://${expectedHost}`;
}

function writeJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function readJsonBody(request, maxBytes = 4096) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const rejectOnce = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        chunks.length = 0;
        rejectOnce(createRequestError(413, "הבקשה גדולה מדי."));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      const contents = Buffer.concat(chunks, size).toString("utf8");
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
        rejectOnce(createRequestError(415, "נדרשת בקשת JSON."));
        return;
      }
      try {
        const body = JSON.parse(contents);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new Error("הגוף חייב להיות אובייקט JSON.");
        }
        settled = true;
        resolve(body);
      } catch (error) {
        rejectOnce(createRequestError(400, `בקשת JSON לא תקינה: ${error.message}`));
      }
    });
    request.on("aborted", () => {
      rejectOnce(createRequestError(400, "הבקשה נקטעה לפני שהתקבלה במלואה."));
    });
    request.on("error", rejectOnce);
  });
}

function createSourceManagerServer({
  port,
  controlPanelPort = 8764,
  pageFile,
  scriptFile,
  iconFile = path.join(__dirname, "assets", "management-icon.ico"),
  dictionarySortScriptFile,
  listSources,
  addSource,
  removeSource,
  listDestinations,
  addDestination,
  removeDestination,
  listDictionary,
  addDictionaryEntry,
  updateDictionaryEntry,
  removeDictionaryEntry,
  approveDictionaryEntry,
  getIntervalMinutes,
  getSystemStatus,
  updateIntervalMinutes,
  resolveDictionaryConflicts,
  listHeldMessages,
  resolveHeldMessage,
  heldPageFile = path.join(__dirname, "telegram-held-messages.html"),
  heldScriptFile = path.join(__dirname, "telegram-held-messages-client.js"),
}) {
  const server = http.createServer(async (request, response) => {
    const address = request.socket.remoteAddress;
    const isLoopback =
      address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
    const boundPort = server.address() && server.address().port;
    const expectedHost = `127.0.0.1:${boundPort}`;
    if (!isLoopback || request.headers.host !== expectedHost) {
      writeJson(response, 403, { error: "הממשק זמין רק במחשב המקומי." });
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url, `http://${expectedHost}`).pathname;
    } catch {
      writeJson(response, 400, { error: "כתובת הבקשה אינה תקינה." });
      return;
    }

    try {
      if (request.method === "GET" && pathname === "/") {
        const page = fs
          .readFileSync(pageFile, "utf8")
          .replace("__TELEGRAM_CONTROL_PORT__", String(controlPanelPort));
        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
          "Content-Type": "text/html; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(page);
        return;
      }
      if (request.method === "GET" && pathname === "/favicon.ico") {
        try {
          const icon = fs.readFileSync(iconFile);
          response.writeHead(200, {
            "Cache-Control": "max-age=86400",
            "Content-Type": "image/x-icon",
            "X-Content-Type-Options": "nosniff",
          });
          response.end(icon);
        } catch {
          response.writeHead(404);
          response.end();
        }
        return;
      }

      if (request.method === "GET" && pathname === "/telegram-source-manager-client.js") {
        const script = fs.readFileSync(scriptFile, "utf8");
        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
          "Content-Type": "application/javascript; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(script);
        return;
      }
      if (request.method === "GET" && pathname === "/dictionary-sort.js") {
        const script = fs.readFileSync(dictionarySortScriptFile, "utf8");
        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
          "Content-Type": "application/javascript; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(script);
        return;
      }
      if (request.method === "GET" && pathname === "/held") {
        const page = fs
          .readFileSync(heldPageFile, "utf8")
          .replace("__TELEGRAM_CONTROL_PORT__", String(controlPanelPort));
        response.writeHead(200, {
          ...PAGE_SECURITY_HEADERS,
          "Content-Type": "text/html; charset=utf-8",
        });
        response.end(page);
        return;
      }
      if (request.method === "GET" && pathname === "/telegram-held-messages-client.js") {
        response.writeHead(200, {
          ...PAGE_SECURITY_HEADERS,
          "Content-Type": "application/javascript; charset=utf-8",
        });
        response.end(fs.readFileSync(heldScriptFile, "utf8"));
        return;
      }
      if (pathname === "/api/held-messages" && listHeldMessages) {
        if (request.method === "GET") {
          writeJson(response, 200, { messages: listHeldMessages() });
          return;
        }
        if (request.method === "POST") {
          if (!hasExpectedOrigin(request, expectedHost)) {
            writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
            return;
          }
          const body = await readJsonBody(request, 64 * 1024);
          const message = await resolveHeldMessage({
            id: body.id,
            action: body.action,
            translation: body.translation,
          });
          writeJson(response, 200, { message });
          return;
        }
      }
      if (request.method === "GET" && pathname === "/api/sources") {
        writeJson(response, 200, { sources: listSources() });
        return;
      }
      if (pathname === "/api/destinations" && listDestinations) {
        if (request.method === "GET") {
          writeJson(response, 200, { destinations: listDestinations() });
          return;
        }
        if (request.method === "POST" || request.method === "DELETE") {
          if (!hasExpectedOrigin(request, expectedHost)) {
            writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
            return;
          }
          const body = await readJsonBody(request);
          const destination = request.method === "POST"
            ? await addDestination(body.url)
            : await removeDestination(body.url);
          writeJson(response, 200, { destination });
          return;
        }
      }
      if (request.method === "GET" && pathname === "/api/settings") {
        writeJson(response, 200, { intervalMinutes: getIntervalMinutes() });
        return;
      }
      if (request.method === "GET" && pathname === "/api/status") {
        writeJson(response, 200, getSystemStatus());
        return;
      }
      if (request.method === "GET" && pathname === "/api/dictionary") {
        writeJson(response, 200, { entries: listDictionary() });
        return;
      }
      if (request.method === "POST" && pathname === "/api/settings") {
        if (!hasExpectedOrigin(request, expectedHost)) {
          writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
          return;
        }
        const body = await readJsonBody(request);
        const intervalMinutes = await updateIntervalMinutes(body.intervalMinutes);
        writeJson(response, 200, { intervalMinutes });
        return;
      }
      if (request.method === "POST" && pathname === "/api/sources") {
        if (!hasExpectedOrigin(request, expectedHost)) {
          writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
          return;
        }
        const body = await readJsonBody(request);
        const source = await addSource(body.url);
        writeJson(response, 200, { source });
        return;
      }
      if (request.method === "DELETE" && pathname === "/api/sources") {
        if (!hasExpectedOrigin(request, expectedHost)) {
          writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
          return;
        }
        const body = await readJsonBody(request);
        const source = await removeSource(body.url);
        writeJson(response, 200, { source });
        return;
      }
      if (
        ["POST", "PUT", "DELETE"].includes(request.method) &&
        pathname === "/api/dictionary"
      ) {
        if (!hasExpectedOrigin(request, expectedHost)) {
          writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
          return;
        }
        const body = await readJsonBody(request);
        if (request.method === "POST") {
          const entry = await addDictionaryEntry(body);
          writeJson(response, 200, { entry });
          return;
        }
        if (request.method === "PUT") {
          const entry = await updateDictionaryEntry(body);
          writeJson(response, 200, { entry });
          return;
        }
        await removeDictionaryEntry(body.word);
        writeJson(response, 200, { removed: true });
        return;
      }
      if (request.method === "POST" && pathname === "/api/dictionary/approve") {
        if (!hasExpectedOrigin(request, expectedHost)) {
          writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
          return;
        }
        const body = await readJsonBody(request);
        const entry = await approveDictionaryEntry(body.word);
        writeJson(response, 200, { entry });
        return;
      }
      if (request.method === "POST" && pathname === "/api/dictionary/sync-conflicts") {
        if (!hasExpectedOrigin(request, expectedHost)) {
          writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
          return;
        }
        if (typeof resolveDictionaryConflicts !== "function") {
          writeJson(response, 404, { error: "סנכרון המילון אינו פעיל." });
          return;
        }
        const body = await readJsonBody(request, 1024 * 1024);
        let dictionarySync;
        try {
          dictionarySync = await resolveDictionaryConflicts(body.choices);
        } catch (error) {
          throw createRequestError(400, error.message);
        }
        writeJson(response, 200, { dictionarySync });
        return;
      }
      writeJson(response, 404, { error: "הדף המבוקש לא נמצא." });
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      if (statusCode >= 500) console.error("שגיאה בממשק ניהול הקבוצות:", error.message);
      if (request.aborted || response.destroyed) return;
      if (!response.headersSent) {
        writeJson(response, statusCode, { error: error.message });
      } else {
        response.destroy(error);
      }
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server);
    });
  });
}

module.exports = {
  createSourceManagerServer,
  loadIntervalMinutes,
  loadSourceUrls,
  normalizeSourceUrl,
  preservePendingSourceUrl,
  saveIntervalMinutes,
  saveSourceUrls,
  sourceKey,
  validateIntervalMinutes,
};
