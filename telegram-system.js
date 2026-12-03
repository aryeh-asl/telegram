require("dotenv").config({ path: require("node:path").join(__dirname, ".env") });

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const {
  loadTransliterationDictionary,
} = require("./transliteration-dictionary");

const PROJECT_DIRECTORY = __dirname;
const DICTIONARY_FILE = path.join(PROJECT_DIRECTORY, "transliteration-dictionary.json");
const TELEGRAM_MANAGER_PORT = Number(process.env.TELEGRAM_MANAGER_PORT || 8765);
const LIBRETRANSLATE_URL = (
  process.env.LIBRETRANSLATE_URL || "http://127.0.0.1:5001"
).replace(/\/+$/, "");
const LIBRETRANSLATE_URL_OBJECT = new URL(LIBRETRANSLATE_URL);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const STARTUP_TIMEOUT_MS = 5 * 60 * 1000;

let telegramProcess;
let translatorProcess;
let telegramStartError;
let translatorStartError;
let shuttingDown = false;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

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
  if (
    !Number.isInteger(TELEGRAM_MANAGER_PORT) ||
    TELEGRAM_MANAGER_PORT < 1024 ||
    TELEGRAM_MANAGER_PORT > 65535
  ) {
    throw new Error("TELEGRAM_MANAGER_PORT חייב להיות מספר בין 1024 ל-65535.");
  }
  if (
    isLocalTranslator() &&
    getTranslatorPort() === TELEGRAM_MANAGER_PORT
  ) {
    throw new Error(
      "פורט LibreTranslate ופורט ממשק המילון אינם יכולים להיות זהים."
    );
  }
}

