# Kvali

让知识有迹可循（项目内部代号仍为 StudyBuddy）：导入每天的 Markdown 和 LeetCode 截图，自动建立文件内知识网络与跨文件关联，并提供知识卡片、关键词搜索、测试与错题复习。

左侧目录和手机端都提供浏览器式的内联搜索：直接输入关键词，结果会在输入框下方动态展开。

## 本地启动

最简单的方式是双击项目根目录的 `start.cmd`。它会在需要时自动安装依赖、检查 `.env` 并启动完整的开发环境。

启动脚本无需管理员权限，也不会修改 `D:\Nodejs` 等 Node.js 安装目录；如果系统 PATH 中没有 `pnpm`，会自动改用 `corepack pnpm`。

也可以在 PowerShell 中运行：

```powershell
.\start.ps1
```

手动启动：

```powershell
pnpm install
pnpm dev
```

打开 <http://localhost:3000>。数据库为空时，登录页会进入首次设置，创建唯一账户。

本地默认使用内置 PGlite，数据目录和上传文件位于 `D:\StudyBuddyData`，不占用 Docker 的 C 盘镜像空间。Docker 镜像数据也已迁到 `D:\DockerData\DockerDesktopWSL`。

## 项目结构

```text
apps/        Web 与 Worker 运行入口
packages/    领域、数据库、模型、存储与日志公共包
docs/        架构、设计、计划与运维文档
infra/       Docker/Compose 基础设施
scripts/     按 dev、db、ops、test、assets 分组的命令脚本
tests/       E2E 测试与测试支撑
```

完整说明见 [仓库结构](docs/architecture/repository-structure.md)、[桌面客户端打包方向](docs/architecture/desktop-packaging.md) 和 [日志系统](docs/operations/logging.md)。

## 接入模型

1. 登录后打开左下角功能栏的“总设置” → “模型设置”。
2. 默认显示名为 `DeepSeek V4.1 Flash`。
3. 填写服务商提供的 Base URL、API Model ID 和 API Key。
4. 保存后点击测试连接。只有通过的文本、JSON、图片或向量能力才会绑定到对应任务。
5. 如果主模型不支持图片，可新增一个支持视觉的模型并只绑定“截图提取”。

API Key 使用 AES-256-GCM 加密保存，应用和页面只显示尾号。

## 导入

- Markdown：`.md`、`.markdown`，最大 5 MiB。
- 图片：PNG、JPEG、WebP，最大 20 MiB。
- 单个任务最多 20 个文件，总共可分批上传。
- Worker 会先提取内容，再规范化知识点、合并已有节点、建立关联、写入搜索索引和生成题目。
- 刷新或离开页面不会中断后台任务。

## 验证

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm build
pnpm smoke
```

Playwright 使用本机 Edge，不额外下载 Chromium。E2E 前会创建本地测试账户，生产环境会拒绝该步骤。

## 运维

- [日志系统](docs/operations/logging.md)
- [部署说明](docs/operations/deployment.md)
- [备份与恢复](docs/operations/backup-restore.md)
- [模型接入](docs/operations/model-setup.md)
- [文档索引](docs/README.md)
