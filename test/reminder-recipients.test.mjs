import test from "node:test";
import assert from "node:assert/strict";
import { reminderAction } from "../src/reminders.mjs";

function fixture(originalText) {
  const self = "ou_sender",
    friend = "ou_friend";
  const c = {
    groupAccess: [
      { app: "app", chat: "chat", oneTimeReminderMentionPolicy: "explicit" },
    ],
    schedules: [],
  };
  const targets = [
    { id: self, type: "user", name: "Alice" },
    { id: friend, type: "user", name: "小林" },
    { id: "ou_other", type: "user", name: "小叶" },
    { id: "ou_bot", type: "bot", name: "助手" },
  ];
  const context = {
    senderId: self,
    senderType: "user",
    sourceId: "event",
    scope: { type: "group", app: "app", chat: "chat" },
    originalText,
  };
  function add(mentions, at = "2026-01-05T19:00:00+08:00") {
    return reminderAction({
      context,
      targets,
      action: "create",
      args: { text: "收衣服", run_at: at, mentions },
      now: new Date("2026-01-05T10:00:00+08:00"),
      load: () => c,
      save() {},
    });
  }
  return { self, friend, add, c, targets };
}
test("self and a named group member, followed by a check addressed to just that member", () => {
  const { self, friend, add, c } = fixture(
    "晚上7点和9点，提醒我和小林两个人收衣服。晚上11点、12点提醒小林检查我收衣服没有。",
  );
  for (const hour of [19, 21, 23, 24]) {
    const at =
      hour === 24
        ? "2026-01-06T00:00:00+08:00"
        : "2026-01-05T" + hour + ":00:00+08:00";
    const ids = hour < 23 ? [self, friend] : [friend];
    assert.deepEqual(add(ids, at).mentions, ids);
    assert.ok(add(ids, at).existing);
  }
  assert.equal(c.schedules.length, 4);
});
test("a reference to the sender in the content does not authorize a mention", () => {
  for (const text of [
    "提醒小林检查我收衣服没有",
    "帮我提醒小林回家",
    "不要提醒我，提醒小林",
    "提醒我的同事小林",
    "提醒我们组的小林",
  ]) {
    const { self, add } = fixture(text);
    assert.throws(() => add([self]), /本轮明确/);
  }
});
test("only an authenticated group human can be the first-person recipient", () => {
  const { self, friend, add, targets } = fixture("提醒我和小林去吃饭");
  assert.throws(() => add([self, "ou_other"]), /本轮明确/);
  assert.throws(() => add([self, "ou_bot"]), /本轮明确/);
  targets.shift();
  assert.throws(() => add([self, friend]), /本轮明确/);
});
test("recipient order and self-only reminders work without adding an implicit mention", () => {
  for (const text of [
    "提醒小林和我收衣服",
    "分别提醒我和小林收衣服",
    "请提醒我收衣服",
  ]) {
    const { self, add } = fixture(text);
    assert.deepEqual(add([self]).mentions, [self]);
    assert.deepEqual(add([]).mentions, []);
  }
});
