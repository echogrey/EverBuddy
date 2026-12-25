import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createAgent } from "../src/agent.mjs";

test("restricted SDK keeps dotted directories inside the filesystem permission table", async (t) => {
  const config = JSON.parse(
    fs.readFileSync(new URL("../config/buddy.example.json", import.meta.url)),
  );
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "restricted.v2-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let sdk;
  const agent = createAgent("test", "fake", {
    loadSettings: () => config,
    syncAuth: () => {},
    makeCodex: (opts) => {
      sdk = opts;
      return {
        startThread() {
          return {
            runStreamed: async () => ({
              events: [
                {
                  type: "item.completed",
                  item: { type: "agent_message", text: "ok" },
                },
                { type: "turn.completed" },
              ],
            }),
          };
        },
      };
    },
  });
  await agent.run("设置晚上10点的提醒", {
    chatType: "group",
    chatId: "test-dot-path",
    sender: { type: "user", id: "member" },
  });
  assert.equal(sdk.config.default_permissions, "buddy");
  assert.equal(sdk.config.permissions.buddy.network.enabled, false);
  assert.equal(sdk.config.features.shell_tool, false);
  assert.equal(
    sdk.config.permissions.buddy.filesystem,
    undefined,
    "An SDK object is flattened into multiple dotted CLI fields",
  );
  const [table] = sdk.configOverrides;
  assert.match(table, /^permissions\.buddy\.filesystem=\{/);
  assert.match(table, /":minimal"="read"/);
  assert.ok(table.includes(".private/sessions/"));
  const result = spawnSync(
    sdk.codexPathOverride,
    [
      "-c",
      'default_permissions="buddy"',
      "-c",
      "permissions.buddy.network.enabled=false",
      "-c",
      table,
      "features",
      "list",
    ],
    {
      env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
});
