# 桌面客户端打包方向

近期 Web 端仍以浏览器和本地服务运行；后续计划把同一套能力打包成可下载到本地的桌面客户端。当前目录和依赖边界按这个方向维护。

## 推荐演进路径

优先选择 Electron + 本地 Node 服务，而不是先重写前端：

1. Electron 主进程启动本地 Next.js 独立服务，负责窗口、更新和退出清理。
2. Worker 作为子进程启动，复用现有导入、索引和后台任务逻辑。
3. 数据继续使用本机 PGlite 与本地存储目录，用户可以完全离线保存笔记。
4. 模型请求仍然只发生在本地服务和 Worker 中，API Key 不进入渲染进程。
5. 后续如果更在意安装包体积或原生能力，再评估 Tauri + Node 侧车进程。

## 现有结构已经提供的边界

- `apps/web/src/components` 保持界面组件职责，服务端逻辑位于 `apps/web/src/lib/server` 与 `/api` 路由。
- 数据库、AI、存储、日志都是独立 workspace 包，可脱离 Next.js 单独运行。
- `PGLITE_DATA_DIR`、`LOCAL_STORAGE_PATH` 和 `LOG_FILE` 都通过环境变量配置，便于客户端指向用户数据目录。
- `@studybuddy/logger` 使用 Node.js 标准输出与可选文件输出，可直接用于桌面主进程和侧车日志。

## 为打包保留的约束

- 不在客户端组件中导入 `node:*`、`@studybuddy/db`、`@studybuddy/ai` 或 `@studybuddy/logger`。
- 不在 React 组件里直接读写本地文件，统一经过服务端 API 或 Worker。
- 新增共享能力优先放到 `packages/*`，不要在 `apps/web` 内形成无法复用的循环依赖。
- 当开始实现客户端壳时，再新增 `apps/desktop`；当前不提交空壳目录。
- 打包前用 Next.js 的 standalone 输出验证本地服务资源是否完整，并让客户端数据目录与开发环境的 `D:\StudyBuddyData` 分离。
