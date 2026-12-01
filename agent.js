// סוכן שמוריד קבצי קול מקבוצת וואטסאפ ושומר אותם עם תאריך ושעה בשם הקובץ.
//
// שימוש:
//   node agent.js --list            -> מציג את כל הקבוצות (כדי לדעת מה השם המדויק)
//   node agent.js                   -> מפעיל את הסוכן: מוריד הקלטות חדשות (השם לפי שעת ההורדה)
//   node agent.js --history         -> קודם מוריד את כל ההקלטות הקודמות בקבוצה
//                                      (השם לפי שעת השליחה), ואז ממשיך להאזין להקלטות חדשות
//   node agent.js --history=300     -> כמו למעלה, אבל בודק רק את 300 ההודעות האחרונות
//
// הקלטה שכבר הורדה לא תרד שוב (הרשימה נשמרת ב-downloads/.downloaded-ids.txt),
// כך שמותר להריץ --history כמה פעמים שרוצים.
//
// הגדרות (אפשר גם דרך משתני סביבה):
const GROUP_NAME = process.env.GROUP_NAME || "שיעורים-  נתן חיים כהן"; // שים לב: שני רווחים אחרי המקף
const OUTPUT_DIR = process.env.OUTPUT_DIR || "./downloads";

const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream/promises");
const qrcode = require("qrcode-terminal");
const { Client, LocalAuth } = require("whatsapp-web.js");

const LIST_MODE = process.argv.includes("--list");
const historyArg = process.argv.find((a) => a === "--history" || a.startsWith("--history="));
// בלי מספר = כל ההיסטוריה. משתמשים במספר גדול ולא ב-Infinity, כי Infinity לא עובר לדפדפן.
const HISTORY_LIMIT = historyArg
  ? Number(historyArg.split("=")[1]) || Number.MAX_SAFE_INTEGER
  : 0;

const MIME_TO_EXT = {
  "audio/ogg": ".ogg",
  "audio/opus": ".opus",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/m4a": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/amr": ".amr",
  "audio/3gpp": ".3gp",
  "audio/webm": ".webm",
  "audio/flac": ".flac",
};

function extFromMime(mimetype) {
  const base = (mimetype || "").split(";")[0].trim().toLowerCase();
  return MIME_TO_EXT[base] || ".audio";
}

function pad(n) {
  return String(n).padStart(2, "0");
}

// שעה לשם הקובץ (שעון מקומי): 14-35-22. התאריך נמצא בשם התיקייה.
function timeOf(d) {
  return `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

// מונע דריסה אם שני קבצים מקבלים אותו שם
function uniquePath(dir, base, ext) {
  let candidate = path.join(dir, base + ext);
  let i = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}_${i}${ext}`);
    i++;
  }
  return candidate;
}

