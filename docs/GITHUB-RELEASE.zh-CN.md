# GitHub 提交与分发指南

当前版本为 **1.1.8**。源码推送、创建 GitHub Release 和发布 npm 包分别执行。两处发布使用同一个经过测试的压缩包。

## 发布说明应包含的内容

- [1.1.8](releases/1.1.8.zh-CN.md) 支持 DSH `0.3.0-rc.1` 至 `0.3.0-rc.5` 及实验性的 `0.4.0-alpha.1`。1.1.7 的单版本声明会阻止新版宿主加载插件。
- 六个版本的官方服务模块各通过 17 项隔离检查。另用本机 `0.3.0-rc.4` 桌面宿主核验 19 个工具、3 个技能和系统提示。桌面用户可用 `ensp_status` 核实本次会话实际加载的构建。见[部署手册](DEPLOYMENT.zh-CN.md)。
- 21 台设备、29 条链路的样本从 172 处静态冲突降至 0 处，写盘回读和当次视口截图均已核对。园区业务总验收仍为 **FAIL**。[已知问题](KNOWN-ISSUES.zh-CN.md)

## 提交前检查

在完整源码目录执行：

```powershell
git status --short
git diff --stat
npm test
npm run check:plugin
npm run check:dsh
npm run check:dsh:matrix
npm run check:dsh:matrix -- --cli
npm run test:package
npm run check:release
git diff --check
```

`check:dsh` 使用已安装的 DSH 桌面版。`check:dsh:matrix` 在 Node 24 下验证各版本的服务模块，`--cli` 模式另用六版官方命令行检查实际安装、启用和加载。`test:package` 验证用户安装、上级目录隔离与源码锁文件安装。缓存完整时可以将 `--offline` 传给上述后两类脚本。完整桌面模型会话及园区业务需独立验收。

审阅已跟踪差异和未跟踪文件。`git diff --stat` 不包含新增未跟踪文件，不能单凭统计决定暂存范围。认证计划、设备运行配置、原始报告及抓包、磁盘镜像、宿主配置、`.env` 和 `*.local.*` 留在本地。通用示例、脱敏最小夹具及许可证随项目保留。

## 提交与推送

先核对远端和分支，再获取远端状态：

```powershell
git remote -v
git branch --show-current
git fetch origin
git rev-list --left-right --count HEAD...origin/main
```

只暂存本次已审阅文件，检查 `git diff --cached`，再创建描述实际变更的提交。

获得推送授权后，执行普通快进推送：

```powershell
git push origin main
git ls-remote origin refs/heads/main
git status --short --branch
```

比较远端返回的提交与本地 HEAD。遇到远端新提交时先获取并审阅、解决分歧，再重跑受影响检查；不强制推送，不覆盖已有标签或他人修改。

## 安装包与 Release

从完整源码生成分发包：

```powershell
npm pack --ignore-scripts
```

1.1.8 对应文件为 `dsh-ensp-fusion-1.1.8.tgz`。用 `Get-FileHash -Algorithm SHA256 .\dsh-ensp-fusion-1.1.8.tgz` 计算摘要并写入 Release 正文，安装后按[部署手册](DEPLOYMENT.zh-CN.md)核对实际加载版本。

已公开的 [1.1.8 预发布](https://github.com/lockeorion01-stack/dsh-ensp/releases/tag/v1.1.8) 对应提交 `c341a78`。附件 `dsh-ensp-fusion-1.1.8.tgz` 为 445,641 字节，SHA256 为 `e77fffe2ec56c096a3d89d39aa1d657b1c04096d0f1d33b30bd289e6589c0d93`。主分支随后更新了安装说明和验证脚本。复核发行包时请使用标签对应的源码或已发布附件。

已有的 [1.1.7 预发布](https://github.com/lockeorion01-stack/dsh-ensp/releases/tag/v1.1.7) 仅支持 DSH `0.3.0-rc.1`。附件 `dsh-ensp-fusion-1.1.7.tgz` 为 443,321 字节，SHA256 为 `acec9a3c037bb1cc4d6c988e52b070ae1a44686421876ae9bfdd8cf90956f61e`。

GitHub Release 使用新的版本标签、经过核对的提交及对应包，保留既有标签。发布正文采用本版说明，并标记预发布或实验性质。软件测试通过和园区业务 FAIL 需同时呈现。

## npm 发布核验

发布前核对 npm 账号和目标版本，执行 `npm publish .\dsh-ensp-fusion-1.1.8.tgz --access public --dry-run`。正式发布时只提交已核验的同一文件。若使用 npm 分阶段发布，可先执行 `npm stage publish .\dsh-ensp-fusion-1.1.8.tgz --access public --tag latest --ignore-scripts`，再由维护者检查待发布包并通过双因素验证。处于 `staged` 的版本不可公开安装，需等审批通过后再验证。已存在的版本不能覆盖。用 `npm view dsh-ensp-fusion@1.1.8 dist.integrity` 对照本地包的 SHA512 完整性值，再从空目录安装并验证 CLI、MCP 和工具数量。

## 检查范围

`npm run check:release` 离线核对 package/锁文件版本、仓库内相对链接、必需文档、候选 Git 文件、包内容和忽略规则，并扫描有限的高置信度凭据特征。该检查不进行网络操作，不检查 Git 完整历史、依赖漏洞或设备业务；最终差异仍需人工审阅。
