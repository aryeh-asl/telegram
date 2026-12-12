const startSystemButton = document.querySelector("#start-system");
const stopSystemButton = document.querySelector("#stop-system");
const systemMessage = document.querySelector("#system-message");
const translatorBadge = document.querySelector("#translator-state");
const translatorDetail = document.querySelector("#translator-detail");
const telegramBadge = document.querySelector("#telegram-state");
const telegramDetail = document.querySelector("#telegram-detail");
const telegramQueue = document.querySelector("#telegram-queue");
const dictionaryCount = document.querySelector("#dictionary-count");
const dictionaryDetail = document.querySelector("#dictionary-detail");
const managerLink = document.querySelector("#manager-link");
const heldLink = document.querySelector("#held-link");
const authPanel = document.querySelector("#auth-panel");
const authTitle = document.querySelector("#auth-title");
const authHint = document.querySelector("#auth-hint");
const authForm = document.querySelector("#auth-form");
const authValue = document.querySelector("#auth-value");
const authSubmit = document.querySelector("#auth-submit");
const authStatus = document.querySelector("#auth-status");
const lastUpdated = document.querySelector("#last-updated");
let sendDeadline = null;
let queuedCount = null;
let isSending = false;

const stateLabels = {
  running: "פעיל",
  external: "פעיל חיצונית",
  starting: "מתחיל",
  authentication: "נדרשת התחברות",
  stopped: "כבוי",
  error: "שגיאה",
};
const promptDetails = {
  phone: {
    title: "נדרש מספר הטלפון של חשבון Telegram",
    hint: "הזן מספר טלפון מלא, כולל קידומת מדינה. המידע נשלח רק לשירות המקומי במחשב.",
    label: "מספר טלפון",
    type: "tel",
    autocomplete: "tel",
  },
  code: {
    title: "נדרש קוד אימות של Telegram",
    hint: "הזן את קוד האימות שקיבלת באפליקציית Telegram.",
    label: "קוד אימות",
    type: "text",
    autocomplete: "one-time-code",
  },
  password: {
    title: "נדרשת סיסמת האימות הדו-שלבי",
    hint: "הסיסמה נשלחת לשירות המקומי ואינה נשמרת בלוח הבקרה.",
    label: "סיסמה",
    type: "password",
    autocomplete: "current-password",
  },
};

async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `שגיאת שרת (${response.status}).`);
  return result;
}

function setBadge(element, state) {
  element.textContent = stateLabels[state] || "לא ידוע";
  element.className = `status-badge ${state || ""}`;
}

