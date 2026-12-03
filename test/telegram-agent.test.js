const assert = require("node:assert/strict");
const test = require("node:test");
const {
  getForwardedMessageId,
  sendSupplementReply,
} = require("../telegram-agent");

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
