const assert = require("node:assert/strict");
const test = require("node:test");
const {
  deliverToDestinations,
  holdPendingItem,
  listHeldItems,
  resolveHeldItem,
  getForwardedMessageId,
  migrateLegacyDelivery,
  sendSupplementReply,
} = require("../telegram-agent");

function fakeClient({ failForwardTo = new Set(), failReplyTo = new Set(), invalid = false } = {}) {
  const calls = [];
  let nextId = 100;
  return {
    calls,
    async forwardMessages(entity, options) {
      calls.push({ type: "forward", to: entity, messages: options.messages });
      if (invalid) throw new Error("MESSAGE_ID_INVALID");
      if (failForwardTo.has(entity)) throw new Error("CHAT_WRITE_FORBIDDEN");
      return [{ id: nextId++ }];
    },
    async sendMessage(entity, options) {
      calls.push({ type: "reply", to: entity, replyTo: options.replyTo, message: options.message });
      if (failReplyTo.has(entity)) throw new Error("FLOOD_WAIT");
      return { id: nextId++ };
    },
  };
}

const destinations = [
  { key: "username:first", name: "First", entity: "first" },
  { key: "username:second", name: "Second", entity: "second" },
];

test("sends each message and its translation reply to every destination", async () => {
  const client = fakeClient();
  const item = { messageId: 7, text: "مرحبا" };
  let saves = 0;
  let builds = 0;

  const result = await deliverToDestinations({
    client,
    item,
    source: "source",
    destinations,
    buildSupplement: async () => {
      builds++;
      return "תרגום";
    },
    saveProgress: () => saves++,
  });

  assert.deepEqual(result, { complete: true, invalidMessageError: null, errors: [] });
  assert.equal(builds, 1);
  assert.deepEqual(
    client.calls.map((call) => [call.type, call.to, call.replyTo]),
    [
      ["forward", "first", undefined],
      ["reply", "first", 100],
      ["forward", "second", undefined],
      ["reply", "second", 102],
    ]
  );
  assert.ok(saves >= 4);
  assert.equal(item.deliveries["username:first"].done, true);
  assert.equal(item.deliveries["username:second"].done, true);
});

test("a failing destination is retried later without resending to the others", async () => {
  const item = { messageId: 7, text: "مرحبا" };
  const first = await deliverToDestinations({
    client: fakeClient({ failReplyTo: new Set(["second"]) }),
    item,
    source: "source",
    destinations,
    buildSupplement: async () => "תרגום",
    saveProgress() {},
  });
  assert.equal(first.complete, false);
  assert.deepEqual(first.errors, [{ destination: "Second", message: "FLOOD_WAIT" }]);

  const retryClient = fakeClient();
  const second = await deliverToDestinations({
    client: retryClient,
    item,
    source: "source",
    destinations,
    buildSupplement: async () => "תרגום",
    saveProgress() {},
  });
  assert.equal(second.complete, true);
  // Only the missing translation reply is sent, to the original forwarded message.
  assert.deepEqual(
    retryClient.calls.map((call) => [call.type, call.to, call.replyTo]),
    [["reply", "second", 102]]
  );
});

test("a destination added later receives messages still in the queue", async () => {
  const item = { messageId: 7, text: "" };
  await deliverToDestinations({
    client: fakeClient(),
    item,
    source: "source",
    destinations: destinations.slice(0, 1),
    buildSupplement: async () => assert.fail("no text, no supplement"),
    saveProgress() {},
  });
  const client = fakeClient();
  const result = await deliverToDestinations({
    client,
    item,
    source: "source",
    destinations,
    buildSupplement: async () => assert.fail("no text, no supplement"),
    saveProgress() {},
  });
  assert.equal(result.complete, true);
  assert.deepEqual(client.calls.map((call) => [call.type, call.to]), [["forward", "second"]]);
});

test("reports a source message Telegram no longer accepts", async () => {
  const result = await deliverToDestinations({
    client: fakeClient({ invalid: true }),
    item: { messageId: 7, text: "" },
    source: "source",
    destinations,
    buildSupplement: async () => "",
    saveProgress() {},
  });
  assert.equal(result.complete, false);
  assert.match(result.invalidMessageError.message, /MESSAGE_ID_INVALID/);
});

test("moves single-destination progress to the destination it was sent to", () => {
  const item = {
    id: "1:7",
    originalForwardedMessageId: 55,
    originalForwarded: true,
    hebrewSupplementSentChunks: 1,
  };
  assert.equal(migrateLegacyDelivery(item, "username:first"), true);
  assert.deepEqual(item, {
    id: "1:7",
    deliveries: { "username:first": { forwardedMessageId: 55, sentChunks: 1 } },
  });
  assert.equal(migrateLegacyDelivery(item, "username:first"), false);
  const fresh = { id: "1:8" };
  assert.equal(migrateLegacyDelivery(fresh, "username:first"), false);
  assert.deepEqual(fresh, { id: "1:8" });
});

