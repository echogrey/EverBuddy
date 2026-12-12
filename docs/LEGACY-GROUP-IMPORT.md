# 旧群身份与策略导入（开发版）

此工具针对使用 `policies/identities.json`、`policies/groups/<群标识>.yaml` 和 `runtimes/` 的旧版群目录。它可预览群绑定、人员身份、触发范围、明确映射的 skills 和可选的群记忆文件。预览和配置只放在本地，包含群与成员身份，不要提交到公开仓库。

开始前须完成可恢复备份，在目标应用配对同一位所有者，配置群成员容器，并确保对应镜像可以运行。先保存本地配置，例如：

```json
{
  "legacyRoot": "/absolute/path/to/legacy-groups",
  "app": "main",
  "groups": ["example-group"],
  "includeMemory": true,
  "bindWorkspace": true,
  "skillMap": {},
  "webSearch": {"example-group": false}
}
```

```sh
node scripts/legacy-group-import.mjs preview /absolute/path/to/import-config.json /absolute/path/to/new-preview.json
```

预览验证所有者、群 ID、成员目录和群策略一致，列出未映射的旧技能；预览不写目标配置。目标已有同群配置时拒绝覆盖。将每个旧技能在 `skillMap` 中明确映射为 EverBuddy 已安装的 skills 名称数组；空数组表示操作者确认没有对应内置技能，**不表示原能力已经迁移**。用户界面、模型能力和工具的语义可能不同，必须先逐项核对，不能因名称相似就认定等价。

本人私聊中使用的群别名可在导入描述中按群显式设置，例如 `"groupAliases": {"example-group": ["读书群", "读书伙伴"]}`。也可在配置中心逐群增删，每行一个并保存；别名只是识别目标，不授予群访问或发送权限。同一应用内别名不能重复，名称有歧义时需使用唯一名称。群名和别名属于本地配置，不要提交包含真实群身份的预览文件。

旧策略如果仅把总结、协作规划和文档问答作为模型中的能力标签，应先对照原实现：总结和规划可由本群上下文与模型承担，确认后可映射到空数组；文档问答可映射到 `feishu-documents`，但仍须逐群设置文档或默认文件夹的读取权限，并验证实际 bot 权限。示例映射为 `{"july.group-summary": [], "july.collaborative-planning": [], "july.group-document-qa": ["feishu-documents"]}`。空数组不是自动等价证明；未开启资源读取时文档工具仍不可用，也不能推断群成员可读其他群的资料。

原服务可能在策略表之外另行赋予某些能力。可用 `extraSkills` 为选定群显式列出需要的 EverBuddy 内置 skill，例如 `{"example":["reminders"]}`；这不是旧技能的自动等价映射，也不会自动开启文件、文档、文件夹或图片资源权限。选定群之外的键、未知 skill 和重复项会被拒绝。若管理员已核实旧群允许成员周期提醒，可额外显式设置 `recurringReminders: {"example":true}`，同时授权 `reminders`；默认关闭。新版本仅允许成员管理自己在原会话/话题创建的提醒，投递前复核群成员和权限，具体行为及实际飞书投递仍需验收。

群日报身份迁移：预览会从该群的旧身份目录带入本人和群成员的已登记名称。旧版机器人消息的发送者可能使用应用 ID；请逐群核实后在预览输入中提供 `dailyBotApps: {"example-group":{"cli_example":"bot-identity-ref"}}`，其中值是旧目录里属于本群的机器人身份引用。该映射只用于本群日报，不授予机器人发言权限。若本群有未映射的已登记机器人，预览会提示且不会开启这份日报身份策略；需补全并重新生成预览，不能当作已完成身份迁移。启用策略后未登记机器人会被忽略；不会用其他群的名称推断身份。正式切换前须用真实历史核对名字与归属。

旧版单次群提醒若只提及请求中明确指定的成员，可逐群传入 `oneTimeReminderMentions: {"example-group":"explicit"}`；默认 `requester` 会提及提出者。指定的对象须是本轮点名或原生 @ 且本群识别的真人；投递时再次核验授权和成员。未指定对象时不会强制 @ 提出者。

