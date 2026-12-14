# 仓库结构

Kvali 采用 pnpm monorepo：运行入口放在 `apps/`，可复用的业务能力放在 `packages/`，测试、运维脚本和文档按职责集中管理。

```text
StudyBuddy/
├─ apps/
│  ├─ web/                  Next.js 界面与 API
│  └─ worker/               后台导入、索引与整理任务
├─ packages/
│  ├─ ai/                   OpenAI 兼容模型接入
│  ├─ core/                 领域类型、校验与共享业务规则
│  ├─ db/                   PostgreSQL/PGlite 访问与迁移
│  ├─ logger/               结构化日志、脱敏与本地文件输出
│  ├─ storage/              本地文件与 S3 存储适配
│  └─ test-fixtures/        测试夹具与图片生成
├─ docs/
│  ├─ architecture/         仓库结构与客户端打包架构
│  ├─ design/               产品与系统设计
│  ├─ plans/                分阶段开发计划
│  └─ operations/           部署、备份、模型与日志运维
├─ infra/
│  └─ docker/               Compose 与 PostgreSQL 初始化脚本
├─ scripts/
│  ├─ assets/               图标等静态资产生成
│  ├─ db/                   建库、备份、恢复与密钥轮换
│  ├─ dev/                  本地开发与检查
│  ├─ ops/                  冒烟检查、模型诊断与任务维护
│  └─ test/                 E2E 测试账户准备与清理
├─ tests/
│  ├─ e2e/                  Playwright 端到端测试
│  └─ support/              Vitest 单元与集成测试支撑
├─ package.json             统一工作区命令
├─ pnpm-workspace.yaml
└─ *.config.*               根目录工具配置
```

## 依赖方向

- `apps/web` 可以通过 API 使用 `core`、`db`、`ai`、`storage` 和 `logger`。
- `apps/worker` 复用同一组 `packages/`，不直接依赖 `apps/web` 的界面代码。
- 浏览器组件只调用 `/api/*`，不直接导入数据库、文件系统或模型密钥相关模块。
- `packages/logger` 只依赖 Node.js 内置模块，可同时供 Web 服务、Worker、脚本和未来桌面客户端侧车进程使用。

## 约定

- 运行时代码按领域放在 `apps/*/src` 或 `packages/*/src`。
- 可复用规则先进入 `packages/core`，数据库访问集中在 `packages/db`。
- 面向用户的运维命令统一收口到根 `package.json`，不要求手动记忆脚本子目录。
- 文档只维护在 `docs/`，不再新增并列的 `doc/` 目录。
