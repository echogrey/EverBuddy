# Agent July 会话与记忆迁移（开发版）

`migrate-july-state.mjs` 针对与本项目数据库表结构相同的 Agent July 安装，将单个应用的会话状态和本地记忆数据库复制到全新隔离目录。它检查 SQLite 完整性、表结构与应用范围，保留历史、记忆和已处理消息记录；旧 Codex 线程不复用，运行中任务标记为中断并要求先核查已有交付。旧版尚未完成的混合选择/输入卡片会保留其原有选择回调行为。

先完成完整备份、停止源服务并排空其他写入者。工具会检查源服务锁和文件读取期间的变化，但不能证明所有外部写入者已停止，也不能证明两个文件取自同一时间；应使用经过验证的一致性备份作为来源。不要从运行中的实例取样后把结果当作生产回退点。

```sh
node scripts/migrate-july-state.mjs /absolute/path/to/stopped-source /absolute/path/to/new-staging main
node scripts/migrate-july-state.mjs verify /absolute/path/to/new-staging
```

目标必须不存在且独立于来源。结果只包含迁移后的本地状态、记忆数据库和核验清单，不会覆盖或更改源文件，也不会启动服务。校验用于检查迁移后的内容和数据库完整性；一旦服务启动并正常写入，哈希变化是预期行为。检查清单和恢复结果，确认所属应用、群、私聊及未完成任务后，再与实例配置、凭证和其余备份一起安排恢复。文件包含私人数据，不应提交或上传公开仓库。

旧状态若没有新版的本人私聊绑定，迁移会在同一应用的私聊记录中查找经过身份标记的本人消息；只有恰好一个候选时才恢复绑定，供群请求送本人私聊审核。没有候选或存在多个候选时不猜测，本人需从正确私聊发消息重新建立绑定。清单只记录恢复及歧义数量，不包含聊天正文；现有绑定若与私聊类型不一致则拒绝迁移。

此工具不迁移群策略和工作区、配置、飞书远端资源、定时任务及图片等附件。迁移时所有旧飞书额度队列的待执行项转为待核对，运行中项转为 interrupted；旧 Codex 桌面队列的待执行或运行中项转为待核对，即使队列版本号相同也不会自动重放。任何可能产生副作用或交付状态不明的任务均需人工核查。Codex 桌面恢复需本人在私聊明确发起；已有定时任务的迁移、去重及唯一消费者检查必须单独完成。实际切换前还需要群权限、附件、真实飞书交互和完整回滚演练。

如果记忆数据库旁存在 SQLite WAL 或回滚日志，迁移会拒绝复制主数据库，以免漏掉尚未写回的事务或复制未恢复的数据库。应先停止所有写入者，并使用 SQLite 自身的一致性备份或正常检查点生成独立完整数据库；不要删除日志来绕过检查。单项检查和源文件哈希无法证明其他目录也已同时静止。

旧群消息审核记录可从一致性备份额外保存到仅供人工核对的独立归档：

切换消息缓冲目前是开发中的独立组件 `src/cutover-buffer.mjs`，尚未接入旧服务或新版事件接收，也没有自动重放功能。它可在接收门关闭时把收到的消息持久记录到仅本人可读目录，对重复消息按应用和消息 ID 去重；记录损坏或同 ID 内容冲突会报错。切换期间卡片点击只返回稍后重试提示，不会假装执行。组件可观察已提供的旧服务内存队列，但观察为空并不能证明其他写入者已停止，也不能证明两个服务断开之间的飞书事件已完整捕获。消息处理、持久去重、断线空档对账和实际回退均须完成后才可用于切换。

`src/cutover-reconcile.mjs` 是只读对账组件：按显式授权的应用、会话和最多 24 小时范围，分页比较可读取的飞书消息与旧新版已认领记录及切换缓冲；结果只含消息标识和状态，不含正文，也不会自动重发。接口失败、分页不完整、跨会话返回或授权变化均停止。认领不代表执行或送达，未认领不代表遗漏；飞书已删除消息、卡片点击和无法读取的事件仍需另查。该组件尚未接入完整切换流程。

