import path from "node:path";

// One explicit source in the same installation and app. Never inherit a
// session, an owner path, a queue, workspace history or a host tool grant.
const fields = [
  "membersMode",
  "members",
  "admins",
  "bots",
  "mentionTargets",
  "dailySenderPolicy",
  "skills",
  "policy",
  "defaultFolder",
  "documentWriteAccess",
  "webSearchEnabled",
  "memberRecurringReminders",
  "oneTimeReminderMentionPolicy",
  "reminderVisibility",
  "botReplyEnabled",
  "ownerWorkspaceAccess",
  "ownerRuntimeEnabled",
];
export function resolveBaselines(groups) {
  for (const g of groups) {
    if (g?.sharedBaseline === undefined) continue;
    const source = groups.find(
      (x) => x?.app === g.app && x?.chat === g.sharedBaseline,
    );
    if (
      !source ||
      !g.sharedBaseline ||
      source.sharedBaseline !== undefined ||
      source === g
    )
      throw Error("共享配置须来自同应用的独立群，不能循环或多级引用");
    for (const k of fields) {
      if (source[k] === undefined) delete g[k];
      else g[k] = structuredClone(source[k]);
    }
  }
}
// Resolve dynamically so unlinking a pair immediately removes access to
// the source profile. Neither arbitrary attachments nor MEMORY.md cross over.
export function contextPaths(config, g) {
  const own = g?.contextFiles || [];
  if (!g?.sharedBaseline) return [...own];
  const source = config.groupAccess.find(
    (x) => x.app === g.app && x.chat === g.sharedBaseline,
  );
  if (!source || source.sharedBaseline !== undefined)
    throw Error("共享配置来源已失效");
  const profile = (p) => path.basename(p) === "USER.md";
  return [
    ...(source.contextFiles || []).filter(profile),
    ...own.filter((p) => !profile(p)),
  ];
}
