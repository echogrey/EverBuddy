# 旧群身份与策略导入（开发版）

此工具针对使用 `policies/identities.json`、`policies/groups/<群标识>.yaml` 和 `runtimes/` 的旧版群目录。它可预览群绑定、人员身份、触发范围、明确映射的 skills 和可选的群记忆文件。预览和配置只放在本地，包含群与成员身份，不要提交到公开仓库。

开始前须完成可恢复备份，在目标应用配对同一位所有者，配置群成员容器，并确保对应镜像可以运行。先保存本地配置，例如：

```json
{
  "legacyRoot": "/absolute/path/to/legacy-groups",
  "app": "main",
  "groups": ["example-group"],
  "includeMemory": true,
  "skillMap": {},
  "webSearch": {"example-group": false}
}
```

```sh
node scripts/legacy-group-import.mjs preview /absolute/path/to/import-config.json /absolute/path/to/new-preview.json
```

预览验证所有者、群 ID、成员目录和群策略一致，列出未映射的旧技能；预览不写目标配置。目标已有同群配置时拒绝覆盖。将每个旧技能在 `skillMap` 中明确映射为 EverBuddy 已安装的 skills 名称数组；空数组表示操作者确认没有对应内置技能，**不表示原能力已经迁移**。用户界面、模型能力和工具的语义可能不同，必须先逐项核对，不能因名称相似就认定等价。

群记忆选项只为指定群配置原工作区的 `MEMORY.md` 路径，文件仍保留在原目录，运行时读取；这不是数据复制或独立备份。资源权限初始明确关闭（本地文件、文档、文件夹及图片生成），需要依据每群现有授权单独设置。允许的机器人仍需符合全局白名单。公开搜索需逐群设置。历史、提醒、周期任务、其他群文件和完整所有者审核流程不由本工具迁移；如需保留原功能，完成这些部分后再切换。

预览完成并确认映射、权限与备份后，停止目标服务及其他配置写入者：

```sh
node scripts/legacy-group-import.mjs apply /absolute/path/to/new-preview.json
```

工具重新校验来源和目标配置、配对关系及运行锁；未映射技能、已有目标群、源文件变化或未启用成员容器时拒绝导入。运行锁检查不能证明所有其他进程已停止。完成后核对配置，并在隔离环境和真实飞书中验收，不要同时运行两个接收同一应用事件的服务。