旧服务适配控制器 `src/legacy-cutover-controller.mjs` 目前只在隔离副本中接线测试：开始时持久保存切换标记、停止调度和重试入口，阻断消息并提示卡片重试；已接收工作仍可完成，状态快照用于观察已知队列。重启时必须在连接前恢复标记并跳过任务启动；存在缓冲消息或任务未排空时不能直接取消。它尚未安装到旧生产服务，也未完成缓冲消息安全交付、新服务启动和断线窗口对账，不得单独用于生产切换。

`src/cutover-handoff.mjs` 是尚未接入生产的交接记录组件：对显式选择的缓冲消息，调用接收入口前先持久记录尝试；调用异常或进程中断后保持待核查，拒绝自动重试。调用返回仅表示入口被调用，不代表消息被接受、任务完成或飞书送达。组件要求调用方核验授权和单消费者状态，但它本身无法证明旧服务已经退出、无法封闭断线空档，也不能自动消除认领与入队之间的崩溃风险；使用前还需完整接线、故障恢复和真实切换回退验证。

该组件另提供新版接收门：以交接模式启动或重启时默认关门，收到的新消息写入同一缓冲，卡片点击提示稍后重试；逐会话按消息时间交接，顺序无法确定或出现更早的新消息时停止核查，存在未尝试或状态不明的消息时不能开门。它还没有连接新版 WebSocket、配置入口或真实旧服务，也不负责处理飞书断线期间未收到的事件；其调用方仍必须实际核验唯一消费者、授权和对账结果。

`scripts/prepare-legacy-cutover.mjs` 可为对应的旧程序生成独立的适配草案，不改写旧程序、不停止服务。先用 `node scripts/prepare-legacy-cutover.mjs inspect <旧程序绝对路径>` 获取入口文件和整个源码树的哈希；将完整输出作为 `expected`，与旧程序绝对路径 `sourceRoot` 一起写入私有 JSON 文件，再运行 `node scripts/prepare-legacy-cutover.mjs prepare <JSON 路径> <不存在的独立草案目录>`。生成后用 `node scripts/prepare-legacy-cutover.mjs verify <草案目录>` 检查草案文件和当前旧程序源码树是否仍与检查时一致。草案含原始和修改后的源码，应放在不上传的私有目录；如旧入口结构不匹配、文件发生变化或校验失败，须重新检查，不能强行安装。此工具只准备草案，不能代替生产部署、完整切换或回退验证。

```sh
node scripts/archive-legacy-reviews.mjs /absolute/private/backup/.private/group-reviews.json /absolute/private/new-review-archive.json
node scripts/archive-legacy-reviews.mjs verify /absolute/private/new-review-archive.json
```

归档以可逆编码完整保留旧记录原始字节和来源摘要（并非加密），可在创建后或稍后校验，但不会导入新审核队列、批准或发送任何内容。旧记录可能包含私人正文、身份、图片路径、提醒及操作状态；应保存在受保护的本地目录，不提交仓库。审核记录中引用的图片和其他外部文件并不包含在此归档内，须另行备份并核对。逐项核对旧群、私聊、原消息和飞书侧交付状态，尤其 `preparing`、`sending`、`uncertain` 不能直接重发；未完成的审核需要在核实后重新发起。工具使用独占创建，不覆盖目标；若中断产生不完整文件，不得当成有效归档。实时读取运行中的来源只能用于盘点，不能代替停写后的多目录一致性备份。

附件可单独暂存和校验：

```sh
node scripts/migrate-july-artifacts.mjs migrate /absolute/path/to/stopped-source /absolute/path/to/new-artifact-stage
node scripts/migrate-july-artifacts.mjs verify /absolute/path/to/new-artifact-stage
```

工具保留 `artifacts/` 下文件的相对路径、逐文件 SHA-256 和大小，拒绝软链接、硬链接、特殊文件、超过 64 MiB 的单文件及正在运行的源服务；目标必须是独立新目录，失败后的不完整目录不能用于恢复。它不跟随链接，也不自动合并到运行中的安装。源数据、状态数据库和附件需来自同一经过核验的一致性备份；服务锁和逐文件核验不能证明其他写入者已停止或多个来源处于同一时刻。暂存数据含私密附件，不要提交或公开。

