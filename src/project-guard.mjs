import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createAppServerClient } from "./codex-app-discovery.mjs";
import { resolvePrivateCodexPath } from "./personal-runtime.mjs";
import { groupRole } from "./group-access.mjs";

export const hash = (value) =>
  crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function ensure(test, reason = "项目权限无效") {
  if (!test) throw Error(reason);
}
export const capabilities = ["research", "browser", "localSkill", "publish"];
export function allowedPath(name) {
  return (
    typeof name === "string" &&
    name.length <= 180 &&
    /^[\p{L}\p{N}_/-]+\.(md|txt|m?js|html|css|ts|tsx|jsx|json)$/u.test(name) &&
    !name.startsWith("/") &&
    name === path.posix.normalize(name) &&
    !/(^|\/)(node_modules|config|private|logs|AGENTS|CLAUDE|secrets?|credentials?|auth|buddy|package)(\.|\/|$)/i.test(
      name,
    )
  );
}
export function validateProject(g, r, config) {
  const p = r.project;
  if (p === undefined) return;
  ensure(
    p &&
      typeof p === "object" &&
      !Array.isArray(p) &&
      Object.keys(p).every((k) =>
        ["scope", "read", "edit", "capabilities", "budget", "mode"].includes(k),
      ),
  );
  ensure(g.sessionRelays?.length === 1, "隔离项目群只能绑定一个会话");
  ensure(
    !r.enabled || config.groupSandbox?.mode === "container",
    "项目需要容器隔离",
  );
  ensure(
    typeof p.scope === "string" &&
      p.scope.trim().length >= 4 &&
      p.scope.length < 2000,
    "请明确项目范围",
  );
  ensure(["approved", "intake"].includes(p.mode), "请选择预授权项目或逐项审核");
  for (const list of [p.read, p.edit, p.capabilities])
    ensure(
      Array.isArray(list) &&
        list.length <= 150 &&
        new Set(list).size === list.length,
    );
  ensure(
    p.read.every(allowedPath) && p.edit.every((k) => p.read.includes(k)),
    "文件必须在项目清单内",
  );
  ensure(
    p.capabilities.every((x) => capabilities.includes(x)),
    "未知额外能力",
  );
  ensure(
    Number.isInteger(p.budget) && p.budget > 0 && p.budget <= 10,
    "每个预算段限 1% 至 10%",
  );
}
export function authorize(config, state, job) {
  const g = config.groupAccess?.find(
      (g) => g.app === job.app && g.chat === job.chat,
    ),
    r = g?.sessionRelays?.[0];
  ensure(
    g &&
      r?.project &&
      r.enabled &&
      r.generation &&
      r.generation === job.generation &&
      r.threadId === job.threadId,
    "项目已停用或改绑",
  );
  ensure(
    config.apps.some((a) => a.id === job.app && a.enabled) &&
      config.groupSandbox?.mode === "container" &&
      state.groups?.includes(job.chat),
  );
  ensure(
    r.senders.includes(job.user) &&
      !g.bots.includes(job.user) &&
      groupRole(config, {
        appId: job.app,
        chatId: job.chat,
        senderId: job.user,
        senderType: "user",
        owner: state.users?.includes(job.user),
      }),
  );
  ensure(
    state.users?.includes(job.owner) &&
      state.ownerPrivateChats?.[job.owner] === job.privateChat &&
      state.chats?.[job.privateChat]?.type === "p2p",
  );
  ensure(
    fs.realpathSync(r.directory) === r.directory &&
      fs.statSync(r.directory).isDirectory(),
    "目录不可用",
  );
  return r;
}
export async function readWeek(config = {}) {
  const command = resolvePrivateCodexPath(config, {
    bundledPath: path.resolve(
      import.meta.dirname,
      "../node_modules/.bin/codex",
    ),
  });
  const c = createAppServerClient({ command });
  try {
    await c.initialize();
    const value = await c.request("account/rateLimits/read", {});
    const limit = value.rateLimitsByLimitId?.codex ?? value.rateLimits;
    const w = [limit?.primary, limit?.secondary].find(
      (v) => v?.windowDurationMins === 10080,
    );
    ensure(
      w &&
        limit.limitId === "codex" &&
        !limit.spendControlReached &&
        !limit.rateLimitReachedType,
      "周额度不可核实",
    );
    return w;
  } finally {
    c.close();
  }
}
// Account deltas are conservative, including other sessions. Never grant a
// fresh allowance merely because another message or a new window arrived.
export function account(b, w, limit = 10) {
  ensure(
    w?.windowDurationMins === 10080 &&
      Number.isFinite(w.usedPercent) &&
      w.usedPercent >= 0 &&
      w.usedPercent <= 100 &&
      Number.isSafeInteger(w.resetsAt) &&
      w.resetsAt > Date.now() / 1000,
    "周额度不可核实",
  );
  const was = b.last;
  b.start ??= was?.usedPercent ?? w.usedPercent;
  if (was && was.resetsAt !== w.resetsAt) b.crossedWeek = true;
  if (was) {
    if (
      w.resetsAt < was.resetsAt ||
      (w.resetsAt === was.resetsAt && w.usedPercent < was.usedPercent)
    )
      throw Error("周额度读数异常");
    b.spent +=
      w.resetsAt === was.resetsAt
        ? w.usedPercent - was.usedPercent
        : w.usedPercent;
  }
  b.last = { usedPercent: w.usedPercent, resetsAt: w.resetsAt };
  return {
    spent: b.spent,
    warning: b.spent >= limit * 0.8,
    stop: b.spent >= limit || w.usedPercent >= 80,
    reserve: w.usedPercent >= 80,
  };
}
export function newBudget() {
  return { spent: 0 };
}
export function budgetLine(b, limit) {
  if (!b?.last) return "周额度读数暂不可用，执行前将重新核对。";
  const n = (x) => Number(x.toFixed(4));
  const current = b.last.usedPercent;
  const left = n(Math.max(0, Math.min(limit - b.spent, 80 - current)));
  return (
    "本段已用 " +
    n(b.spent) +
    "%，还可用 " +
    left +
    "%（上限 " +
    limit +
    "%）。\n账户周额度已用 " +
    (b.start ?? current) +
    "% → " +
    current +
    "%，剩余 " +
    n(100 - current) +
    "%。" +
    (b.crossedWeek ? "已跨周，按各周分别累计。" : "") +
    "按账户变化估算，含其他会话。"
  );
}

