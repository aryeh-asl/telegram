const heldList = document.querySelector("#held-list");
const statusElement = document.querySelector("#status");
let renderedKey = "";
// While the user is typing a translation the list is not re-rendered.
let editingId = null;

function showStatus(message, isError = false) {
  statusElement.textContent = message;
  statusElement.classList.toggle("error", isError);
}

async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `שגיאת שרת (${response.status}).`);
  return result;
}

function formatTime(milliseconds) {
  return Number.isFinite(milliseconds)
    ? new Date(milliseconds).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })
    : "";
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function decide(message, action, buttons, translation) {
  if (action === "discard" && !window.confirm("למחוק את ההודעה מהתור? היא לא תישלח.")) return;
  for (const button of buttons) button.disabled = true;
  showStatus("שומר את ההחלטה...");
  try {
    const result = await request("/api/held-messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: message.id, action, translation }),
    });
    editingId = null;
    showStatus(result.message);
    await refresh(true);
  } catch (error) {
    showStatus(error.message, true);
    for (const button of buttons) button.disabled = false;
  }
}

function renderMessage(message) {
  const card = element("article", "held");
  const head = element("div", "held-head");
  head.append(
    element("span", "held-source", message.source || "מקור לא ידוע"),
    element("span", "muted", [
      message.date ? `התקבלה ${formatTime(message.date)}` : "",
      message.problem.at ? `נכשלה ${formatTime(message.problem.at)}` : "",
    ].filter(Boolean).join(" · "))
  );
  card.append(head);
  card.append(element("div", "held-text", message.text || "(הודעה ללא טקסט, למשל תמונה או קובץ)"));

  const errors = element("ul", "held-errors");
  for (const error of message.problem.errors || []) {
    errors.append(element("li", "", error.destination ? `${error.destination}: ${error.message}` : error.message));
  }
  card.append(errors);
  if (message.deliveredTo.length) {
    card.append(element("div", "held-delivery muted", `כבר נשלחה אל: ${message.deliveredTo.join(", ")}`));
  }
  if (message.waitingFor.length) {
    card.append(element("div", "held-delivery", `תישלח אל: ${message.waitingFor.join(", ")}`));
  }

  const actions = element("div", "held-actions");
  const retry = element("button", "", "נסה שוב");
  const translate = element("button", "secondary", "הקלד תרגום בעצמי");
  const noTranslation = element("button", "secondary", "שלח בלי תרגום");
  const discard = element("button", "remove", "מחק מהתור");
  for (const button of [retry, translate, noTranslation, discard]) button.type = "button";
  const hasText = Boolean(message.text && message.text.trim());
  actions.append(retry);
  if (hasText) actions.append(translate, noTranslation);
  actions.append(discard);
  card.append(actions);

  const form = element("form", "translation-form");
  form.hidden = editingId !== message.id;
  const label = element("label", "", "תרגום לעברית");
  const textarea = document.createElement("textarea");
  textarea.dir = "rtl";
  textarea.required = true;
  textarea.maxLength = 3000;
  label.htmlFor = textarea.id = `translation-${message.id.replace(/[^0-9a-z]/gi, "-")}`;
  const hint = element("div", "muted", message.transliteration ? `תעתיק: ${message.transliteration}` : "");
  const row = element("div", "row");
  const save = element("button", "", "שמור ושחרר לשליחה");
  const cancel = element("button", "secondary", "ביטול");
  save.type = "submit";
  cancel.type = "button";
  row.append(save, cancel);
  form.append(label, textarea, hint, row);
  card.append(form);

  const buttons = [retry, translate, noTranslation, discard, save, cancel];
  retry.addEventListener("click", () => decide(message, "retry", buttons));
  noTranslation.addEventListener("click", () => decide(message, "no-translation", buttons));
  discard.addEventListener("click", () => decide(message, "discard", buttons));
  translate.addEventListener("click", () => {
    editingId = message.id;
    form.hidden = false;
    textarea.focus();
  });
  cancel.addEventListener("click", () => {
    editingId = null;
    form.hidden = true;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    decide(message, "translation", buttons, textarea.value);
  });
  return card;
}

async function refresh(force = false) {
  let result;
  try {
    result = await request("/api/held-messages");
  } catch (error) {
    showStatus(`לא ניתן לקרוא את ההודעות: ${error.message}`, true);
    return;
  }
  const key = JSON.stringify(result.messages);
  if (!force && (key === renderedKey || editingId)) return;
  renderedKey = key;
  document.title = result.messages.length
    ? `(${result.messages.length}) הודעות שנכשלו — Telegram`
    : "הודעות שנכשלו — Telegram";
  heldList.replaceChildren();
  if (!result.messages.length) {
    heldList.append(element("p", "empty muted", "אין הודעות שנכשלו. הכל נשלח כרגיל."));
    return;
  }
  for (const message of result.messages) heldList.append(renderMessage(message));
}

refresh(true);
setInterval(refresh, 3000);