function formatTimeRemaining(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function renderQueueStatus() {
  if (!Number.isInteger(queuedCount) || !Number.isFinite(sendDeadline)) {
    telegramQueue.textContent = "תור וזמן השליחה יוצגו כשהעברת Telegram פעילה.";
    return;
  }
  const queueLabel = queuedCount === 1 ? "הודעה אחת ממתינה לשליחה" : `${queuedCount} הודעות ממתינות לשליחה`;
  const sendingLabel = isSending ? " · מתבצעת שליחה כרגע" : "";
  telegramQueue.textContent =
    `${queueLabel} · השליחה הבאה בעוד ${formatTimeRemaining(sendDeadline - Date.now())}${sendingLabel}`;
}

function renderStatus(status) {
  const telegramError = /^\s*◇\s*injected env \(\d+\) from \.env\s*$/u.test(
    status.telegram.error || ""
  )
    ? ""
    : status.telegram.error;
  setBadge(translatorBadge, status.translator.state);
  translatorDetail.textContent = status.translator.error ||
    `${status.translator.url}${status.translator.managedByDashboard ? " · מנוהל מלוח הבקרה" : ""}`;
  translatorDetail.classList.toggle("service-error", Boolean(status.translator.error));

  setBadge(telegramBadge, status.telegram.state);
  telegramDetail.textContent = telegramError ||
    (status.telegram.state === "external"
      ? "ממשק Telegram פעיל מתהליך אחר; לוח הבקרה אינו יכול לעצור אותו."
      : status.telegram.state === "authentication"
        ? "נדרשת פעולה להשלמת ההתחברות."
        : status.telegram.managerReady
          ? "שירות העברת ההודעות וממשק ניהול הקבוצות זמינים."
          : status.telegram.managedByDashboard
            ? "התהליך פועל. ממתין להתחברות או לטעינת ממשק הניהול."
            : "ממשק ניהול הקבוצות יהיה זמין כשהשירות יעלה.");
  telegramDetail.classList.toggle("service-error", Boolean(telegramError));
  queuedCount = Number.isInteger(status.telegram.pendingCount)
    ? status.telegram.pendingCount
    : null;
  sendDeadline = Number.isFinite(status.telegram.nextSendAt)
    ? status.telegram.nextSendAt
    : null;
  isSending = status.telegram.sending;
  renderQueueStatus();

  dictionaryCount.replaceChildren();
  if (status.dictionary.error) {
    dictionaryCount.textContent = "לא זמין";
    dictionaryDetail.textContent = status.dictionary.error;
    dictionaryDetail.classList.add("service-error");
  } else {
    dictionaryCount.append(
      document.createTextNode(String(status.dictionary.total)),
      Object.assign(document.createElement("small"), {
        textContent:
          ` ערכים · ${status.dictionary.approved} מאושרים · ` +
          `${status.dictionary.total - status.dictionary.approved} ממתינים לאישור`,
      })
    );
    dictionaryDetail.textContent = "זהו המילון המקומי שבו משתמש שירות התרגום לפני הפנייה למתרגם החיצוני.";
    dictionaryDetail.classList.remove("service-error");
  }

  const heldCount = status.telegram.managerReady ? status.telegram.heldCount || 0 : 0;
  heldLink.hidden = !heldCount;
  heldLink.href = status.telegram.heldUrl || "";
  heldLink.textContent = heldCount === 1
    ? "הודעה אחת לא נשלחה וממתינה להחלטתך. לחץ לפתיחה בחלון נפרד"
    : `${heldCount} הודעות לא נשלחו וממתינות להחלטתך. לחץ לפתיחה בחלון נפרד`;
  managerLink.hidden = !status.telegram.managerReady;
  managerLink.href = status.telegram.managerUrl;

  const prompt = promptDetails[status.telegram.prompt];
  authPanel.hidden = !prompt;
  if (prompt) {
    authTitle.textContent = prompt.title;
    authHint.textContent = prompt.hint;
    authValue.type = prompt.type;
    authValue.autocomplete = prompt.autocomplete;
    authValue.setAttribute("aria-label", prompt.label);
    authValue.placeholder = prompt.label;
    if (document.activeElement !== authValue) authValue.focus();
  }
  lastUpdated.textContent = `עדכון אחרון: ${new Date(status.updatedAt).toLocaleTimeString("he-IL")}`;
}

async function refreshStatus() {
  try {
    renderStatus(await request("/api/status"));
  } catch (error) {
    systemMessage.textContent = `לא ניתן לקרוא את מצב המערכת: ${error.message}`;
  }
}

async function postAction(path, message) {
  systemMessage.textContent = message;
  try {
    await request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    systemMessage.textContent = "הפקודה התקבלה.";
    await refreshStatus();
  } catch (error) {
    systemMessage.textContent = error.message;
  }
}

startSystemButton.addEventListener("click", () =>
  postAction("/api/system/start", "מפעיל את שירות התרגום ואת העברת ההודעות...")
);
stopSystemButton.addEventListener("click", () =>
  postAction("/api/system/stop", "עוצר את השירותים שהופעלו מלוח הבקרה...")
);
for (const button of document.querySelectorAll("[data-action]")) {
  button.addEventListener("click", () => {
    const path = button.dataset.action;
    const stopping = path.endsWith("/stop");
    postAction(path, stopping ? "עוצר את השירות..." : "מפעיל את השירות...");
  });
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authSubmit.disabled = true;
  authStatus.textContent = "שולח את פרטי ההתחברות לשירות המקומי...";
  try {
    await request("/api/telegram/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: authValue.value }),
    });
    authValue.value = "";
    authStatus.textContent = "הקלט נשלח. ממתין לשלב הבא...";
    await refreshStatus();
  } catch (error) {
    authStatus.textContent = error.message;
  } finally {
    authSubmit.disabled = false;
  }
});

refreshStatus();
setInterval(refreshStatus, 2000);
setInterval(renderQueueStatus, 1000);
