# 开发与贡献

完整源码要求Node.js20及以上，安装使用锁文件：

```powershell
npm ci --ignore-scripts
npm test
npm run check:plugin
npm run test:package
npm run check:release
git diff --check
```

Windows 下可把 `ENSP_PYTHON` 和 `ENSP_TEST_PYTHON` 指向同一个解释器。前者供工具编码和桥接使用，后者供 Python 回归测试使用。GUI 和文档依赖通过 `python -m pip install -r requirements-windows.lock.txt` 安装。GitHub Actions 在 Windows 上使用 Node 20 和 22 执行回归、插件、打包和发布检查，并使用 Node 24 运行 DSH 兼容性测试。

`test:package` 使用 tar 解包并比对文件，分别测试锁文件安装和普通用户安装。后者由 npm 自动解析 peer 依赖。`check:plugin` 检查工具注册契约。真实 eNSP 操作另走现场验收。

更新 DSH 兼容范围时，同步修改 `package.json` 和 `scripts/dsh-versions.mjs`，保留相邻未支持版本的拒绝断言。在 Node 24 下运行 `npm run check:dsh:matrix`，逐版安装官方服务模块并在独立进程中加载同一份分发包。使用 Node 24.22.3 或更高的 24.x 版本执行 `npm run check:dsh:matrix -- --cli`，会在独立的 `DSH_HOME` 中通过每一版官方 CLI 安装同一个压缩包，检查自动启用、配置合并和实际安装副本。此模式会在临时目录安装完整宿主和 `pnpm@11.22.0`，无需全局安装 pnpm。只复测一个版本时可执行 `npm run check:dsh:matrix -- --cli --host 0.4.0-rc.1`。未列入兼容清单的版本会在安装前被拒绝。缓存完整后可以执行 `npm run check:dsh:matrix -- --cli --offline`。普通矩阵和打包测试可追加 `-- --offline`。

`test/dsh-workspace.test.mjs` 覆盖工作区切换和本地目录检查。`test/dsh-evidence.test.mjs` 覆盖原生调用、PTC 子调用和脱敏。`0.4.0-rc.1` 的宿主检查还通过真实的 PTC 注册表和内存驱动验证 SDK 签名及失败证据，不需要模型、凭据或日用 profile。

修改DSH依赖或插件契约时，在目标DSH桌面环境额外执行`npm run check:dsh`，核对实际宿主的兼容性判定、服务注册、原生执行器及卸载。非默认安装位置通过`-- --app "C:/path/to/DeepSeek Harness.exe"`指定；报告默认在系统临时目录`dsh-ensp-fusion/dsh-host-check.json`。隔离验证不修改profile，也不代表完整模型会话或设备业务通过。

## 修改约定

- DSH/MCP/CLI共用工具实现；变更参数同步更新schema、示例、相关测试及文档。
- 配置前只读探查，正式变更使用预览、日志与显式恢复；不猜反向命令，不把未知状态判通过。
- 保留原始失败，不用最后一次成功覆盖；软件、设备、业务与恢复分别报告。
- 实验放在仓库外独立工作区，凭据使用被忽略的本地配置；设备原始配置、pcap、截图和磁盘不随贡献提交。
- 历史报告记录当轮情况；当前状态维护[已知问题](docs/KNOWN-ISSUES.zh-CN.md)和[验收摘要](docs/TOTAL-ACCEPTANCE.zh-CN.md)。
- 新增或修复写入[更新日志](CHANGELOG.md)，保留所有上游许可证及来源声明。

提交说明描述具体问题、修改后的行为、验证结果和未解决限制。涉及凭据或私有拓扑的故障，先本地脱敏再分享，不直接粘贴原始配置或截图。GitHub准备流程见[发布指南](docs/GITHUB-RELEASE.zh-CN.md)。
