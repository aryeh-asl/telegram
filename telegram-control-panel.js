require("dotenv").config({ path: require("node:path").join(__dirname, ".env") });

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const {
  loadTransliterationDictionary,
} = require("./transliteration-dictionary");

const PROJECT_DIRECTORY = __dirname;
const CONTROL_PANEL_FILE = path.join(PROJECT_DIRECTORY, "telegram-control-panel.html");
const CONTROL_SCRIPT_FILE = path.join(PROJECT_DIRECTORY, "telegram-control-panel-client.js");
const CONTROL_ICON_FILE = path.join(PROJECT_DIRECTORY, "assets", "control-panel-icon.ico");
const DICTIONARY_FILE = path.join(PROJECT_DIRECTORY, "transliteration-dictionary.json");
const CONTROL_PORT = Number(process.env.TELEGRAM_CONTROL_PORT || 8764);
const MANAGER_PORT = Number(process.env.TELEGRAM_MANAGER_PORT || 8765);
const LIBRETRANSLATE_URL = (
  process.env.LIBRETRANSLATE_URL || "http://127.0.0.1:5001"
).replace(/\/+$/, "");
const LIBRETRANSLATE_URL_OBJECT = new URL(LIBRETRANSLATE_URL);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const STARTUP_TIMEOUT_MS = 5 * 60 * 1000;

function isLocalTranslator() {
  return LOCAL_HOSTS.has(LIBRETRANSLATE_URL_OBJECT.hostname);
}

function getTranslatorPort() {
  return Number(
    LIBRETRANSLATE_URL_OBJECT.port ||
      (LIBRETRANSLATE_URL_OBJECT.protocol === "https:" ? 443 : 80)
  );
}

function validateConfiguration() {
  if (!["http:", "https:"].includes(LIBRETRANSLATE_URL_OBJECT.protocol)) {
    throw new Error("LIBRETRANSLATE_URL חייבת להתחיל ב-http:// או ב-https://.");
  }
  for (const [name, port] of [
    ["TELEGRAM_CONTROL_PORT", CONTROL_PORT],
    ["TELEGRAM_MANAGER_PORT", MANAGER_PORT],
  ]) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error(`${name} חייב להיות מספר בין 1024 ל-65535.`);
    }
  }
  if (
    CONTROL_PORT === MANAGER_PORT ||
    (isLocalTranslator() && getTranslatorPort() === CONTROL_PORT) ||
    (isLocalTranslator() && getTranslatorPort() === MANAGER_PORT)
  ) {
    throw new Error("פורט לוח הבקרה, ממשק המילון ושירות התרגום חייבים להיות שונים.");
  }
}

async function probeTranslator() {
  try {
    const response = await fetch(`${LIBRETRANSLATE_URL}/languages`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return false;
    const languages = await response.json();
    return (
      Array.isArray(languages) &&
      languages.some((language) => language.code === "ar") &&
      languages.some((language) => language.code === "he")
    );
  } catch {
    return false;
  }
}

async function probeManager() {
  const url = `http://127.0.0.1:${MANAGER_PORT}`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    return (await response.text()).includes("dictionary-panel");
  } catch {
    return false;
  }
}

async function readManagerSystemStatus(managerPort = MANAGER_PORT) {
  try {
    const response = await fetch(`http://127.0.0.1:${managerPort}/api/status`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!response.ok) return null;
    const status = await response.json();
    if (
      !Number.isInteger(status.pendingCount) ||
      !Number.isFinite(status.nextSendAt)
    ) {
      return null;
    }
    return status;
  } catch {
    return null;
  }
}

function readJsonBody(request) {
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
      if (size > 4096) {
        rejectOnce(new Error("הבקשה גדולה מדי."));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new Error("נדרש אובייקט JSON.");
        }
        settled = true;
        resolve(body);
      } catch (error) {
        rejectOnce(error);
      }
    });
    request.on("aborted", () => rejectOnce(new Error("הבקשה נקטעה.")));
    request.on("error", rejectOnce);
  });
}

function writeJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function detectLoginPrompt(output) {
  if (output.includes("מספר טלפון Telegram")) return "phone";
  if (output.includes("קוד האימות שנשלח מ-Telegram")) return "code";
  if (output.includes("סיסמת אימות דו-שלבי")) return "password";
  return "";
}

function isBenignTelegramDiagnostic(output) {
  return /^\s*◇\s*injected env \(\d+\) from \.env\s*$/u.test(output);
}