export function readProjectFile(r, name) {
  ensure(allowedPath(name) && r.project.read.includes(name), "文件未授权");
  const file = path.join(r.directory, name);
  ensure(fs.realpathSync(file) === file, "文件不可使用软链接");
  const fd = fs.openSync(
    file,
    fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY | fs.constants.O_NONBLOCK,
  );
  try {
    const stat = fs.fstatSync(fd);
    ensure(
      stat.isFile() && stat.nlink === 1 && stat.size <= 400000,
      "只允许普通单链接文本文件",
    );
    const content = fs.readFileSync(fd, "utf8");
    ensure(
      !content.includes("\0") &&
        !/-----BEGIN .*PRIVATE KEY|(?:password|api[_-]?key|access_token|secret)\s*[:=]\s*["']?[^\s"']{8,}/i.test(
          content,
        ),
      "文件可能含敏感数据",
    );
    return { file, content, mode: stat.mode & 0o777, hash: hash(content) };
  } finally {
    fs.closeSync(fd);
  }
}
// Writes are confined to explicitly registered, existing files in the project copy.
export function replaceProjectText(r, { name, before, after, expected }) {
  ensure(r.project.edit.includes(name), "文件只读");
  const source = readProjectFile(r, name);
  ensure(
    typeof before === "string" &&
      before.length &&
      typeof after === "string" &&
      after.length < 24000 &&
      !after.includes("\0") &&
      source.hash === expected &&
      source.content.split(before).length === 2,
    "文件已变化或匹配不唯一",
  );
  const next = source.content.replace(before, () => after);
  ensure(Buffer.byteLength(next) <= 400000);
  const temp = source.file + "." + crypto.randomUUID() + ".tmp";
  fs.writeFileSync(temp, next, { flag: "wx", mode: source.mode });
  try {
    ensure(readProjectFile(r, name).hash === expected);
    fs.renameSync(temp, source.file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return { name, before: expected, after: hash(next) };
}
