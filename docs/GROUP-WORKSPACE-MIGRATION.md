# 旧共享工作区迁移（开发版）

旧版共享 `workspace/` 可能包含不同群或本人的材料。迁移工具不会推断文件归属：只有在本机归属配置中明确列出的普通文件，才会复制到指定应用和群的独立工作区。没有分配的文件仍留在原位置，不会复制给任何群。若同一文件确实需要多个群使用，须逐项明确指定；请先确认分享权限。

先在本机配置中心登记目标应用和群的访问规则，再将归属配置保存到受保护的本地 JSON 文件，例如：

```json
{
  "source": "/absolute/path/to/old/workspace",
  "assignments": [
    {"source": "notes/example.md", "app": "main", "chat": "configured-group-id", "target": "notes/example.md"}
  ]
}
```

`target` 可省略，默认使用原相对路径。真实群 ID 和文件名只保存在本机配置，不应提交到 Git。生成预览时服务可继续运行：

```sh
node scripts/group-workspace-migration.mjs preview /absolute/path/to/assignments.json /absolute/path/to/new-preview.json
```

预览会列出所选文件、目标群、大小、SHA-256 和未分配的文件，**不复制内容，也不创建群目录**。检查归属、目标、文件和未分配清单；仅为示例而填的群 ID 不应照搬。

完成完整备份并停止 EverBuddy 服务、排空其他写入后，执行已检查的预览：

```sh
node scripts/group-workspace-migration.mjs apply /absolute/path/to/new-preview.json
```

执行会重新检查当前群配置、服务运行锁、源文件哈希及目标冲突；拒绝路径越界、符号链接和硬链接，不覆盖已有文件，也不删除源文件。运行锁检查无法发现其他写入者，必须自行排空。批量复制不是原子事务：中途失败时错误会报告已复制数量，需对照预览核验目标、处理冲突后再继续，不能假定已全部回滚。预览是本地可编辑文件，执行前仍须由操作者审阅；它不是签名授权凭证。

这个工具只处理所选共享工作区普通文件，不迁移独立群运行目录、记忆数据库、应用身份、任务或远端文档。生产切换仍需单独完成完整恢复演练、任务去重及真实飞书验收。
