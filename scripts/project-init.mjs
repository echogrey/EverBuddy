// Local installation only. Provisioning creates a new session without reading group history.
import { loadConfig, root } from "../src/config.mjs";
import { createGroupContainer } from "../src/group-container.mjs";
import { hash, ensure, readWeek } from "../src/project-guard.mjs";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
const [app, chat, directory, scope] = process.argv.slice(2);
const config = loadConfig(),
  sandbox = config.groupSandbox;
ensure(
  config.apps.some((a) => a.id === app && a.enabled) &&
    chat?.startsWith("oc_") &&
    scope?.trim().length >= 4 &&
    scope === scope.trim(),
  '用法：project-init.mjs APP CHAT 绝对项目目录 "项目范围"',
);
ensure(
  sandbox?.mode === "container" &&
    fs.realpathSync(directory) === directory &&
    fs.statSync(directory).isDirectory() &&
    directory !== path.parse(directory).root,
);
const session = {
  app,
  chat,
  directory,
  scopeHash: hash(scope),
  volume: crypto.randomBytes(16).toString("hex"),
};
const container = createGroupContainer({
  image: sandbox.image,
  host: sandbox.dockerHost,
  colimaProfile: sandbox.colimaProfile,
  proxyBridge: sandbox.proxyBridge,
});
const dir = path.join(root, ".private", "project-sessions");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
for (let i = 0; i < 2; i++) {
  const w = await readWeek(config);
  ensure(w.usedPercent < 80, "账户保护，暂停创建");
  const r = await container.run({
    projectSession: session,
    model: config.model,
    signal: AbortSignal.timeout(120000),
    prompt:
      '初始化独立项目会话。禁止内置工具，不访问外部资料。只回复结构化结果，answer 为就绪，tool 为空字符串，arguments_json 为 "{}"。',
  });
  ensure(
    !r.tool && r.threadId && (!i || session.threadId === r.threadId),
    "会话复核失败",
  );
  session.threadId = r.threadId;
}
fs.writeFileSync(
  path.join(dir, session.threadId + ".json"),
  JSON.stringify(session),
  { flag: "wx", mode: 0o600 },
);
console.log(JSON.stringify({ threadId: session.threadId, directory, scope }));