function createSystemController({
  port = CONTROL_PORT,
  host = "127.0.0.1",
  pageFile = CONTROL_PANEL_FILE,
  scriptFile = CONTROL_SCRIPT_FILE,
  iconFile = CONTROL_ICON_FILE,
  probeTranslatorService = probeTranslator,
  probeManagerService = probeManager,
  readManagerStatus = readManagerSystemStatus,
  spawnProcess = spawn,
  translatorUrl = LIBRETRANSLATE_URL,
  localTranslator = isLocalTranslator(),
  translatorPort = getTranslatorPort(),
  projectDirectory = PROJECT_DIRECTORY,
  dictionaryFile = DICTIONARY_FILE,
  managerPort = MANAGER_PORT,
} = {}) {
  let translatorProcess;
  let telegramProcess;
  let translatorError = "";
  let telegramError = "";
  let telegramPrompt = "";
  let telegramOutputBuffer = "";
  let translatorStarting = false;
  let telegramStarting = false;
  let systemStartPromise;
  let generation = 0;
  const stoppingProcesses = new WeakSet();

  function startLocalTranslator() {
    const executable = process.platform === "win32"
      ? path.join(projectDirectory, ".libretranslate-venv", "Scripts", "libretranslate.exe")
      : path.join(projectDirectory, ".libretranslate-venv", "bin", "libretranslate");
    if (!fs.existsSync(executable)) {
      throw new Error(
        `LibreTranslate לא נמצא: ${executable}. התקן אותו או הגדר כתובת LIBRETRANSLATE_URL פעילה.`
      );
    }

    const child = spawnProcess(
      executable,
      [
        "--host",
        "127.0.0.1",
        "--port",
        String(translatorPort),
        "--load-only",
        "ar,en,he",
        "--disable-web-ui",
      ],
      { cwd: projectDirectory, stdio: "ignore", windowsHide: true }
    );
    child.once("error", (error) => {
      translatorError = `הפעלת שירות התרגום נכשלה: ${error.message}`;
    });
    child.once("exit", (code) => {
      if (!stoppingProcesses.has(child) && code !== 0) {
        translatorError = `שירות התרגום הסתיים עם קוד ${code}.`;
      }
      if (translatorProcess === child) translatorProcess = undefined;
    });
    return child;
  }

  async function ensureTranslator(token = generation) {
    translatorError = "";
    if (await probeTranslatorService()) return;
    if (!localTranslator) {
      throw new Error(`שירות התרגום אינו זמין ב-${translatorUrl}.`);
    }

    translatorStarting = true;
    try {
      if (!translatorProcess || translatorProcess.exitCode !== null) {
        translatorProcess = startLocalTranslator();
      }
      const deadline = Date.now() + STARTUP_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (token !== generation) return;
        if (translatorError) throw new Error(translatorError);
        if (translatorProcess && translatorProcess.exitCode !== null) {
          throw new Error(
            `שירות התרגום הסתיים לפני שהיה מוכן (קוד ${translatorProcess.exitCode}).`
          );
        }
        if (await probeTranslatorService()) return;
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      throw new Error(`שירות התרגום לא עלה בזמן ב-${translatorUrl}.`);
    } finally {
      translatorStarting = false;
    }
  }

  function startTelegramProcess() {
    telegramError = "";
    telegramPrompt = "";
    telegramOutputBuffer = "";
    const child = spawnProcess(
      process.execPath,
      [path.join(projectDirectory, "telegram-agent.js")],
      {
        cwd: projectDirectory,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: false,
      }
    );

    const consumeOutput = (stream, isError) => {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        telegramOutputBuffer = (telegramOutputBuffer + chunk).slice(-2000);
        const prompt = detectLoginPrompt(telegramOutputBuffer);
        if (prompt) telegramPrompt = prompt;
        if (isError) {
          const recentOutput = chunk.trim();
          if (isBenignTelegramDiagnostic(recentOutput)) return;
          if (recentOutput) telegramError = recentOutput.slice(-500);
        }
      });
    };
    consumeOutput(child.stdout, false);
    consumeOutput(child.stderr, true);
    child.once("error", (error) => {
      telegramError = `הפעלת העברת Telegram נכשלה: ${error.message}`;
    });
    child.once("exit", (code) => {
      if (!stoppingProcesses.has(child) && code !== 0) {
        telegramError = telegramError || `שירות Telegram הסתיים עם קוד ${code}.`;
      }
      if (telegramProcess === child) {
        telegramProcess = undefined;
        telegramPrompt = "";
      }
    });
    return child;
  }

  async function ensureTelegram(token = generation) {
    if (await probeManagerService()) {
      if (!telegramProcess || telegramProcess.exitCode !== null) {
        throw new Error("ממשק Telegram כבר פעיל מחוץ ללוח הבקרה. סגור אותו לפני הפעלה נוספת.");
      }
      return;
    }
    if (telegramProcess && telegramProcess.exitCode === null) return;
    if (!(await probeTranslatorService())) {
      throw new Error("יש להפעיל תחילה את שירות התרגום.");
    }

    telegramStarting = true;
    telegramError = "";
    try {
      if (token !== generation) return;
      telegramProcess = startTelegramProcess();
    } finally {
      telegramStarting = false;
    }
  }

  function beginSystemStart() {
    if (systemStartPromise) return;
    const token = ++generation;
    systemStartPromise = (async () => {
      await ensureTranslator(token);
      if (token === generation) await ensureTelegram(token);
    })()
      .catch(async (error) => {
        if (token === generation) {
          if (!(await probeTranslatorService())) translatorError = error.message;
          else telegramError = error.message;
        }
      })
      .finally(() => {
        if (token === generation) systemStartPromise = undefined;
      });
  }

  function beginTranslatorStart() {
    const token = ++generation;
    ensureTranslator(token).catch((error) => {
      if (token === generation) translatorError = error.message;
    });
  }

  async function beginTelegramStart() {
    const token = generation;
    ensureTelegram(token).catch((error) => {
      if (token === generation) telegramError = error.message;
    });
  }

  function stopChild(child) {
    if (child && child.exitCode === null && !child.killed) {
      stoppingProcesses.add(child);
      child.kill();
    }
  }

  function stopTranslator() {
    ++generation;
    stopChild(translatorProcess);
    translatorProcess = undefined;
    translatorStarting = false;
    translatorError = "";
  }

  function stopTelegram() {
    ++generation;
    stopChild(telegramProcess);
    telegramProcess = undefined;
    telegramStarting = false;
    telegramPrompt = "";
    telegramError = "";
  }

  function stopSystem() {
    ++generation;
    stopChild(telegramProcess);
    stopChild(translatorProcess);
    telegramProcess = undefined;
    translatorProcess = undefined;
    telegramStarting = false;
    translatorStarting = false;
    telegramPrompt = "";
    telegramError = "";
    translatorError = "";
    systemStartPromise = undefined;
  }

  async function getStatus() {
    const [translatorReady, managerReady, managerStatus] = await Promise.all([
      probeTranslatorService(),
      probeManagerService(),
      readManagerStatus(managerPort),
    ]);

    let dictionary = { total: 0, approved: 0, error: "" };
    try {
      const entries = loadTransliterationDictionary(dictionaryFile);
      dictionary = {
        total: entries.size,
        approved: [...entries.values()].filter((entry) => entry.approved !== false).length,
        error: "",
      };
    } catch (error) {
      dictionary.error = error.message;
    }

    const hasTranslatorChild = Boolean(
      translatorProcess && translatorProcess.exitCode === null
    );
    const hasTelegramChild = Boolean(telegramProcess && telegramProcess.exitCode === null);

    return {
      updatedAt: new Date().toISOString(),
      translator: {
        state: translatorReady
          ? hasTranslatorChild ? "running" : "external"
          : translatorStarting ? "starting" : translatorError ? "error" : "stopped",
        url: translatorUrl,
        error: translatorError,
        managedByDashboard: hasTranslatorChild,
      },
      telegram: {
        state: managerReady
          ? hasTelegramChild ? "running" : "external"
          : telegramPrompt ? "authentication" : telegramStarting || hasTelegramChild
            ? "starting"
            : telegramError ? "error" : "stopped",
        error: isBenignTelegramDiagnostic(telegramError) ? "" : telegramError,
        prompt: telegramPrompt,
        managerUrl: `http://127.0.0.1:${managerPort}/`,
        managerReady,
        managedByDashboard: hasTelegramChild,
        pendingCount: managerStatus ? managerStatus.pendingCount : null,
        heldCount: managerStatus && Number.isInteger(managerStatus.heldCount)
          ? managerStatus.heldCount
          : 0,
        heldUrl: `http://127.0.0.1:${managerPort}/held`,
        nextSendAt: managerStatus ? managerStatus.nextSendAt : null,
        sending: Boolean(managerStatus && managerStatus.sending),
      },
      dictionary,
      systemStarting: Boolean(systemStartPromise),
    };
  }

  async function handle(request, response) {
    const address = request.socket.remoteAddress;
    const isLoopback =
      address === "127.0.0.1" ||
      address === "::1" ||
      address === "::ffff:127.0.0.1";
    const boundPort = server.address() && server.address().port;
    const expectedHost = `127.0.0.1:${boundPort}`;
    if (!isLoopback || request.headers.host !== expectedHost) {
      writeJson(response, 403, { error: "לוח הבקרה זמין רק במחשב המקומי." });
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url, `http://${expectedHost}`).pathname;
    } catch {
      writeJson(response, 400, { error: "כתובת הבקשה אינה תקינה." });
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

    if (request.method === "GET" && pathname === "/control-panel.js") {
      try {
        const script = fs.readFileSync(scriptFile, "utf8");
        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
          "Content-Type": "application/javascript; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(script);
      } catch (error) {
        writeJson(response, 500, { error: `לא ניתן לטעון את קוד לוח הבקרה: ${error.message}` });
      }
      return;
    }

    if (request.method === "GET" && pathname === "/") {
      try {
        const page = fs.readFileSync(pageFile, "utf8");
        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
          "Content-Type": "text/html; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(page);
      } catch (error) {
        writeJson(response, 500, { error: `לא ניתן לטעון את לוח הבקרה: ${error.message}` });
      }
      return;
    }

    if (request.method === "GET" && pathname === "/api/status") {
      writeJson(response, 200, await getStatus());
      return;
    }

    const mutationPaths = new Set([
      "/api/system/start",
      "/api/system/stop",
      "/api/translator/start",
      "/api/translator/stop",
      "/api/telegram/start",
      "/api/telegram/stop",
      "/api/telegram/input",
    ]);
    if (request.method !== "POST" || !mutationPaths.has(pathname)) {
      writeJson(response, 404, { error: "הפעולה המבוקשת לא נמצאה." });
      return;
    }
    if (request.headers.origin !== `http://${expectedHost}`) {
      writeJson(response, 403, { error: "מקור הבקשה אינו מאושר." });
      return;
    }

    try {
      if (pathname === "/api/system/start") {
        beginSystemStart();
        writeJson(response, 202, { accepted: true });
        return;
      }
      if (pathname === "/api/system/stop") {
        stopSystem();
        writeJson(response, 200, { stopped: true });
        return;
      }
      if (pathname === "/api/translator/start") {
        beginTranslatorStart();
        writeJson(response, 202, { accepted: true });
        return;
      }
      if (pathname === "/api/translator/stop") {
        stopTranslator();
        writeJson(response, 200, { stopped: true });
        return;
      }
      if (pathname === "/api/telegram/start") {
        await beginTelegramStart();
        writeJson(response, 202, { accepted: true });
        return;
      }
      if (pathname === "/api/telegram/stop") {
        stopTelegram();
        writeJson(response, 200, { stopped: true });
        return;
      }

      const body = await readJsonBody(request);
      if (!telegramPrompt || !telegramProcess || telegramProcess.exitCode !== null) {
        writeJson(response, 409, { error: "אין כרגע בקשת התחברות שממתינה לקלט." });
        return;
      }
      if (
        typeof body.value !== "string" ||
        !body.value.trim() ||
        /[\r\n]/u.test(body.value) ||
        body.value.length > 500
      ) {
        writeJson(response, 400, { error: "יש להזין ערך תקין." });
        return;
      }
      if (!telegramProcess.stdin || telegramProcess.stdin.destroyed) {
        writeJson(response, 503, { error: "ערוץ הקלט של שירות Telegram אינו זמין." });
        return;
      }
      telegramProcess.stdin.write(`${body.value}\n`);
      telegramPrompt = "";
      telegramOutputBuffer = "";
      writeJson(response, 200, { submitted: true });
    } catch (error) {
      writeJson(response, 500, { error: error.message });
    }
  }

  const server = http.createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (!response.headersSent) writeJson(response, 500, { error: error.message });
      else response.destroy(error);
    });
  });

  return {
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          resolve(server);
        });
      });
    },
    close() {
      stopSystem();
      return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
    getStatus,
    server,
  };
}

function openControlPanel(url) {
  if (process.platform !== "win32") return;
  const browser = spawn("cmd.exe", ["/c", "start", "", url], {
    stdio: "ignore",
    windowsHide: true,
  });
  browser.once("error", (error) => {
    console.error(`לא ניתן לפתוח דפדפן אוטומטית: ${error.message}. פתח ידנית: ${url}`);
  });
  browser.unref();
}

async function main() {
  validateConfiguration();
  loadTransliterationDictionary(DICTIONARY_FILE);
  const controller = createSystemController();
  const server = await controller.listen();
  const url = `http://127.0.0.1:${server.address().port}/`;
  console.log(`לוח הבקרה זמין ב-${url}`);
  console.log("השירותים מופעלים ונעצרים דרך הדפדפן. השאר חלון זה פתוח.");
  openControlPanel(url);

  const shutdown = () => {
    controller.close().catch((error) =>
      console.error(`סגירת לוח הבקרה נכשלה: ${error.message}`)
    );
    setTimeout(() => process.exit(), 500).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`לא ניתן להפעיל את לוח הבקרה: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  createSystemController,
  detectLoginPrompt,
  isBenignTelegramDiagnostic,
  validateConfiguration,
};
