# GitHub 提交与分发指南

本版为 **[1.1.10](releases/1.1.10.zh-CN.md)**。源码推送、创建 GitHub Release 和发布 npm 包分别执行。两处发布使用同一个经过测试的压缩包。历史版本的标签和附件保持不变。

## 发布说明应包含的内容

- 1.1.10 保留 [1.1.9](releases/1.1.9.zh-CN.md) 的九个宿主版本，新增 DSH `0.4.0-rc.2` 支持和 `0.4.1-alpha.1` 实验性支持。后两个宿主无法加载 1.1.9。
- 逐一记录 11 版官方服务和 CLI 的隔离检查结果，区分桌面宿主加载、PTC 内存驱动和真实交互式会话。桌面用户可用 `ensp_status` 核实本次会话实际加载的版本、路径和构建指纹。见[部署手册](DEPLOYMENT.zh-CN.md)。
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

`check:dsh` 使用已安装的 DSH 桌面版。`check:dsh:matrix` 在 Node 24 下验证各版本的服务模块，`--cli` 模式另用 11 版官方命令行检查实际安装、启用和加载。`test:package` 验证用户安装、上级目录隔离与源码锁文件安装。缓存完整时可以将 `--offline` 传给上述后两类脚本。完整桌面模型会话及园区业务需独立验收。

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

1.1.10 对应文件为 `dsh-ensp-fusion-1.1.10.tgz`。用 `(Get-FileHash -Algorithm SHA256 .\dsh-ensp-fusion-1.1.10.tgz).Hash` 计算摘要并写入 GitHub Release 正文。压缩包内的文档只引用发行页，避免写入摘要后需要重新打包。安装后按[部署手册](DEPLOYMENT.zh-CN.md)核对实际加载版本。

[1.1.9 预发布](https://github.com/lockeorion01-stack/dsh-ensp/releases/tag/v1.1.9) 对应提交 `9acf511`。GitHub 附件与 npm 公开压缩包摘要一致，安装说明另有后续更新。

已公开的 [1.1.8 预发布](https://github.com/lockeorion01-stack/dsh-ensp/releases/tag/v1.1.8) 对应提交 `c341a78`。附件 `dsh-ensp-fusion-1.1.8.tgz` 为 445,641 字节，SHA256 为 `e77fffe2ec56c096a3d89d39aa1d657b1c04096d0f1d33b30bd289e6589c0d93`。主分支随后更新了安装说明和验证脚本。复核发行包时请使用标签对应的源码或已发布附件。

已有的 [1.1.7 预发布](https://github.com/lockeorion01-stack/dsh-ensp/releases/tag/v1.1.7) 仅支持 DSH `0.3.0-rc.1`。附件 `dsh-ensp-fusion-1.1.7.tgz` 为 443,321 字节，SHA256 为 `acec9a3c037bb1cc4d6c988e52b070ae1a44686421876ae9bfdd8cf90956f61e`。

GitHub Release 使用新的版本标签、经过核对的提交及对应包，保留既有标签。发布正文采用本版说明，并标记预发布或实验性质。软件测试通过和园区业务 FAIL 需同时呈现。

## npm 发布核验

[1.1.8](https://www.npmjs.com/package/dsh-ensp-fusion/v/1.1.8) 已于 2026 年 12 月 25 日发布。[1.1.9](https://www.npmjs.com/package/dsh-ensp-fusion/v/1.1.9) 于 2026 年 12 月 29 日公开，已按包名验证独立 CLI、MCP 和 DSH `0.4.0-rc.1` 安装。首次发布时 npm 可能暂时将 `latest` 指向 `0.0.0-stage`。只有目标版本可从公开注册表下载且摘要一致，才能确认发布完成。

后续发布前，核对账号、版本、GitHub 标签和附件。npm CLI 11.17.0 直接读取本机 `.tgz` 时，会把绝对路径写入公开元数据的 `_resolved` 字段。使用已经公开、无需登录且不含临时凭据的 GitHub Release 附件地址，避免公开本地目录。以下 PowerShell 命令只下载和比对安装包，在保存原始发行物的仓库根目录运行。

```powershell
$version = (Get-Content -Raw -LiteralPath ./package.json | ConvertFrom-Json).version
$file = "dsh-ensp-fusion-$version.tgz"
$url = "https://github.com/lockeorion01-stack/dsh-ensp/releases/download/v$version/$file"
$check = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('ensp-release-' + [guid]::NewGuid().ToString('N')))
$pack = npm pack $url --ignore-scripts --json --pack-destination $check.FullName | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $pack.id -ne "dsh-ensp-fusion@$version") { throw '附件版本不符或下载失败' }
$localHash = (Get-FileHash -LiteralPath $file -Algorithm SHA256 -ErrorAction Stop).Hash
$remoteHash = (Get-FileHash -LiteralPath (Join-Path $check.FullName $file) -Algorithm SHA256 -ErrorAction Stop).Hash
if ($localHash -ne $remoteHash) { throw '附件与本地发行包不同' }
$pack.integrity
```

仅对尚未发布的新版本执行 `npm stage publish $url --access public --tag latest --ignore-scripts --dry-run`。检查无误后去掉 `--dry-run` 提交暂存。维护者用 `npm stage download <stage-id>` 下载暂存件并核对摘要，再从 npm 头像菜单的 **Staged Packages** 选择目标包及版本，批准并完成双因素验证。公开包页面的 **Versions** 也提供暂存审批入口。仅看到 `Staged` 说明仍待批准。

发布后用 `npm view "dsh-ensp-fusion@$version" dist.integrity --registry=https://registry.npmjs.org/` 对照 `$pack.integrity`，检查 `npm view dsh-ensp-fusion dist-tags`，再在新的工具目录执行 `npm install --prefix . --ignore-scripts "dsh-ensp-fusion@$version"`，验证 CLI、MCP、19 个工具和目标 DSH profile。已发布版本不可覆盖。

## 检查范围

`npm run check:release` 离线核对 package/锁文件版本、仓库内相对链接、必需文档、候选 Git 文件、包内容和忽略规则，并扫描有限的高置信度凭据特征。该检查不进行网络操作，不检查 Git 完整历史、依赖漏洞或设备业务；最终差异仍需人工审阅。