async function probeLibreTranslate() {
  try {
    const response = await fetch(`${LIBRETRANSLATE_URL}/languages`, {
      signal: AbortSignal.timeout(4000),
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

function startLocalLibreTranslate() {
  const executable = process.platform === "win32"
    ? path.join(PROJECT_DIRECTORY, ".libretranslate-venv", "Scripts", "libretranslate.exe")
    : path.join(PROJECT_DIRECTORY, ".libretranslate-venv", "bin", "libretranslate");
  if (!fs.existsSync(executable)) {
    throw new Error(
      `לא נמצא LibreTranslate מקומי: ${executable}. יש להתקין אותו או להגדיר LIBRETRANSLATE_URL לשירות קיים.`
    );
  }

  const child = spawn(
    executable,
    [
      "--host",
      "127.0.0.1",
      "--port",
      String(getTranslatorPort()),
      "--load-only",
      "ar,en,he",
      "--disable-web-ui",
    ],
    {
      cwd: PROJECT_DIRECTORY,
      stdio: "inherit",
      windowsHide: false,
    }
  );
  child.once("error", (error) => {
    translatorStartError = error;
    console.error(`לא ניתן להפעיל את LibreTranslate: ${error.message}`);
  });
  child.once("exit", (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`LibreTranslate הסתיים עם קוד ${code}.`);
    }
  });
  return child;
}

async function ensureLibreTranslate() {
  if (await probeLibreTranslate()) {
    console.log(`LibreTranslate זמין ב-${LIBRETRANSLATE_URL}; משתמש בשירות הקיים.`);
    return;
  }
  if (!isLocalTranslator()) {
    throw new Error(
      `לא ניתן להגיע לשירות LibreTranslate ב-${LIBRETRANSLATE_URL}. בדוק את הכתובת והחיבור.`
    );
  }

  console.log(`מפעיל LibreTranslate מקומי ב-${LIBRETRANSLATE_URL}...`);
  translatorProcess = startLocalLibreTranslate();
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (translatorStartError) {
      throw new Error(
        `לא ניתן להפעיל את LibreTranslate: ${translatorStartError.message}`
      );
    }
    if (translatorProcess.exitCode !== null) {
      throw new Error(
        `LibreTranslate הסתיים לפני שהשירות היה מוכן (קוד ${translatorProcess.exitCode}).`
      );
    }
    if (await probeLibreTranslate()) {
      console.log("LibreTranslate מוכן.");
      return;
    }
    await delay(1500);
  }
  throw new Error(
    `LibreTranslate לא עלה בזמן ב-${LIBRETRANSLATE_URL}. בדוק את הודעות השירות בחלון זה.`
  );
}

async function waitForDictionaryManager() {
  const managerUrl = `http://127.0.0.1:${TELEGRAM_MANAGER_PORT}`;
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (telegramStartError) {
      throw new Error(
        `לא ניתן להפעיל את שירות Telegram: ${telegramStartError.message}`
      );
    }
    if (telegramProcess.exitCode !== null) {
      throw new Error(
        `שירות Telegram הסתיים לפני שממשק המילון עלה (קוד ${telegramProcess.exitCode}).`
      );
    }
    try {
      const response = await fetch(managerUrl, {
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const page = await response.text();
        if (page.includes("dictionary-panel")) return managerUrl;
      }
    } catch {}
    await delay(1000);
  }
  throw new Error(
    `ממשק המילון לא עלה בזמן ב-${managerUrl}. בדוק את הודעות שירות Telegram.`
  );
}

function openDictionaryManager(url) {
  if (process.platform !== "win32") {
    throw new Error("פתיחה אוטומטית של הדפדפן נתמכת כרגע ב-Windows בלבד.");
  }
  const browser = spawn("cmd.exe", ["/c", "start", "", url], {
    stdio: "ignore",
    windowsHide: true,
  });
  browser.once("error", (error) => {
    console.error(`לא ניתן לפתוח דפדפן: ${error.message}. פתח ידנית: ${url}`);
  });
  browser.unref();
}

function stopStartedProcesses() {
  shuttingDown = true;
  if (telegramProcess && telegramProcess.exitCode === null) {
    telegramProcess.kill();
  }
  if (translatorProcess && translatorProcess.exitCode === null) {
    translatorProcess.kill();
  }
}

async function runTelegramAgent() {
  telegramStartError = undefined;
  telegramProcess = spawn(
    process.execPath,
    [path.join(PROJECT_DIRECTORY, "telegram-agent.js")],
    {
      cwd: PROJECT_DIRECTORY,
      stdio: "inherit",
      windowsHide: false,
    }
  );
  telegramProcess.once("error", (error) => {
    telegramStartError = error;
    console.error(`לא ניתן להפעיל את שירות Telegram: ${error.message}`);
  });

  const managerUrl = await waitForDictionaryManager();
  console.log(`פותח את ממשק המילון: ${managerUrl}`);
  openDictionaryManager(managerUrl);

  if (telegramProcess.exitCode !== null) return telegramProcess.exitCode;
  return new Promise((resolve) => {
    telegramProcess.once("exit", (code) => resolve(code || 0));
  });
}

async function main() {
  process.chdir(PROJECT_DIRECTORY);
  validateConfiguration();
  const dictionary = loadTransliterationDictionary(DICTIONARY_FILE);
  console.log(`המילון המקומי נטען (${dictionary.size} ערכים).`);
  await ensureLibreTranslate();
  console.log("מפעיל את שירות העברת ההודעות ב-Telegram...");
  process.exitCode = await runTelegramAgent();
}

async function checkConfiguration() {
  process.chdir(PROJECT_DIRECTORY);
  validateConfiguration();
  const dictionary = loadTransliterationDictionary(DICTIONARY_FILE);
  if (!(await probeLibreTranslate())) {
    throw new Error(`LibreTranslate אינו זמין ב-${LIBRETRANSLATE_URL}.`);
  }
  console.log(
    `בדיקת ההפעלה הצליחה: ${dictionary.size} ערכי מילון, LibreTranslate זמין ב-${LIBRETRANSLATE_URL}, וממשק המילון ייפתח בפורט ${TELEGRAM_MANAGER_PORT}.`
  );
}

process.once("SIGINT", stopStartedProcesses);
process.once("SIGTERM", stopStartedProcesses);

const start = process.argv.includes("--check") ? checkConfiguration : main;
start()
  .catch((error) => {
    console.error(`ההפעלה נכשלה: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(stopStartedProcesses);