// תיקייה לכל יום: downloads/2026-11-29
function dayFolder(d) {
  const name = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dir = path.join(OUTPUT_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function isAudioMessage(msg) {
  if (!msg.hasMedia) return false;
  if (msg.type === "audio" || msg.type === "ptt") return true;
  // קובץ קול ששלחו כמסמך
  return msg.type === "document" && (msg._data?.mimetype || "").startsWith("audio/");
}

// רשימת ההודעות שכבר הורדו, כדי שאף הקלטה לא תרד פעמיים
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
const SEEN_FILE = path.join(OUTPUT_DIR, ".downloaded-ids.txt");
const seen = new Set(
  fs.existsSync(SEEN_FILE)
    ? fs.readFileSync(SEEN_FILE, "utf8").split(/\r?\n/).filter(Boolean)
    : []
);

// מוריד הקלטה ושומר אותה. when קובע את התיקייה ואת השעה בשם הקובץ.
// מחזיר { status: "saved", filePath } / { status: "exists" } / { status: "unavailable" }
async function saveAudio(msg, when) {
  const id = msg.id._serialized;
  if (seen.has(id)) return { status: "exists" };
  seen.add(id); // מסמנים מיד, כדי שאותה הודעה לא תתחיל לרדת פעמיים במקביל

  // כותבים לקובץ זמני ורק בסוף משנים את שמו, כדי שהורדה שנקטעה לא תשאיר קובץ חלקי
  const tmp = path.join(OUTPUT_DIR, `.${id.replace(/[^\w.@-]/g, "_")}.part`);
  try {
    // הורדה בזרם: קבצים ארוכים לא נטענים לזיכרון בבת אחת
    const media = await msg.downloadMediaStream();
    if (!media) {
      seen.delete(id);
      return { status: "unavailable" };
    }
    await pipeline(media.stream, fs.createWriteStream(tmp));

    const prefix = msg.type === "ptt" ? "voice" : "audio";
    const filePath = uniquePath(dayFolder(when), `${prefix}_${timeOf(when)}`, extFromMime(media.mimetype));
    fs.renameSync(tmp, filePath);
    fs.appendFileSync(SEEN_FILE, id + "\n");
    return { status: "saved", filePath };
  } catch (err) {
    seen.delete(id);
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// מוריד את כל ההקלטות הקודמות בקבוצה, מהישנה לחדשה
async function downloadHistory(chat) {
  console.log("טוען את ההודעות הקודמות בקבוצה (בקבוצה גדולה זה יכול לקחת כמה דקות)...");
  const messages = await chat.fetchMessages({ limit: HISTORY_LIMIT });
  messages.sort((a, b) => a.timestamp - b.timestamp);
  const audio = messages.filter(isAudioMessage);

  const oldest = messages.length
    ? new Date(messages[0].timestamp * 1000).toLocaleDateString("he-IL")
    : "-";
  console.log(`נבדקו ${messages.length} הודעות (הישנה ביותר מ-${oldest}), מתוכן ${audio.length} הקלטות.`);

  let saved = 0, existed = 0, unavailable = 0, failed = 0;
  for (const [i, msg] of audio.entries()) {
    const tag = `[${i + 1}/${audio.length}]`;
    const sentAt = new Date(msg.timestamp * 1000);
    try {
      const r = await saveAudio(msg, sentAt);
      if (r.status === "saved") {
        saved++;
        console.log(`${tag} נשמר: ${r.filePath}`);
      } else if (r.status === "exists") {
        existed++;
      } else {
        unavailable++;
        console.warn(`${tag} ההקלטה מ-${sentAt.toLocaleString("he-IL")} כבר לא זמינה בוואטסאפ.`);
      }
    } catch (err) {
      failed++;
      console.error(`${tag} שגיאה בהקלטה מ-${sentAt.toLocaleString("he-IL")}: ${err.message}`);
    }
  }
  console.log(
    `סיום ההורדה של ההקלטות הקודמות: ${saved} נשמרו, ${existed} כבר היו, ` +
      `${unavailable} לא זמינות, ${failed} נכשלו.`
  );
}

// מחפש Chrome או Edge שכבר מותקנים במחשב (כדי לא להסתמך על Chromium שמורד ב-npm install).
// אפשר גם לקבוע ידנית: set CHROME_PATH=C:\path\to\chrome.exe
function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA &&
      path.join(process.env.LOCALAPPDATA, "Google\\Chrome\\Application\\chrome.exe"),
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

const browserPath = findBrowser();
if (browserPath) console.log(`משתמש בדפדפן: ${browserPath}`);

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: "./.wwebjs_auth" }),
  // גרסה שמורה ישנה של וואטסאפ ווב גורמת לתקיעה אחרי ההתחברות (ready לא מגיע)
  webVersionCache: { type: "none" },
  puppeteer: {
    headless: true,
    executablePath: browserPath, // אם undefined, Puppeteer ינסה את ה-Chromium שהורד
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
    // טעינת כל ההיסטוריה של קבוצה גדולה יכולה לקחת יותר מברירת המחדל (3 דקות)
    protocolTimeout: 10 * 60 * 1000,
  },
});

client.on("qr", (qr) => {
  console.log("סרוק את הקוד עם וואטסאפ בטלפון (מכשירים מקושרים > קישור מכשיר):");
  qrcode.generate(qr, { small: true });
});

client.on("authenticated", () => console.log("התחברות הצליחה. ממתין לסנכרון..."));
client.on("loading_screen", (percent, message) => console.log(`טוען: ${percent}% ${message || ""}`));
client.on("change_state", (state) => console.log("מצב:", state));
client.on("auth_failure", (m) => console.error("שגיאת התחברות:", m));
client.on("disconnected", (r) => console.warn("התנתק:", r));

let historyStarted = false; // ready יכול להגיע שוב אחרי התחברות מחדש

client.on("ready", async () => {
  if (LIST_MODE) {
    const chats = await client.getChats();
    console.log("\nהקבוצות שלך:");
    chats.filter((c) => c.isGroup).forEach((c) => console.log(` - ${c.name}`));
    await client.destroy();
    process.exit(0);
  }

  const chats = await client.getChats();
  const found = chats.find((c) => c.isGroup && c.name === GROUP_NAME);
  if (!found) {
    console.error(`לא נמצאה קבוצה בשם "${GROUP_NAME}". הרץ: node agent.js --list`);
    await client.destroy();
    process.exit(1);
  }
  console.log(`הסוכן פעיל ומאזין לקבוצה: "${GROUP_NAME}". שומר אל: ${path.resolve(OUTPUT_DIR)}`);

  if (HISTORY_LIMIT && !historyStarted) {
    historyStarted = true;
    try {
      await downloadHistory(found);
    } catch (err) {
      console.error("שגיאה בטעינת ההודעות הקודמות:", err.message);
    }
  }
});

// message_create תופס גם הודעות נכנסות וגם הודעות שאתה שולח בעצמך.
// הוא לא מופעל על הודעות ישנות שנטענות מההיסטוריה.
client.on("message_create", async (msg) => {
  try {
    if (LIST_MODE) return;
    if (!isAudioMessage(msg)) return;

    const chat = await msg.getChat();
    if (!chat.isGroup || chat.name !== GROUP_NAME) return;

    const r = await saveAudio(msg, new Date()); // הקלטה חדשה: השם לפי שעת ההורדה
    if (r.status === "saved") console.log(`נשמר: ${r.filePath}`);
    else if (r.status === "unavailable")
      console.warn("לא הצלחתי להוריד את המדיה (ייתכן שהקובץ כבר לא זמין).");
  } catch (err) {
    console.error("שגיאה בהורדת קובץ:", err.message);
  }
});

client.initialize();