群提醒列表默认仅显示本人创建的提醒。旧版若允许成员查询整个群的提醒，可显式传入 `reminderVisibility: {"example-group":"group"}`；也可选择 `topic` 仅限当前话题或 `own` 仅本人。可见不代表可取消：成员仍只能取消本人在当前会话和话题创建的提醒；已配对本人可管理当前会话和话题内已标记归属的迁移提醒，群提醒如有记录所有者须一致。导入草案包含旧提醒时，仍需核对其来源、投递状态和群归属。

如管理员已经核对某群的真实飞书权限，可在 `resourceMappings` 中单独指定该群的 `defaultFolder`（启用文件夹内文档读写时必填）和明确需要的 `documentRead`、`folderDocumentRead`、`documentWrite`、`folderDocumentWrite`、`allowCreateDocuments`、`imageGeneration` 布尔值；默认均关闭。可另设 `documentWriteAccess` 为 `owner`（仅本人）、`admin`（本人及管理员）或 `all`（所有获授权成员）；省略时沿用既有行为。该选项仅约束桥接文档写操作，宿主命令不能由事后审核拦截。图片生成可单独开启，无需填写文档文件夹。填写的目录只加入该群自己的文件夹白名单，不启用所有文档访问；读写子文档分别要求对应的文档与文件夹开关。此输入仅生成离线草案，不检查飞书上的实际访问权或链接分享状态；需要另行使用正确 bot 身份实时核验，且不会给其他群授权。

群记忆选项为指定群配置原工作区的 `USER.md` 和 `MEMORY.md` 路径。显式设置 `bindWorkspace: true` 可让本群文件工具和日报继续使用该原工作目录；目录须存在、不能通过软链接引用，且不能与其他群工作目录重叠。同时启用群近期日报上下文读取，延续旧版群记忆行为。此设置不复制目录，也不是独立备份；切换前仍须核对群身份、原数据格式及真实读写权限。若希望迁移到全新安装目录，不要启用绑定，并按后面的复制流程操作。资源权限初始明确关闭（本地文件、文档、文件夹及图片生成），需要依据每群现有授权单独设置。允许的机器人仍需符合全局白名单。公开搜索需逐群设置。历史、提醒、周期任务、其他群文件和完整所有者审核流程不由本工具迁移；如需保留原功能，完成这些部分后再切换。

预览完成并确认映射、权限与备份后，停止目标服务及其他配置写入者：

```sh
node scripts/legacy-group-import.mjs apply /absolute/path/to/new-preview.json
```

工具重新校验来源和目标配置、配对关系及运行锁；未映射技能、已有目标群、源文件变化或未启用成员容器时拒绝导入。运行锁检查不能证明所有其他进程已停止。完成后核对配置，并在隔离环境和真实飞书中验收，不要同时运行两个接收同一应用事件的服务。

未绑定原工作目录的已登记旧群可使用 `scripts/prepare-bound-group.mjs` 生成独立的全文件迁移预览。输入提供旧群目录、旧服务目录、群标识、目标应用、目标安装目录和目标配置；工具核对绑定与目标群，将该群文件逐一映射至对应的隔离工作区。`prepareBoundContext` 可在本地配置草案中将该群的 `USER.md`、`MEMORY.md` 指向复制后的新位置；旧日报等相对路径保留。预览包含本地私人路径、群 ID 和文件信息，不能上传仓库。

预览及复制时会检查旧身份目录中飞书群的 ID 是否重复，工作区路径是否重叠或经链接指向同一位置；发现冲突时拒绝迁移，需先由管理员核对归属，避免把同一份群数据复制给其他群。

从已核验的备份恢复目录执行时，身份文件仍可能记载备份前的绝对路径。在输入中把 `legacyRoot` 设置为恢复后的群工作区根目录，并显式提供 `originalLegacyRoot`（备份前群工作区根目录的绝对路径）。工具只把原根下 `runtimes/` 内的相对路径映射到恢复目录，拒绝越界或目标链接，不读取原位置；生成的配置草案会移除对应旧 `USER.md` / `MEMORY.md` 路径。原根映射需要与备份清单及群身份人工核对；映射本身不证明备份一致或允许启动生产。

