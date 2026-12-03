const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  createSystemController,
  detectLoginPrompt,
  isBenignTelegramDiagnostic,
} = require("../telegram-control-panel");

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.exitCode = null;
    this.killed = false;
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.input = "";
    this.stdin.on("data", (chunk) => {
      this.input += chunk.toString();
    });
  }

  kill() {
    this.killed = true;
    this.exitCode = 0;
    this.emit("exit", 0);
    return true;
  }
}

async function post(origin, route, body = {}) {
  return fetch(`${origin}${route}`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("detects Telegram authentication prompts for browser-based login", () => {
  assert.equal(detectLoginPrompt("מספר טלפון Telegram (כולל קידומת מדינה): "), "phone");
  assert.equal(detectLoginPrompt("קוד האימות שנשלח מ-Telegram: "), "code");
  assert.equal(detectLoginPrompt("סיסמת אימות דו-שלבי: "), "password");
  assert.equal(detectLoginPrompt("Userbot פעיל"), "");
  assert.equal(isBenignTelegramDiagnostic("◇ injected env (0) from .env"), true);
  assert.equal(isBenignTelegramDiagnostic("Error: Telegram connection failed"), false);
});

test("serves local system status and accepts authentication input only when requested", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-control-panel-"));
  const dictionaryFile = path.join(directory, "dictionary.json");
  const pageFile = path.join(directory, "control-panel.html");
  fs.writeFileSync(
    dictionaryFile,
    JSON.stringify({
      مرحبا: { transliteration: "מַרְחַבָּא", translation: "שלום" },
      سفر: { transliteration: "סֵפֶר", translation: "", approved: false },
    })
  );
  fs.writeFileSync(pageFile, "<main>control panel</main>");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const child = new FakeChild();
  let translatorReady = true;
  let managerReady = false;
  const nextSendAt = Date.now() + 60_000;
  const controller = createSystemController({
    port: 0,
    pageFile,
    dictionaryFile,
    managerPort: 8765,
    translatorUrl: "http://127.0.0.1:5001",
    localTranslator: false,
    probeTranslatorService: async () => translatorReady,
    probeManagerService: async () => managerReady,
    readManagerStatus: async () => ({
      pendingCount: 3,
      nextSendAt,
      sending: false,
      intervalMinutes: 10,
    }),
    spawnProcess: () => child,
  });
  const server = await controller.listen();
  t.after(() => controller.close());
  const origin = `http://127.0.0.1:${server.address().port}`;

  const page = await fetch(origin);
  const pageText = await page.text();
  assert.equal(page.status, 200, pageText);
  assert.equal(pageText, "<main>control panel</main>");

  const statusResponse = await fetch(`${origin}/api/status`);
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.dictionary.total, 2);
  assert.equal(status.dictionary.approved, 1);
  assert.equal(status.telegram.state, "stopped");
  assert.equal(status.telegram.pendingCount, 3);
  assert.equal(status.telegram.nextSendAt, nextSendAt);

  const rejectedOrigin = await fetch(`${origin}/api/system/start`, {
    method: "POST",
    headers: { Origin: "http://example.invalid", "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(rejectedOrigin.status, 403);

  const startResponse = await post(origin, "/api/telegram/start");
  assert.equal(startResponse.status, 202, JSON.stringify(await startResponse.json()));
  child.stdout.write("מספר טלפון Telegram (כולל קידומת מדינה): ");
  const promptStatus = await (await fetch(`${origin}/api/status`)).json();
  assert.equal(promptStatus.telegram.state, "authentication");
  assert.equal(promptStatus.telegram.prompt, "phone");

  const inputResponse = await post(origin, "/api/telegram/input", { value: "+972501234567" });
  assert.equal(inputResponse.status, 200, JSON.stringify(await inputResponse.json()));
  assert.equal(child.input, "+972501234567\n");

  managerReady = true;
  const runningStatus = await (await fetch(`${origin}/api/status`)).json();
  assert.equal(runningStatus.telegram.state, "running");
  assert.equal(runningStatus.telegram.managerReady, true);

  const stopResponse = await post(origin, "/api/system/stop");
  assert.equal(stopResponse.status, 200);
  assert.equal(child.killed, true);
  translatorReady = false;
});

test("starts and stops both managed services from one browser command", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-control-start-"));
  const executable = path.join(
    directory,
    ".libretranslate-venv",
    "Scripts",
    "libretranslate.exe"
  );
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, "");
  const dictionaryFile = path.join(directory, "dictionary.json");
  fs.writeFileSync(dictionaryFile, "{}");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  let translatorReady = false;
  const children = [];
  const controller = createSystemController({
    port: 0,
    pageFile: path.join(directory, "control-panel.html"),
    dictionaryFile,
    projectDirectory: directory,
    managerPort: 8765,
    translatorUrl: "http://127.0.0.1:5001",
    localTranslator: true,
    translatorPort: 5001,
    probeTranslatorService: async () => translatorReady,
    probeManagerService: async () => false,
    readManagerStatus: async () => null,
    spawnProcess: (command) => {
      const child = new FakeChild();
      children.push(child);
      if (command === executable) translatorReady = true;
      return child;
    },
  });
  const server = await controller.listen();
  t.after(() => controller.close());
  const origin = `http://127.0.0.1:${server.address().port}`;

  const response = await post(origin, "/api/system/start");
  assert.equal(response.status, 202);

  let status;
  for (let attempt = 0; attempt < 20; attempt++) {
    status = await (await fetch(`${origin}/api/status`)).json();
    if (children.length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(children.length, 2);
  assert.equal(status.translator.state, "running");
  assert.equal(status.translator.managedByDashboard, true);
  assert.equal(status.telegram.state, "starting");

  const stopResponse = await post(origin, "/api/system/stop");
  assert.equal(stopResponse.status, 200);
  assert.equal(children.every((child) => child.killed), true);
});
