# 部署与运维手册

本手册介绍如何用 npm、GitHub 安装包或源码部署插件。eNSP、虚拟化平台和设备镜像需另行准备。

## 1. 环境与依赖

| 使用能力 | 必需条件 |
| --- | --- |
| MCP 与 CLI | Node.js >=20、npm。源码开发另需完整仓库和锁文件 |
| DSH 插件 | [兼容的 DSH 宿主](#4-dsh接入)及可写的目标 profile |
| 离线拓扑和计划 | 有效输入文件、存在且可写的输出父目录 |
| 控制台配置 | 设备已启动、TCP控制台端口可达、正确凭据 |
| GUI | Windows交互桌面、可运行的eNSP、Python、pywin32、Pillow、匹配权限 |
| Word报告 | 文档解释器安装python-docx |
| eNSP设备 | 用户自行准备匹配的虚拟化依赖、设备镜像和磁盘 |

不同eNSP版本需要分别验证。先确认目标设备能够手工启动，再排查插件。Node跨平台不意味着Windows GUI能力也跨平台。

Python依赖应使用实际配置的解释器安装，避免pip指向另一环境：

```powershell
$Python = 'C:/path/to/python.exe' # 替换为实际路径
& $Python -m pip install pywin32 Pillow python-docx
& $Python -c "import win32gui; from PIL import Image; import docx; print('OK')"
```

离线拓扑读写不需要 GUI 依赖。写 GB18030 拓扑使用 Python 标准库，可通过 `--python`、DSH 的 `pythonExecutable` 或 `ENSP_PYTHON` 指定解释器。`requirements-windows.lock.txt` 记录 Windows GUI 与文档工具的依赖版本，使用同一解释器执行 `-m pip install -r requirements-windows.lock.txt`。离线机器应提前准备匹配的安装包和 npm 缓存。

执行只读环境检查：`node bin/ensp-fusion-doctor.mjs --python C:/path/to/python.exe`。可通过 `--ensp`、`--vbox` 指定本机程序路径。检查输出Node/Python/依赖版本、缺失项、锁定版本差异及VirtualBox版本；版本差异单列报告，不自动安装或修改环境。环境检查通过不代表已提权、镜像已注册、设备能启动或业务已通过。统一正式验收见 [ACCEPTANCE-RUNNER.zh-CN.md](ACCEPTANCE-RUNNER.zh-CN.md)。

## 2. npm、源码部署与工作区

将 [1.1.10 发行包](https://github.com/lockeorion01-stack/dsh-ensp/releases/download/v1.1.10/dsh-ensp-fusion-1.1.10.tgz) 保存到单独的工具目录。在该目录打开 PowerShell，计算文件的 SHA256。

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath .\dsh-ensp-fusion-1.1.10.tgz -ErrorAction Stop).Hash
```

与 [GitHub Release](https://github.com/lockeorion01-stack/dsh-ensp/releases/tag/v1.1.10) 中同名附件的 SHA256 逐位比较，忽略大小写。若不同，请停止安装并重新下载。仅用 DSH 时，校验后直接跳到[第 4 节](#4-dsh接入)。

独立使用 MCP 或 CLI 时执行以下命令。`--prefix .` 将 npm 安装位置固定在当前目录，避免空目录下误用上级项目。`--no-install` 要求直接运行已安装的命令。

```powershell
npm install --prefix . --ignore-scripts .\dsh-ensp-fusion-1.1.10.tgz
npx --no-install ensp-fusion-mcp --version
npx --no-install ensp-fusion tools
```

应显示 `1.1.10` 和 19 个工具。下载 GitHub 文件无需登录 npm，首次安装仍可能从注册表获取依赖。若想直接从 npm 安装，先运行 `npm view dsh-ensp-fusion@1.1.10 version --prefer-online`，确认返回 `1.1.10` 后即可跳过文件下载，将安装命令改为 `npm install --prefix . --ignore-scripts dsh-ensp-fusion@1.1.10`。

下文的 `$Plugin` 可指向 `node_modules/dsh-ensp-fusion` 的绝对路径。普通安装由 npm 解析 peer 依赖。要复现 1.1.10 锁定的 `0.4.0-rc.2` 开发环境，请在 1.1.10 完整源码目录执行下列步骤。

```powershell
$Plugin = 'C:/tools/dsh-ensp-fusion'
$Workspace = 'C:/labs/ensp'
New-Item -ItemType Directory -Force -Path $Workspace | Out-Null
Set-Location $Plugin
npm ci --ignore-scripts
node bin/ensp-fusion.mjs tools
```

tools应输出19个工具。即使只用MCP/CLI，也要安装本包的Node依赖，包括@deepseek-ai/dsh-tools与@deepseek-ai/schemastery；不要求启动DSH应用，但不能只复制入口JS。连续 Zstandard 日志导出需要 Node 22.15+；其他工具最低 Node 20。

分发包包含运行代码、技能、示例和文档。开发脚本、完整测试和锁文件保留在源码仓库，`npm test`、`npm run check:plugin` 等维护命令应在完整源码目录运行。

插件代码和实验工作区分离。topo必须与配套GUID设备目录一起迁移。运行中的eNSP不会自动切换文件路径；迁移后应从新路径重开，检查服务目录和保存状态，不能在仍引用旧路径的窗口继续保存。迁移时由实验维护者决定何时保存、停止与重开。

## 3. MCP接入

通用 stdio 示例见下方。Codex、Claude Code、Claude Desktop、Cursor 和 VS Code 的配置位置及完整示例见[客户端接入](MCP-CLIENTS.zh-CN.md)。

```json
{
  "mcpServers": {
    "ensp-fusion": {
      "command": "node",
      "args": [
        "C:/tools/dsh-ensp-fusion/bin/dsh-ensp-mcp.mjs",
        "--workspace", "C:/labs/ensp",
        "--mode", "job",
        "--python", "C:/path/to/python.exe",
        "--docs-python", "C:/path/to/python.exe"
      ]
    }
  }
}
```

客户端找不到node时，将command改为node.exe绝对路径。修改配置后重新加载MCP服务。此入口为stdio，不是HTTP服务器；标准输入/输出承载JSON-RPC，日志走stderr。直接在终端启动后等待输入通常是正常现象。

| 参数 | 默认与用途 |
| --- | --- |
| --workspace | ENSP_MCP_WORKSPACE环境变量，否则cwd；相对路径基准及工作区边界 |
| --python | GUI 桥及 GB18030 拓扑写入解释器 |
| --docs-python | 文档解释器，可以与GUI相同 |
| --mode job | 默认，每批启动一个提权侧车 |
| --mode serve | 复用常驻提权侧车，需维护生命周期 |
| --no-restrict | 关闭工作区路径限制，正常部署通常不需要 |
| --help / --version | 查看参数或版本 |

MCP入口没有--timeout或--ensp-executable参数，不能把DSH字段直接作为命令行选项。GUI批次可使用工具timeout_ms；配置API另有timeoutMs。

1.1.8 至 1.1.10 的 MCP 服务初始化后应列出 19 个工具。可读取 `ensp://workspace` 和 `ensp://topology/current`。后者保存最近一次成功调用 `ensp_topo` 的 `list` 动作时读取的磁盘快照。修改拓扑后可再次调用 `list` 刷新。

## 4. DSH接入

DSH `0.4.0-rc.2` 和实验版 `0.4.1-alpha.1` 需使用插件 1.1.10。1.1.10 还保留 1.1.9 的九版兼容范围。旧版 1.1.8 仅适用于 `0.3.0-rc.1` 至 `rc.5` 和 `0.4.0-alpha.1`。请按[版本表](releases/1.1.10.zh-CN.md)选择压缩包，无需设置版本豁免。

**升级前检查自定义配置。** DSH 会重新生成 profile 中的 `cordis.yml`。如果曾手工修改此文件，请先备份，再把需要保留的设置迁移到 `cordis.patch.yml`。插件在补丁中的目标 ID 是 `ensp-fusion`。更新已有的 `config` 时请保留其他配置键，宿主会替换该行的整个配置对象。

1. 保存会话并备份配置。在目标 profile 的插件管理中选择[第 2 节](#2-npm源码部署与工作区)校验过的 `dsh-ensp-fusion-1.1.10.tgz`，或按下文用 CLI 安装该文件。
2. 确认 `dsh.profile.bundles` 中包含 `dsh-ensp-fusion`，保留现有的其他条目。通过插件管理启用后若已有该项，无需重复添加。
3. 按宿主提示重载，调用 `ensp_status` 检查 `build.version` 与目标版本一致，并核对 `build.root` 和 `build.fingerprint`。若同时更换安装路径，保存会话并完整重启。

独立 DSH CLI 要求 Node 24.x 中的 24.22.3 及以上版本，或 Node 26.13.1 及以上版本。它会调用 `pnpm` 安装插件。在运行 `dsh` 的终端执行 `pnpm --version`，确认可以找到该命令。兼容性检查使用 `pnpm@11.22.0`。若终端提示找不到 `pnpm`，请先安装 pnpm 或修正 `PATH`。

在文件所在目录执行 `dsh plugin --profile desktop add (Resolve-Path .\dsh-ensp-fusion-1.1.10.tgz).Path --ignore-scripts`，将 `desktop` 换成实际 profile。使用绝对路径可以避免 pnpm 从 profile 目录查找文件。保留原压缩包，以便将来重新安装本地依赖。

也可从 npm 按包名安装。先用 `npm view dsh-ensp-fusion@1.1.10 version --prefer-online` 确认注册表已提供 `1.1.10`，再执行 `dsh plugin --profile desktop add dsh-ensp-fusion@1.1.10 --ignore-scripts`。若镜像仍只有 1.1.9，使用上面的本地文件安装方式。

pnpm 安装时可能报告缺少 `@deepseek-ai/dsh-tools` 和 `@deepseek-ai/schemastery`。这两项由宿主在加载时提供。可从源码目录运行 `npm run check:dsh -- --plugin-root "<插件实际安装目录>"`，查看报告中的 `peers` 和 `runtime`。若宿主仍提示版本不兼容，请核对上述版本清单和安装路径，避免手动往 profile 里补装另一套 SDK。独立 CLI 或 MCP 仍需正常安装 npm 依赖。

从 1.1.9 起，在 DSH 内切换项目后，插件按调用开始时的活动工作区解析相对路径。宿主提供工作目录服务时，目录必须位于本机且为绝对路径。遇到远程会话或无效目录提示，先切换回正确的本地项目，再执行写入。`ensp_logexport` 可用 `call_id` 精确定位原生调用或 PTC 子调用，宿主提前拒绝的调用可能没有 `operation_id`。

仅在直接链接源码时才合并下列 `link:` 示例，使用 npm 版本或压缩包安装时保留包管理器生成的依赖声明。

```json
{
  "dependencies": {
    "dsh-ensp-fusion": "link:C:/tools/dsh-ensp-fusion"
  },
  "dsh": {
    "profile": {
      "bundles": ["dsh-ensp-fusion"]
    }
  }
}
```

用宿主实际采用的包管理流程解析link依赖，再重新加载或重启。不同包管理器的link协议支持不能混用。仓库没有一个适用所有DSH安装的profile绝对路径，不应覆盖猜测的位置。宿主需要tools、skills、systemPrompt注入服务。

### 安装目录与运行路径

本地目录或压缩包安装应先在独立临时目录完整解包，确认 `index.js`、所有导出、CLI 入口和 `cordis.patch.yml` 均存在且非空，再提升为正式目录并切换依赖。npm 包含一层 `package/` 根目录；不要把它多嵌套一层，也不要清空运行进程仍引用的旧目录。完整源码的 `npm run test:package` 会逐文件比较实际解包大小与源码 SHA256，并校验所有声明入口；目标副本另执行 `npm run check:dsh -- --plugin-root <实际目录>`。

**DSH rc.3 中，同名插件从本地 link 切到 GitHub、或实际安装目录变化后，需要正常退出并完整重启宿主。** Node 模块解析会保留已解析的真实目录；插件开关、保存依赖或更新详情页都不能证明路由已切换。先保存会话，保留旧目录至重启完成，随后只读调用 `ensp_status`，比较 `build.root` 与目标安装目录、`build.fingerprint` 与该副本，并记录 `loadedAt` 及本次 `observedAt`。M2.1 安装核验默认要求五分钟内观测；缺失或陈旧时间不能证明运行通过。若尚未一致，应保留旧副本和备份，继续排查，不能仅以版本相同判定升级成功。完整候选与回退流程见 [M2.1 说明](M2.1-IMPLEMENTATION.zh-CN.md)。

2026-11-14 本机一次旧路径 `index.js` 缺失已恢复，并以运行中工具回读确认切到 GitHub 安装副本，见 [1.1.3 后续部署核验](releases/1.1.3.zh-CN.md#后续部署核验)。这不改变设备业务验收结论。

cordis.patch.yml中的插件name为dsh-ensp-fusion，id为ensp-fusion。配置示例：

```yaml
- insert:
    - id: ensp-fusion
      name: dsh-ensp-fusion
      config:
        pythonExecutable: C:/path/to/python.exe
        docsPythonExecutable: C:/path/to/python.exe
        mode: job
        timeoutMs: 180000
        restrictToWorkspace: true
```

base.js还定义enspExecutable（默认C:/Program Files/Huawei/eNSP/eNSP_Client.exe）、registerSkill、injectPrompt等。插件字段不等于MCP命令行参数。DSH工作区来自宿主会话，应确认指向实验目录。旧插件有同名工具，同一profile应避免与融合版同时启用。

## 5. CLI和离线任务

从源码目录执行，输出路径必须是新的：

```powershell
node bin/ensp-fusion.mjs tools
node bin/ensp-fusion.mjs scenarios ospf
node bin/ensp-fusion.mjs call ensp_build examples/build-router-pair.json $Workspace
node bin/dsh-ensp-lab.mjs generate --plan examples/lab-plan.json --out "$Workspace/generated-plan"
node bin/dsh-ensp-lab.mjs diagram --topology "$Workspace/router-pair.topo" --out "$Workspace/router-pair.mmd"
```

call的参数JSON相对shell当前目录读取；末尾workspace控制工具内部相对路径，因此示例从源码读取、输出进入实验目录。生成router-pair.topo不启动设备。已有文件会拒绝覆盖，应选新路径，不为通过命令删除现有实验。

generate中的topology相对计划文件解析，只接受严格JSON模板及简单变量，不是YAML/Jinja执行器；只复制topo，不打包外部磁盘。配置生成计划和只读验收计划不能混用。完整参数见bin/dsh-ensp-lab.mjs --help。

### 修正已有拓扑的标签覆盖

在 DSH 中可以说“检查 campus.topo 的标签遮挡，预览调整并另存为 campus.labels.topo”。绘图技能使用 `ensp_topo`。表中每行都是一次调用的参数，路径相对于实验工作区。

| 步骤 | 工具参数 |
| --- | --- |
| 检查原图 | `{"action":"layout-inspect","topology_path":"campus.topo"}` |
| 预览移动提议 | `{"action":"layout-preview","topology_path":"campus.topo"}` |
| 写出副本 | `{"action":"layout-apply","topology_path":"campus.topo","out_path":"campus.labels.topo"}` |
| 回读副本 | `{"action":"layout-inspect","topology_path":"campus.labels.topo"}` |

前两步只读。写出副本时，输出文件必须是新的 `.topo` 文件。示例把副本放在原图旁，保留与设备资产目录的相对位置。用回读的 `layout.before.count` 对照预览的 `layout.after.count`，再比较原图和副本的 `layout.semanticHash`。若 `layout.unsupported` 有条目或 `layout.searchBudgetReached` 为真，请记录对应限制。

在 eNSP 中打开副本，核对工程名和缩放，查看全图与核心交换机等密集区域。重点检查设备名是否压住图标、连线是否穿过端口文字，以及边缘文字是否被裁切。离线报告始终返回 `nativeVisualVerified: false`，原生截图复核单独记录。[绘图技能](../skills/ensp-topology-drawing/SKILL.md)

## 6. 权限和实际设备

eNSP高权限而调用方低权限时，窗口消息可能被UIPI拒绝。侧车通过ShellExecuteW(runas)请求提权；默认UAC可能每个job都需确认，serve可减少重复启动。不要把关闭UAC作为安装前提。拒绝授权应作为失败处理。

GUI依赖已解锁的交互桌面。锁屏、断开的远程会话、模态窗口、用户移动鼠标、窗口缩放均可能阻断操作。先检查ensp_status；保留expect和鼠标保护；不并行争用同一窗口。超时先检查现场，尤其不能重复打开密码或保存窗口。bmclick返回posted只表示投递，不代表业务完成。

端口开放后还需确认VRP提示符及版本。防火墙冷启动可能较慢，首次登录可能强制改密；就绪探针不执行改密。配置时按工具new_password约定处理，之后使用新密码。设备语法受固件版本限制，以failure.index、回显和当前视图为依据修复，不能盲目重放全部配置。

## 7. 故障排查

| 现象 | 检查与处理 |
| --- | --- |
| ERR_MODULE_NOT_FOUND | 源码根目录按锁文件npm ci，检查peer依赖，不只复制入口 |
| ENOENT，打开旧 local-plugins 路径的 index.js 失败 | 检查实际目录是否为空或多嵌套 package/；从已验证包恢复完整副本。安装来源/真实目录变化时保留旧路径，正常退出并完整重启 DSH，核对运行中 build.root 与 fingerprint；不能直接归因于兼容性或包损坏 |
| DSH 更新后提示插件版本不兼容 | 先核对[兼容版本](releases/1.1.10.zh-CN.md)，`0.4.0-rc.2` 和 `0.4.1-alpha.1` 需安装 1.1.10。重载后核对版本、路径和构建指纹 |
| node找不到/版本不符 | 检查客户端PATH，必要时用node.exe绝对路径 |
| Python导入失败 | 用实际配置解释器执行-m pip和import测试 |
| 桥失败/1223 | 检查解释器、权限和是否拒绝UAC |
| another GUI operation is active | 等待事务并检查模态窗，不并行重放修改 |
| GUI_JOB_TIMEOUT/uncertain | 可能部分生效，先读取现场再恢复 |
| 无实例/旧截图 | 检查进程、最小化和桌面；恢复窗口可能占前台 |
| 无法自动开控制台 | 核对topology_path、保存的画布位置、缩放和可见范围；Server/Client查独立进程 |
| 端口开放但未就绪 | 区分启动中、authentication_required和错误凭据，不能一律重启 |
| CLI语法失败 | 看failure.index和设备视图，按固件修正；之前生效部分不自动回滚 |
| saved.ok=false | 区分实际失败与未确认，读startup及回显后决定重试 |
| 路径越界 | 校对工作区及相对路径，不优先关闭限制 |
| 输出已存在 | 检查现有产物或换新输出，不盲目覆盖 |
| 离线包测试安装失败 | 检查npm缓存及tar；缺缓存不等于插件逻辑错误 |
| 自检报告无法写入 | 默认写系统临时目录，可用ENSP_CHECK_OUTPUT指定，检查输出位置写权限 |
| 宿主找不到/重复工具 | 检查bundle、link解析、注入服务和旧插件，重新加载 |

## 8. 验收和交付

1. 源码：tools列出19项，npm test通过。
2. 分发：test:package验证临时打包、离线安装和CLI/MCP；不能证明设备启动。
3. 客户端：MCP初始化/工具列表或DSH实际调用成功。
4. 实机：专用实验验证就绪、配置、保存、协议与业务正反向断言。
5. 恢复：重开/重启后断言仍满足，才称恢复验收通过。

不能用上游或其他实验的结果替代当前部署验收。验收结果应在独立工作区留档，不将运行现场写入插件文档。

check:plugin在源码目录运行，报告默认写系统临时目录的dsh-ensp-fusion/plugin-check.json，可用ENSP_CHECK_OUTPUT指定。test:package使用离线安装，需已有npm缓存。分发前检查配置、截图和日志中的凭据并脱敏；不把实验设备数据加入插件安装包，保留来源许可证。