此映射同样适用于前面的 `legacy-group-import.mjs` 身份与策略预览：恢复副本中的记忆路径会指向恢复副本，而不会偷偷回到仍运行的旧工作区。复制群文件并生成最终上下文草案后，须再次核对所有记忆路径都指向目标实例。

群目录内若有不应复制的符号链接，先人工核对其用途，再通过 `excludedLinks` 提供相对于该群目录的确切路径数组，例如 `["skills"]`。预览会记录被排除链接的路径与目标摘要，复制前及期间检查链接未变化；任何未列出或已变化的链接都会阻止迁移。排除不是迁移：相关 Skill 或数据依赖须通过目标实例的显式授权重新配置并验收，不能视为已保留功能。

`applyBoundGroup` 仅供停止源服务、目标服务和其他写入者并核对一致性备份后使用：执行前及逐文件重新检查源服务锁、群绑定和文件哈希，拒绝覆盖目标文件；目录清单变化会中止。锁不存在或对应进程已退出并不能证明其他写入者已停止。文件复制不是跨文件原子事务，中途中断时先核对已复制内容，不要盲目重试；配置草案应待文件复制和验证后单独启用。

```sh
node scripts/prepare-bound-group.mjs preview /absolute/private/group-input.json /absolute/private/new-plan.json
node scripts/prepare-bound-group.mjs context /absolute/private/new-plan.json /absolute/private/target-config.json /absolute/private/new-config-draft.json
# 仅在两端和其他写入者均已停止、备份与预览已核对后：
node scripts/prepare-bound-group.mjs apply /absolute/private/new-plan.json /absolute/private/target-config.json
```

`context` 只创建新配置草案，不覆盖正在使用的配置；`apply` 不会启用应用、任务或改写配置。以上文件均可能包含私有群绑定和本机路径，应放在受保护的本地目录。

旧版自动生成的群主动聊天不在普通配置任务中。对于经核验的群，可用 `scripts/prepare-legacy-proactive.mjs <输入描述 JSON> <新草案 JSON>` 生成禁用草案；输入描述含 `sourceConfigPath`、`sourceStatePaths`、`sourceAuthorizedGroups`、`sourceSchedulerPath`、`sourceProactivePath`、`targetConfigPath`、`targetStatePaths`，文件路径均为绝对路径，应用状态路径按应用 ID 映射。`sourceAuthorizedGroups` 必须来自已核验的旧群授权。草案包含群标识、旧冷却与历史追问内容，应保存在私有目录，不提交公开仓库。草案不启动任务；切换前须停写后重新读取旧状态，核对冷却和新版主动相处的联系记录，防止重复发送。群未配置天气时仍可按空闲时长判断。

复核后可在输入描述中增加 `stagePath`、`targetSchedulerPath` 和 `targetProactivePath`，执行 `node scripts/prepare-legacy-proactive.mjs bundle <输入描述 JSON> <新目录>` 生成禁用状态的合并包，再用 `node scripts/prepare-legacy-proactive.mjs verify <目录>` 检查内容。来源、草案或目标状态变化时重新预览；这仍不替代生产停写、真实授权核验或切换。

包内 `config.json` 是候选配置，`scheduler.json` 是候选调度状态，`proactive.json` 对应目标实例的 `.private/proactive-chat.json`，`items.json` 与 `manifest.json` 供复核。三者须作为同一停写窗口中的一致性整体检查；不要直接覆盖正在运行实例的文件。检查完成后再按原任务状态逐项启用，旧版停用的任务继续停用。

本人在群内明确要求新建文档时，可先生成私聊审核；确认后仅在本群当前默认文件夹创建文档，先记录返回的文档 ID，再核验链接分享关闭及所属文件夹；可在同一审核稿确认正文，核验后再追加并回读。状态未知或正文追加失败时保留文档 ID，不自动重建或重写。此能力需本人本机模式及 `documentWrite`、`folderDocumentWrite`、`allowCreateDocuments` 授权，仍须按实际飞书权限验收。
