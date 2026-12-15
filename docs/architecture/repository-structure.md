# 仓库结构

- `apps/desktop` 包含 Electron 主进程、窗口和 NSIS 安装脚本。
- `apps/renderer` 包含桌面 UI 和本地 API。Next.js 由桌面进程管理，仅在本机监听，需要启动时生成的临时凭据。
- `apps/worker` 负责导入、笔记存储和关联索引。
- `packages` 提供领域模型、数据库迁移、AI、存储、日志和测试数据。
- `scripts/dev` 提供本地数据库和开发渲染服务。
- `scripts/ops` 负责桌面启动、构建和运行检查。安装包内保留原有 resources/app/web 目录名，以便覆盖升级。
- `tests` 包含单元、集成和桌面渲染层测试。

启动时主进程先取得单实例锁，启动本地数据服务并执行迁移。Worker 和渲染服务就绪后打开窗口，退出时依次回收子进程和数据库。
