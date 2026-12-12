# Agent July 应用身份迁移草案

`scripts/prepare-july-app.mjs` 可将旧版同 ID 应用转换成新配置中的**禁用**应用，不读取或复制密钥，不连接飞书，也不启动服务。草案只覆盖指定目标应用条目，其余目标配置保留。目标条目必须已存在且禁用；尚不支持的凭证来源会拒绝自动转换。

如已核对机器人互聊的白名单、轮次、冷却及回复前判断开关，可在输入 JSON 中显式指定 `"importBotPolicy": true`，将旧全局互聊策略复制到禁用草案并记录来源摘要；缺省时保留目标原策略。该开关会覆盖目标草案的全局互聊策略，多个应用共用时应先核对影响；不能把禁用草案当作已经启用或验收。

输入是受保护的本地 JSON，包含 `sourceConfigPath`、`targetConfigPath`（绝对路径）、`appId`；若旧应用使用系统安全存储，还需提供本机明确核验的 `keychainMapping`，含 `expectedSourceDigest`、`service`、`account`。摘要可通过模块 `inspectJulyApp(sourceConfig, appId)` 对旧应用只读计算。草案仍包含应用标识和本机来源配置，必须保存在私有位置，不提交公开仓库。工具不会迁移安全存储条目，也不会确认新机器有权限读取它。

```sh
node scripts/prepare-july-app.mjs /absolute/private/input.json /absolute/private/new-app-stage.json
```

使用一致性备份作为来源，核对应用、目标配置、当前授权、目标机器人身份和源/目标摘要；备份、恢复及真实连接验收完成前不要启用。此文件是待审草案，不覆盖安装、不自动迁移群策略或计划任务。

## 伙伴人设与偏好草案

旧安装的伙伴名字、人格文本与模型偏好需要单独盘点；应用身份草案不会自动迁移它们。`scripts/prepare-persona-migration.mjs` 只把明确选中的配置项写入独立私有审核文件，不修改目标、不连接飞书、不启用应用，也不选取应用凭证字段。允许选择 `name`、`model`、`reasoningEffort`、`historyLimit`、`inheritGlobalPersona`、`memory.enabled`、`persona.personality`、`persona.habits`、`persona.tone` 和 `persona.groupRules`；字段以逗号分隔，不选的内容不会进入草案。群规则和部分人格内容可能进入已授权群的上下文；旧文本也可能含私人信息或凭证，应先逐项审查。该草案不迁移长期记忆数据库、群授权、技能或定时任务。

先以停写后的备份作为旧配置，并对目标配置执行预览：

```sh
node scripts/prepare-persona-migration.mjs inspect /absolute/private/source.json /absolute/private/target.json name,persona.tone
```

输出仅有字段名及源、目标摘要，不包含人格正文。若决定生成草案，使用预览返回的两项摘要，并指定一个不存在的私有文件：

```sh
node scripts/prepare-persona-migration.mjs stage /absolute/private/source.json /absolute/private/target.json name,persona.tone SOURCE_DIGEST TARGET_DIGEST /absolute/private/persona-review.json
```

生成时重新读取后若发现源选中字段或目标配置与预览不符，工具会拒绝生成；草案按 0600 创建且不覆盖已有文件。检查草案内容和适用范围后，可在停止状态的源和目标上生成独立新配置：

```sh
node scripts/prepare-persona-migration.mjs build /absolute/private/source.json /absolute/private/target.json /absolute/private/persona-review.json /absolute/private/new-config.json
```

这一步重新核对源、目标及草案，拒绝任何变化，仅合并选定字段，输出的完整配置按 0600 创建，不覆盖或安装到目标。它保留目标原有应用与权限配置，因此文件仍可能包含敏感信息，启用前须检查应用、群授权及定时任务。两次读取之间及读取之后仍可能发生变化，摘要不能代替停写或证明其他目录处于一致性备份状态。
