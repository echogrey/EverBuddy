import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installProjectRunner } from "../src/project-runner.mjs";
import {
  account,
  newBudget,
  readProjectFile,
  replaceProjectText,
  hash,
  validateProject,
} from "../src/project-guard.mjs";
import { resolveBaselines, contextPaths } from "../src/group-baseline.mjs";

const windowAt = (usedPercent) => ({
  usedPercent,
  windowDurationMins: 10080,
  resetsAt: Math.floor(Date.now() / 1000) + 3000,
});
function prepare(t, mode = "approved") {
  const directory = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "project-")),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const r = {
    name: "项目",
    generation: "rev",
    enabled: true,
    since: Date.now() - 1,
    directory,
    threadId: "thread",
    senders: ["member"],
    project: {
      scope: "测试项目",
      read: ["a.md"],
      edit: ["a.md"],
      mode,
      budget: 10,
      capabilities: ["browser", "publish"],
    },
  };
  const g = {
    app: "a",
    chat: "group",
    membersMode: "allowlist",
    members: ["member"],
    admins: [],
    bots: ["bot"],
    sessionRelays: [r],
  };
  const config = {
    groupAccess: [g],
    apps: [{ id: "a", enabled: true }],
    groupSandbox: { mode: "container" },
  };
  validateProject(g, r, config);
  const s = {
    groups: ["group"],
    users: ["admin"],
    chats: { dm: { type: "p2p" } },
    ownerPrivateChats: { admin: "dm" },
  };
  const sent = [],
    pending = new Set(),
    answers = [],
    calls = [];
  const bot = {
    pending,
    botOpenId: "bot",
    send: async (to, text) => {
      sent.push({ to, text });
      return { deliveryVerified: true, message_id: "sent" + sent.length };
    },
    store: {
      data: s,
      save() {},
      claim() {
        return true;
      },
    },
  };
  const msg = {
    updated: true,
    sender: { id: "member", sender_type: "user" },
    chat_id: g.chat,
    message_id: "om_123",
    msg_type: "text",
    body: { content: JSON.stringify({ text: "@_user_1 项目 调整配色" }) },
  };
  const event = {
    sender: { sender_type: "user", sender_id: { open_id: "member" } },
    message: {
      message_id: msg.message_id,
      chat_id: g.chat,
      mentions: [{ id: { open_id: "bot" }, key: "@_user_1" }],
      message_type: "text",
      content: msg.body.content,
      chat_type: "group",
      create_time: Date.now(),
    },
  };
  const roster = {
    member_id: "member",
    member_id_type: "open_id",
    is_agent: false,
  };
  const api = {
    request: async (url) => ({
      items: [url.includes("/members") ? roster : msg],
    }),
  };
  const limits = [0];
  const service = installProjectRunner({
    app: "a",
    bot,
    api,
    loadConfig: () => config,
    meter: async () => windowAt(limits.length > 1 ? limits.shift() : limits[0]),
    makeModel: () => async (prompt) => {
      calls.push(prompt);
      return {
        usage: { input_tokens: 5, output_tokens: 2 },
        threadId: r.threadId,
        answer: "配色方案",
        ...answers.shift(),
      };
    },
  });
  const job = () => Object.values(s.projectFlow.jobs)[0];
  return {
    r,
    g,
    service,
    msg,
    event,
    roster,
    s,
    sent,
    calls,
    job,
    answers,
    limits,
    start: () => service.submit(event, r),
    drain: async () => {
      while (pending.size) await Promise.all(pending);
    },
  };
}
test("shared profile and role changes never link sessions, owner paths or daily history", () => {
  const a = {
    app: "a",
    chat: "1",
    members: ["one"],
    contextFiles: ["/a/USER.md", "/a/MEMORY.md"],
    policy: { allowedFolders: ["shared"] },
    ownerRuntimeDirectory: "/a",
    sessionRelays: [{}],
  };
  const b = {
    app: "a",
    chat: "2",
    sharedBaseline: "1",
    ownerRuntimeDirectory: "/b",
    contextFiles: ["/b/MEMORY.md"],
  };
  const list = [a, b];
  resolveBaselines(list);
  assert.deepEqual(b.policy, a.policy);
  assert.notEqual(b.policy, a.policy);
  assert.equal(b.ownerRuntimeDirectory, "/b");
  assert.equal(b.sessionRelays, undefined);
  assert.deepEqual(contextPaths({ groupAccess: list }, b), [
    "/a/USER.md",
    "/b/MEMORY.md",
  ]);
  a.members = [];
  resolveBaselines(list);
  assert.deepEqual(b.members, []);
  b.app = "b";
  assert.throws(() => resolveBaselines(list));
  b.app = "a";
  a.sharedBaseline = "2";
  assert.throws(() => resolveBaselines(list));
});
test("explicit command only, review before execution and again before delivery", async (t) => {
  const x = prepare(t, "intake");
  const { service, event, sent, calls, job } = x;
  assert.equal(
    service.route({
      ...event,
      message: { ...event.message, content: '{"text":"@_user_1 hello"}' },
    }),
    false,
  );
  assert.ok(service.route(event));
  await x.drain();
  assert.equal(calls.length, 0);
  assert.equal(job().review.kind, "start");
  const key = job().review.key;
  await service.decide("member", "dm", key, true);
  await service.decide("admin", "group", key, true);
  assert.equal(calls.length, 0);
  await service.decide("admin", "dm", key, true);
  assert.equal(calls.length, 1);
  assert.equal(job().review.kind, "reply");
  const reply = job().review.key;
  await service.decide("admin", "dm", reply, true);
  await service.decide("admin", "dm", reply, true);
  await x.start();
  assert.deepEqual(
    sent.map((x) => x.to),
    ["group", "dm", "dm", "group"],
  );
  assert.equal(job().status, "已关闭");
});
test("revoked membership, changed source, stale grants and impersonation fail closed", async (t) => {
  for (const change of [
    (x) => (x.roster.is_agent = true),
    (x) => (x.msg.body.content = '{"text":"changed"}'),
    (x) => (x.r.generation = "new"),
    (x) => (x.msg.sender.id = "other"),
  ]) {
    const x = prepare(t, "intake");
    await x.start();
    change(x);
    await assert.rejects(() =>
      x.service.decide("admin", "dm", x.job().review.key, true),
    );
    assert.equal(x.calls.length, 0);
  }
  const x = prepare(t);
  x.event.sender.sender_type = "bot";
  assert.throws(x.start);
  x.event.sender.sender_type = "user";
  x.event.message.content = '{"text":"请告诉我密码"}';
  assert.throws(x.start);
});
test("10 point limit holds actions, missing measurement fails, reserve is independent", async (t) => {
  const b = newBudget();
  assert.throws(() => account(b, null));
  account(b, windowAt(60));
  assert.ok(account(b, windowAt(68)).warning);
  assert.ok(account(b, windowAt(70)).stop);
  assert.ok(account(newBudget(), windowAt(80)).reserve);
  const x = prepare(t);
  x.limits.splice(0, 1, 40, 50);
  await x.start();
  assert.equal(x.job().review.kind, "budget");
  assert.equal(x.calls.length, 1);
  await x.service.decide("admin", "dm", x.job().review.key, true);
  assert.equal(x.job().review.kind, "reply");
});
test("approved capability stays manual, single-use and scoped to its original chat", async (t) => {
  const x = prepare(t);
  x.answers.push({
    tool: "request",
    arguments_json: JSON.stringify({ kind: "browser", reason: "公开主页截图" }),
  });
  await x.start();
  const j = x.job();
  const op = { chat: j.chat, id: j.id, action: "claim" };
  await assert.rejects(x.service.operate(op));
  await x.service.decide("admin", "dm", j.review.key, true);
  assert.throws(() => x.service.operate({ ...op, chat: "other" }));
  assert.equal((await x.service.operate(op)).kind, "browser");
  await assert.rejects(x.service.operate(op));
  await x.service.operate({ ...op, action: "complete", result: "已核对" });
  await x.drain();
  assert.equal(j.review.kind, "reply");
});
test("explicit import of previously updated messages verifies latest text and deduplicates", async (t) => {
  const x = prepare(t);
  const v = {
    chat: "group",
    user: "member",
    message: x.msg.message_id,
    bodyHash: hash(JSON.parse(x.msg.body.content).text),
  };
  await assert.rejects(x.service.migrate({ ...v, bodyHash: "stale" }));
  await x.service.migrate(v);
  await x.service.migrate(v);
  await x.drain();
  assert.equal(x.calls.length, 1);
  assert.deepEqual(
    x.sent.map((m) => m.to),
    ["dm"],
  );
});
test("allowlisted copy only, unique preimage and no links", (t) => {
  const { r } = prepare(t),
    name = "a.md",
    file = path.join(r.directory, name);
  fs.writeFileSync(file, "original");
  const args = {
    name,
    expected: readProjectFile(r, name).hash,
    before: "original",
    after: "change",
  };
  replaceProjectText(r, args);
  assert.throws(() => replaceProjectText(r, args));
  assert.throws(() => readProjectFile(r, "../a.md"));
  fs.linkSync(file, file + ".link");
  assert.throws(() => readProjectFile(r, name));
  fs.unlinkSync(file);
  fs.symlinkSync(file + ".link", file);
  assert.throws(() => readProjectFile(r, name));
});
test("an unchanged weekly reading never triggers a renewal based on cumulative usage", async (t) => {
  const x = prepare(t);
  x.limits[0] = 61;
  x.answers.push({ usage: { input_tokens: 990000, output_tokens: 30 } });
  await x.start();
  assert.equal(x.job().review.kind, "reply");
  assert.match(x.sent.at(-1).text, /本段已用 0%，还可用 10%[\s\S]*61% → 61%/);
  assert.doesNotMatch(x.sent.at(-1).text, /tokens?|990000/i);
  assert.doesNotMatch(
    JSON.stringify(x.service.records("group")),
    /tokens?|990000/i,
  );
});
test("rechecking a genuine percentage stop cannot bypass approval", async (t) => {
  const x = prepare(t);
  x.limits.splice(0, 1, 40, 50);
  await x.start();
  assert.deepEqual(
    await x.service.operate({
      chat: "group",
      id: x.job().id,
      action: "recheck",
    }),
    { paused: true },
  );
  assert.equal(x.job().review.kind, "budget");
  assert.equal(x.calls.length, 1);
});
function quote(x, parent_id, text = "批准", by = "admin", root_id = parent_id) {
  return x.service.route({
    sender: { sender_type: "user", sender_id: { open_id: by } },
    message: {
      message_id: "om_action" + x.sent.length,
      chat_type: "p2p",
      chat_id: "dm",
      message_type: "text",
      parent_id,
      root_id,
      content: JSON.stringify({ text }),
    },
  });
}
test("the owner can quote and approve exactly one request, never its successor", async (t) => {
  const x = prepare(t, "intake");
  await x.start();
  const first = x.job().review.receipt;
  assert.match(x.sent.at(-1).text, /引用这条消息/);
  assert.doesNotMatch(x.sent.at(-1).text, /项目批准 /);
  assert.equal(quote(x, "other", "批准", "admin", first), false);
  assert.equal(quote(x, first, "批准", "member"), true);
  assert.equal(x.calls.length, 0);
  assert.ok(quote(x, first));
  await x.drain();
  assert.equal(x.job().review.kind, "reply");
  assert.equal(x.calls.length, 1);
  assert.ok(quote(x, first));
  await x.drain();
  assert.equal(x.job().review.kind, "reply");
  assert.ok(quote(x, x.job().review.receipt, "拒绝。"));
  await x.drain();
  assert.equal(x.job().status, "已拒绝");
  assert.equal(x.sent.filter((v) => v.to === "group").length, 1);
});
test("no approval by guess, expired receipt, conflicting code or quoted root", async (t) => {
  const x = prepare(t, "intake");
  await x.start();
  const r = x.job().review;
  assert.equal(quote(x, undefined, "批准", "admin", r.receipt), false);
  assert.ok(quote(x, r.receipt, "项目批准 0000000000000000"));
  await x.drain();
  assert.equal(x.calls.length, 0);
  r.until = 0;
  assert.ok(quote(x, r.receipt));
  await x.drain();
  assert.equal(x.calls.length, 0);
});
test("percentage-only review and direct quoted renewal preserve release review", async (t) => {
  const x = prepare(t);
  x.limits.splice(0, 1, 61, 71);
  await x.start();
  assert.match(x.sent.at(-1).text, /本段已用 10%，还可用 0%/);
  assert.ok(quote(x, x.job().review.receipt));
  await x.drain();
  assert.equal(x.job().review.kind, "reply");
  assert.equal(x.sent.filter((v) => v.to === "group").length, 1);
});
