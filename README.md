# Kvali

Kvali 是 Windows x64 桌面学习搭子。导入 Markdown 笔记后，可以编辑和搜索笔记、浏览知识图谱、生成知识卡片、练习答题和复习错题。学习数据保存在本机。启用 AI 功能时，相应内容会发给你配置的模型服务商。

## 使用

安装 Kvali 后，从桌面快捷方式打开，首次使用时创建本地账户。用户无需安装 Node.js 或数据库。升级前先退出程序并[备份数据](docs/operations/backup-restore.md)。

## 打开本地知识文件夹

在左侧「知识库」旁点击文件夹图标，选择存放笔记的根目录。Kvali 会创建 `.kvali/vault.json` 保存知识库标识，按原目录结构显示 Markdown。同名分组自动加序号，已有笔记不会自动移入。选中对应分组后即可新建笔记或文件夹。

编辑、改名和移动会写回磁盘。删除的笔记保存在该目录的 `.kvali/trash`，可手动移回原目录并刷新。启动时和点击刷新按钮时读取外部改动，原文件缺失时保留数据库副本。出现编辑冲突时先复制草稿，再刷新并重新打开笔记。

支持不超过 5 MiB 的 UTF-8 Markdown 文件。跳过点开头的目录和文件、链接及 node_modules。学习记录、账户和索引仍在本机应用数据目录，备份时请同时保存知识文件夹和应用数据。

## 桌面开发

安装 Node.js 24 和 pnpm 11，在仓库根目录运行

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

也可以双击 `start.cmd`。首次启动下载并校验 Electron。开发窗口支持界面热更新，主进程和 Worker 改动后需重启。开发数据保存在 `.runtime/dev-profile/dev-data`，与正式版分开。无需创建 .env 或打开浏览器。

## 验证与打包

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm build
```

运行界面测试前先关闭开发窗口。测试在本机 Edge 中验证桌面渲染层，使用临时数据库。构建完成后，在 `dist` 中找到 Windows 安装包和解包版。运行 `pnpm desktop:check "解包目录\Kvali.exe"` 验证内置运行时、导入与重启。详见[桌面打包说明](docs/architecture/desktop-packaging.md)和[仓库结构](docs/architecture/repository-structure.md)。

## 接入模型

1. 登录后打开左下角功能栏的“总设置” → “模型设置”。
2. 默认显示名为 `DeepSeek V4.1 Flash`。
3. 填写服务商提供的 Base URL、API Model ID 和 API Key。
4. 保存后点击测试连接。只有通过的文本、JSON、图片或向量能力才会绑定到对应任务。
5. 如果主模型不支持图片，可新增一个支持视觉的模型并只绑定“截图提取”。

API Key 使用 AES-256-GCM 加密保存，应用和页面只显示尾号。

## 导入

- Markdown：`.md`、`.markdown`，最大 5 MiB。
- LeetCode 截图可通过导入 API 上传（PNG、JPEG、WebP，最大 20 MiB）。工作台只接收 Markdown。
- 工作台每 20 个文件自动分批提交。路径冲突时保留原笔记，新文件另存为带编号的副本。
- Worker 保存笔记并建立自动关联。打开笔记点击“AI 总结此笔记”生成知识卡片，在测试页选择范围生成题目。
- 已提交的任务会在后台继续执行。若页面提示等待后台确认，完成后目录会自动更新。

[更多文档](docs/README.md)