test("uses the forwarded destination message as the Hebrew supplement reply target", async () => {
  const replyToMessageId = getForwardedMessageId([{ id: 741 }]);
  let sentMessage;

  await sendSupplementReply(
    {
      sendMessage: async (destination, options) => {
        sentMessage = { destination, options };
      },
    },
    "destination",
    "תרגום לעברית:\nשלום",
    replyToMessageId
  );

  assert.deepEqual(sentMessage, {
    destination: "destination",
    options: {
      message: "תרגום לעברית:\nשלום",
      replyTo: 741,
    },
  });
});

test("rejects a forwarded response without a usable destination message id", () => {
  assert.throws(() => getForwardedMessageId([]), /מזהה/);
  assert.throws(() => getForwardedMessageId([{ id: 0 }]), /מזהה/);
});

test("reports a translation failure for every destination still waiting", async () => {
  const item = { messageId: 7, text: "مرحبا" };
  const result = await deliverToDestinations({
    client: fakeClient(),
    item,
    source: "source",
    destinations,
    buildSupplement: async () => {
      throw new Error("LibreTranslate לא החזיר טקסט בעברית");
    },
    saveProgress() {},
  });
  assert.equal(result.complete, false);
  assert.deepEqual(result.errors.map((error) => error.destination), ["First", "Second"]);
  // The original was forwarded; only the translation reply is still missing.
  assert.equal(item.deliveries["username:first"].forwardedMessageId, 100);
});

function heldState() {
  const item = {
    id: "1:7",
    source: "ASIS",
    text: "مرحبا",
    date: 1_700_000_000,
    hebrewSupplementText: "old",
    deliveries: {
      "username:first": { forwardedMessageId: 100, sentChunks: 1, done: true },
      "username:second": { forwardedMessageId: 101, sentChunks: 1 },
    },
  };
  holdPendingItem(item, [{ destination: "Second", message: "FLOOD_WAIT" }], 42);
  return { pendingItems: [item, { id: "1:8", text: "" }], seenIds: [], failedItems: [] };
}

const transliterate = (text) => (text ? "מַרְחַבָּא" : "");

test("lists held messages with their error and delivery progress", () => {
  const state = heldState();
  assert.deepEqual(listHeldItems(state.pendingItems, destinations, transliterate), [{
    id: "1:7",
    source: "ASIS",
    sourceUrl: "",
    text: "مرحبا",
    date: 1_700_000_000_000,
    problem: { at: 42, errors: [{ destination: "Second", message: "FLOOD_WAIT" }] },
    transliteration: "מַרְחַבָּא",
    deliveredTo: ["First"],
    waitingFor: ["Second"],
  }]);
});

test("a manual translation releases the message and resends only the reply", () => {
  const state = heldState();
  const message = resolveHeldItem(
    state,
    { id: "1:7", action: "translation", translation: "  שלום  " },
    transliterate
  );
  const item = state.pendingItems[0];
  assert.match(message, /בשליחה הבאה/);
  assert.equal(item.held, undefined);
  assert.equal(item.problem, undefined);
  assert.equal(item.hebrewSupplementText, "תעתיק פונטי מקורב לעברית:\nמַרְחַבָּא\n\nתרגום לעברית:\nשלום");
  assert.equal(item.deliveries["username:first"].sentChunks, 1);
  assert.equal(item.deliveries["username:second"].sentChunks, 0);
  assert.throws(
    () => resolveHeldItem(state, { id: "1:7", action: "retry" }, transliterate),
    /כבר אינה ממתינה/
  );
});

test("held messages can be sent without translation, retried, or discarded", () => {
  let state = heldState();
  resolveHeldItem(state, { id: "1:7", action: "no-translation" }, transliterate);
  assert.match(state.pendingItems[0].hebrewSupplementText, /ללא תרגום/);

  state = heldState();
  resolveHeldItem(state, { id: "1:7", action: "retry" }, transliterate);
  assert.equal(state.pendingItems[0].held, undefined);
  assert.equal(state.pendingItems[0].hebrewSupplementText, "old");

  state = heldState();
  resolveHeldItem(state, { id: "1:7", action: "discard" }, transliterate);
  assert.deepEqual(state.pendingItems.map((item) => item.id), ["1:8"]);
  assert.deepEqual(state.seenIds, ["1:7"]);
});

test("rejects an empty or non-Hebrew manual translation and unknown actions", () => {
  const state = heldState();
  for (const translation of ["", "   ", "hello"]) {
    assert.throws(
      () => resolveHeldItem(state, { id: "1:7", action: "translation", translation }, transliterate),
      /תרגום בעברית/
    );
  }
  assert.throws(
    () => resolveHeldItem(state, { id: "1:7", action: "explode" }, transliterate),
    /אינה מוכרת/
  );
  assert.equal(state.pendingItems[0].held, true);
});
