const assert = require("node:assert/strict");
const test = require("node:test");
const {
  deliverToDestinations,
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

  assert.deepEqual(result, { complete: true, invalidMessageError: null });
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
  const errors = [];
  const first = await deliverToDestinations({
    client: fakeClient({ failReplyTo: new Set(["second"]) }),
    item,
    source: "source",
    destinations,
    buildSupplement: async () => "תרגום",
    saveProgress() {},
    logger: { error: (message) => errors.push(message) },
  });
  assert.equal(first.complete, false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Second/);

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
