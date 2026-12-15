# 桌面客户端打包

## Windows x64 安装包

在安装过项目依赖的 Windows x64 开发机运行 `pnpm build:windows`。首次构建从官方发布仓库下载 Electron 和 NSIS，校验 SHA-256 后缓存到 .runtime。构建脚本复用 tsx 安装的 esbuild，升级 tsx 后需重新验证。

- `dist/Kvali-Setup-0.1.2-x64.exe` 为当前用户安装程序。首次安装优先使用 D 盘根目录下的 Kvali 文件夹，升级沿用已记录的目录。没有 D 盘或目标目录已被占用时，程序目录为 `%LOCALAPPDATA%\Programs\Kvali`，用户数据位于 `%LOCALAPPDATA%\Kvali`。卸载保留数据。安装和卸载前先退出 Kvali。
- `dist/Kvali-xxxxxx/Kvali.exe` 为解包版入口，须保留同目录全部文件。Electron 自带 Node 运行时，主进程通过 IPC 等待服务就绪，并在关闭窗口后回收服务。窗口禁用 Node 集成，仅在应用自身来源内导航。
- 验证安装包内容可使用 `Kvali-Setup-0.1.2-x64.exe /S /EXTRACT /D=C:\Temp\KvaliTest`。将最后一个参数换成新的可写绝对路径。此模式只解压文件，不创建快捷方式和卸载项。
- 运行 `pnpm desktop:check C:\Temp\KvaliTest\Kvali.exe` 检查内置运行时、首次建库、导入与重启。测试会在解包目录建立依赖链接，首次运行后不要直接搬迁目录。
- 当前为未签名测试版。尚未完成自动更新、密钥系统托管、安装升级回滚和干净虚拟机验收。

## 0.1.2 桌面运行与访问控制

- Windows 版 PGlite 改用每次启动随机命名的本地管道。渲染服务和 Worker 通过同一管道连接，不需配置数据库 TCP 端口。
- 打包版由 Electron 为每次启动生成临时凭据，只对应用自身来源的请求附加。直接在普通浏览器打开打包版服务返回 403。开发模式也通过 Electron 启动并校验临时凭据。
- 导入提交成功后通过进程间消息唤醒 Worker。空闲时每 30 秒兜底检查一次，处理漏发通知和租约过期。
- 桌面检查还验证缺少临时凭据及跨来源写请求被拒绝，并输出单篇 Markdown 导入耗时。该结果不代表大批量导入性能。