新版本收到的附件按应用和会话分别存储。旧版只按会话存储的附件不会自动共享给多个应用；管理员可用已核验的目标应用状态为每个旧会话指定唯一归属，再生成独立暂存：

```json
{"source":"/absolute/private/artifact-stage","targetConfigPath":"/absolute/private/config.json","targetStatePaths":{"main":"/absolute/private/main-state.json"},"mappings":[{"app":"main","chat":"已核验的会话 ID"}]}
```

```sh
node scripts/prepare-incoming-artifacts.mjs prepare /absolute/private/mapping.json /absolute/private/new-incoming-stage
node scripts/prepare-incoming-artifacts.mjs verify /absolute/private/new-incoming-stage
```

目标应用和会话必须存在于已迁移的状态中；同一旧目录不能映射到多个目标。未指定归属的附件保留在原附件暂存中，并在结果里统计，不能直接视为已迁移。生成文件不覆盖或启用现网，安装前需核对归属并与一致性备份及其余迁移内容一同验收。

迁移前可只读统计旧恢复队列的状态数量，不显示任务内容或身份，也不会启动或重新安排任务：

```bash
node scripts/inspect-legacy-recovery.mjs /absolute/path/to/backup/.private/main/state.json
```

运行中实例的统计仅是瞬时快照，不是一致性备份。`needs_review`、`interrupted` 等任务必须核查已有结果；盘点工具不提供自动续跑。

新的飞书额度队列每 30 分钟检查，最多五小时或十次；仅额度失败且未观察到工具操作的请求自动重试，并在执行前重查原会话权限。`/stop` 和 `/new` 取消当前会话等待中的任务。隔离成员执行若回报额度错误，因无法证明工具状态，保守转人工核查。系统重启期间执行的任务不重放；旧版未标记队列项也先隔离，不会因为升级而自动执行。运行时发通知仍受原会话授权约束，真实飞书端到端验证尚待完成。

本人私聊可查询恢复队列、检查待核对项，并明确请求继续额度中断的 Codex 桌面或本人飞书任务。桌面恢复会重新读取最后一轮和原权限，仅支持能够验证为原 full-access / never 的会话；定时触发、权限不明、可能已执行操作或状态不明时转为核查。恢复使用已配置的本地 Codex CLI，未配置则从 PATH 解析 codex；不兼容的版本或状态库会拒绝恢复。扫描、登记或执行一轮不代表原任务目标已完成；实际本机 CLI、飞书交互与生产切换仍须端到端验收。

## 旧群图片回执草案

如旧安装保存了群图片发送接口回执，可先在完成停写和独立恢复验证的备份上，准备受保护的本地 JSON，字段为 `receiptsPath`、`targetStatePath`（均为绝对路径）、`app` 和明确选定的 `groups`（仅已迁移群 ID）：

```sh
node scripts/legacy-image-receipts.mjs preview /absolute/private/input.json /absolute/private/image-receipts-stage.json
node scripts/legacy-image-receipts.mjs merge /absolute/private/image-receipts-stage.json /absolute/private/input.json /absolute/private/new-state.json
```

两步均只生成新文件，不修改来源、不覆盖目标、不启动任务或发送消息；来源和目标变化会要求重新预览。只为选定的群生成记录，其他群内容不会进入草案。每条保留原请求消息 ID、接口回执消息 ID 和最多 240 字请求摘要；完整旧回执仍应作为私有备份保存。接口回执只能说明旧系统记录过发送，默认记为 `not_checked` 和待核查，不能认定实际送达或图片内容一致；应由本人逐项检查飞书原消息。任何结果不明的记录都不得重发。已导入的回执不会再次导入；若目标群记录超过容量，需先单独归档核对，不会自动丢弃。确认完整状态、隐私权限、单消费者和回退方案后，才由操作者在服务停止时使用独立草案。运行中的来源只适合只读盘点，不能当成一致性备份。
