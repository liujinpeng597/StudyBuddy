# 日志系统

运行时统一使用 `@studybuddy/logger`，桌面渲染服务、Worker 和 AI 请求共用同一套格式。

## 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `LOG_LEVEL` | `debug`、`info`、`warn`、`error` 或 `silent` | 开发 `info`，测试 `silent` |
| `LOG_FORMAT` | `pretty` 便于阅读，`json` 便于采集 | 生产 `json`，其他 `pretty` |
| `LOG_FILE` | 追加写入的日志文件；设为空字符串可关闭文件输出 | 开发环境 `.runtime/dev-profile/dev-data/kvali.log` |

标准输出和标准错误始终会收到日志，方便开发时查看。开发环境会同时写入 `.runtime/dev-profile/dev-data/kvali.log`，该目录已在 `.gitignore` 中忽略。

查看实时日志：

```powershell
Get-Content .runtime\dev-profile\dev-data\kvali.log -Tail 100 -Wait
```

## 已接入的事件

- `api.request.failed`、`api.request.rate_limited`：本地 API 异常与限流。
- `session.created`、`session.cleared`：登录会话建立与退出。
- `worker.job.started`、`worker.job.completed`、`worker.job.failed`：导入任务生命周期。
- `worker.relations.failed`、`worker.loop.failed`：关联索引与 Worker 循环异常。
- `provider.request.completed`、`provider.request.retrying`、`provider.request.failed`：模型请求耗时、重试与最终失败。

## 安全与扩展

- 自动脱敏 `authorization`、`apiKey`、`password`、`token`、`secret`、`cookie` 等字段。
- `Error` 会序列化为名称、消息、堆栈与 `cause`。
- 通过 `logger.child({ requestId, jobId })` 绑定上下文，避免重复拼接日志字段。
- 自动化测试可以传入 `sink`，不需要写真实日志文件。
