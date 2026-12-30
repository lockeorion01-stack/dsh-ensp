# dsh-ensp · 华为 eNSP 实验自动化

用 DeepSeek Harness（DSH）、MCP 客户端或命令行生成 eNSP 拓扑，预览 VRP 配置，检查协议收敛并导出实验报告。可以先在没有安装 eNSP 的电脑上生成一份 OSPF 实验，再把工程带到 Windows 实验机运行。

**1.1.10 新增 DSH `0.4.0-rc.2` 支持和 `0.4.1-alpha.1` 实验性支持。** 如果升级到这两个宿主后 1.1.9 无法加载，请在原 profile 安装 1.1.10 并重载。原有九个宿主版本、19 个工具和 3 个技能均保留。[查看版本表和升级步骤](docs/releases/1.1.10.zh-CN.md)

[下载 1.1.10 安装包](https://github.com/lockeorion01-stack/dsh-ensp/releases/download/v1.1.10/dsh-ensp-fusion-1.1.10.tgz) · [GitHub 预发布版与 SHA256](https://github.com/lockeorion01-stack/dsh-ensp/releases/tag/v1.1.10) · [npm 版本列表](https://www.npmjs.com/package/dsh-ensp-fusion?activeTab=versions) · [快速开始](#快速开始) · [来源与许可](#来源与许可)

**只用 DSH**　下载上方压缩包，核对 SHA256，在插件管理中选择该文件。无需登录 npm，也无需单独安装 MCP 或 CLI。按包名安装前先确认注册表已提供 `1.1.10`，以免装到旧版。

- **准备实验**　50 份实验指导中，47 份可直接生成拓扑和地址配置骨架。使用离线 VRP 指令库查询命令，绘图技能可以检查标签重叠并保存可编辑副本。
- **执行和验证**　三个入口共用 19 个工具，DSH 还提供 3 个技能。下发前可预览变更，执行后可等待收敛、运行断言、建立工程配置检查点。
- **排查失败**　按操作 ID 导出脱敏记录，区分失败、错误、未执行和结果未确认的操作。见[失败取证](docs/M1-IMPLEMENTATION.zh-CN.md)与[取消和恢复](docs/M2-IMPLEMENTATION.zh-CN.md)。

配套的 [dsh-ensp-fusion-cases](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases) 提供园区网和 OSPF 单区域案例、配置清单和验收计划。

> **园区现场业务总验收仍为 FAIL**，冷 ARP 丢包、吞吐瓶颈及指定 S5700 固件的 TCP 隔离问题仍待解决。见[验收摘要](docs/TOTAL-ACCEPTANCE.zh-CN.md)和[已知问题](docs/KNOWN-ISSUES.zh-CN.md)。

## 能做什么

| 实验环节 | 提供的能力 |
| --- | --- |
| 准备环境 | 发现 eNSP 实例，检查解释器、桥接与控制台端口 |
| 构建实验 | 读取、修改或新建拓扑，搜索实验指导，生成配置计划和 Mermaid 源码 |
| 配置设备 | 离线查询 VRP 指令、Telnet 登录、只读探查、配置预览与下发、回显断言、保存确认 |
| 检查网络 | OSPF 邻居与路由等待、LLDP 双向链路比对、HTTP/DNS/FTP/TCP 探测 |
| 执行验收 | 按计划执行、保留失败与未执行项、登记清理动作、检查中断状态 |
| 交付证据 | 截图、Markdown/CSV/JSON 验收结果、带图文的 Word 报告 |

典型顺序为 **创建或读取拓扑 → 探查设备 → 查询本地指令 → 预览并下发配置 → 等待收敛 → 执行业务断言 → 保存证据**。

## 环境与兼容性

| 项目 | 环境要求与兼容范围 |
| --- | --- |
| Node.js | 本插件的 MCP、CLI 和源码回归要求 20 及以上。另装本表所列的 DSH CLI 时，宿主要求 24.x 中的 24.22.3 及以上版本，或 26.13.1 及以上版本 |
| DSH 插件 1.1.10 | 支持 `0.3.0-rc.1` 至 `rc.5`、`0.4.0-rc.1` 和 `0.4.0-rc.2`。实验性支持 `0.4.0-alpha.1` 至 `alpha.3` 和 `0.4.1-alpha.1`。未列出的版本不在兼容范围内 |
| Node 依赖 | 源码锁定 `@deepseek-ai/dsh-tools@0.4.0-rc.2` 和 `@deepseek-ai/schemastery@3.21.0`。DSH 使用宿主的 SDK，独立安装由 npm 解析 peer 依赖 |
| MCP / CLI | 独立运行，无需启动 DSH；仍需安装本包的 Node 依赖 |
| GUI 自动化 | Windows 交互桌面、eNSP、Python、pywin32、Pillow，以及匹配的权限 |
| Word 报告 | 文档解释器安装 python-docx |
| 设备运行 | 自行准备匹配的虚拟化环境、设备镜像与实验工作区 |

离线拓扑和计划功能无需 GUI 依赖。写 GB18030 拓扑使用 Python 标准库，CLI 可通过 `ENSP_PYTHON` 指定解释器。GUI 和文档依赖见 [requirements-windows.lock.txt](requirements-windows.lock.txt)，安装和排错见[部署手册](docs/DEPLOYMENT.zh-CN.md)。

## 快速开始

### 1. 安装 CLI 和 MCP 或获取源码

将 [1.1.10 压缩包](https://github.com/lockeorion01-stack/dsh-ensp/releases/download/v1.1.10/dsh-ensp-fusion-1.1.10.tgz) 放进新的工具目录，在该目录打开 PowerShell。按[部署手册](docs/DEPLOYMENT.zh-CN.md#2-npm源码部署与工作区)核对 SHA256。保留 `--prefix .`，让 npm 在当前目录安装，即使上级目录已有其他项目。最后一条命令会创建一个三设备 OSPF 实验，输出目录须尚不存在。

```powershell
npm install --prefix . --ignore-scripts .\dsh-ensp-fusion-1.1.10.tgz
npx --no-install ensp-fusion-mcp --version
npx --no-install ensp-fusion scenarios ospf
npx --no-install ensp-fusion-lab scenario --id ospf-single --out ./ospf-lab
```

版本检查应输出 `1.1.10`。首次安装需要从注册表获取依赖。若 `npm view dsh-ensp-fusion@1.1.10 version --prefer-online` 返回 `1.1.10`，可跳过下载，将第一条命令换成 `npm install --prefix . --ignore-scripts dsh-ensp-fusion@1.1.10`。

使用 DSH 时可直接跳到第 3 步。运行仓库示例或复现开发环境时，按以下步骤安装对应版本的源码。

```powershell
git clone --branch v1.1.10 https://github.com/lockeorion01-stack/dsh-ensp.git
Set-Location dsh-ensp
npm ci --ignore-scripts
node bin/dsh-ensp-mcp.mjs --version
node bin/ensp-fusion.mjs tools
```

MCP 版本应与所在目录的 `package.json` 一致，`tools` 应列出 19 项及其参数 schema。这两条检查命令不会启动 eNSP。

### 2. 生成第一个拓扑

从源码根目录执行，将实验输出放在独立目录：

```powershell
$Workspace = Join-Path $env:TEMP ('ensp-fusion-lab-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Workspace | Out-Null
node bin/ensp-fusion.mjs scenarios ospf
node bin/ensp-fusion.mjs call ensp_build examples/build-router-pair.json $Workspace
```

输出为 `$Workspace/router-pair.topo`，包含两台相连的 AR2220。构建器拒绝覆盖已有输出；生成拓扑不会启动设备。运行时需要 eNSP 和配套镜像。已有工程迁移时，应同时保留 `.topo` 与配套设备目录。

也可按场景生成独立实验目录（输出目录必须不存在）：

```powershell
$Lab = Join-Path $env:TEMP ('ensp-ospf-' + [guid]::NewGuid().ToString('N'))
node bin/dsh-ensp-lab.mjs scenario --id ospf-single --out $Lab
node bin/ensp-fusion.mjs call ensp_cli (Join-Path $Lab 'cli-plan.json') $Lab
```

生成拓扑、地址表、实验指导、逐设备配置骨架和文件清单；最后一条命令执行默认 `dry_run:true` 的配置预览。协议、VLAN 端口及安全策略需按指导补全。`ppp-hdlc`、`wlan-basic`、`wlan-roaming` 因 Router/AP6050 未适配而明确拒绝生成，详见[场景实验说明](docs/SCENARIO-LABS.zh-CN.md)。

### 3. 选择调用入口

**DSH 插件**　保存会话并备份配置。在插件管理中选择 [1.1.10 安装包](https://github.com/lockeorion01-stack/dsh-ensp/releases/download/v1.1.10/dsh-ensp-fusion-1.1.10.tgz)，或在下载目录用命令行安装。以下以 `desktop` 为例，请替换为实际使用的 profile。

使用独立 DSH CLI 安装插件时，先运行 `pnpm --version` 确认该命令可用。兼容性检查固定使用 `pnpm@11.22.0`。

```powershell
dsh plugin --profile desktop add (Resolve-Path .\dsh-ensp-fusion-1.1.10.tgz).Path --ignore-scripts
```

请保留原压缩包，以便 pnpm 重新安装本地依赖。绝对路径可避免 pnpm 从 profile 目录查找文件。若已确认注册表提供 1.1.10，也可改用 `dsh plugin --profile desktop add dsh-ensp-fusion@1.1.10 --ignore-scripts`。

首次接入请按[DSH 配置说明](docs/DEPLOYMENT.zh-CN.md#4-dsh接入)检查 bundle 是否启用。升级后重载插件，调用 `ensp_status`，核对 `build.version`、`build.root` 和 `build.fingerprint`。如果更换了安装目录，请保存会话并完整重启宿主。

**MCP 客户端**　以下示例使用源码入口。通过 npm 安装后，将第一个路径换成安装目录下的 `node_modules/dsh-ensp-fusion/bin/dsh-ensp-mcp.mjs` 的绝对路径。请提前创建实验目录。

```json
{
  "mcpServers": {
    "ensp-fusion": {
      "command": "node",
      "args": [
        "C:/tools/dsh-ensp-fusion/bin/dsh-ensp-mcp.mjs",
        "--workspace", "C:/labs/ensp"
      ]
    }
  }
}
```

MCP 使用 stdio。`--python` 可指定 GUI 桥和 GB18030 拓扑写入的解释器，`--docs-python` 可单独指定 Word 工具的解释器。Codex、Claude、Cursor 和 VS Code 的配置见[客户端接入](docs/MCP-CLIENTS.zh-CN.md)。

**CLI**：直接调用 `node bin/ensp-fusion.mjs call <工具名> <参数.json> [工作区]`。五个命令行入口如下：

| 入口 | 源码入口 | 用途 |
| --- | --- | --- |
| `ensp-fusion` | `bin/ensp-fusion.mjs` | 列举工具、搜索场景、调用统一工具 |
| `ensp-fusion-mcp` | `bin/dsh-ensp-mcp.mjs` | MCP stdio 服务 |
| `ensp-fusion-lab` | `bin/dsh-ensp-lab.mjs` | 配置计划生成、Mermaid 源码导出、显式只读验收 |
| `ensp-fusion-accept` | `bin/ensp-fusion-accept.mjs` | 验收编排、状态检查、受保护恢复及业务证据评估 |
| `ensp-fusion-doctor` | `bin/ensp-fusion-doctor.mjs` | 只读环境诊断 |

这些命令映射到源码 `bin/` 中的对应入口；直接从源码运行时使用 `node bin/<入口文件>`。各入口支持 `--help`。

## 离线查询 eNSP 指令

插件随包提供本地 VRP 知识库。DSH、MCP 和 CLI 均可通过 `ensp_ref` 按中文功能名、英文协议名或命令前缀查询。首批资料覆盖 S5700、S3700、AR2220 和 USG6000V 的常用主题，包括 VLAN、接口与路由、OSPF、DHCP、MSTP、VRRP、LLDP 及 USG 区域、策略和 NAT。

```json
{"action":"commands","query":"OSPF 单区域","model":"AR2220","firmware":"V200R003C00"}
```

CLI 可在源码目录运行 `node bin/ensp-fusion.mjs call ensp_ref examples/ref-ospf-commands.json`。查询仅读取随包分发的知识库，无需联网、Python 或运行中的 eNSP。

- `matches` 提供机型、起始视图、命令模板、只读核验命令和资料来源。按实验拓扑替换尖括号占位符，配置前使用 `ensp_cli dry_run:true` 预览。
- `evidence:historical` 表示对应机型和完整固件上的历史命令记录。`evidence:reference` 表示需要结合设备帮助和只读回显核对的语法参考。
- `not_found`、`model_mismatch` 和 `firmware_mismatch` 表示没有能用于本次查询的条目。`firmware_status` 表示固件识别情况，可由 `display version` 补充实际固件。配置完成后按实验计划验证协议状态和业务流量。

提供 `path` 时，`ensp_ref` 仍可将题目、课件或文本转换成带缓存的纯文本。

## 实战案例与关联仓库

本仓库维护插件源码、DSH/MCP/CLI 入口、工具实现、安装部署和版本说明。配套案例提供实战过程、工具调用示例和可供修改的 JSON 计划，可将案例文件放在独立工作区运行。 [dsh-ensp-fusion-cases](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases)

| 案例与入口 | 适合学习的内容 | 配套文件 |
| --- | --- | --- |
| [OSPF 单区域：场景蓝图](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases/blob/main/docs/02-场景蓝图-OSPF单区域.md) | 从三台 AR2220 的场景蓝图出发，生成拓扑与地址配置，预览并补全协议配置，执行断言、验收和报告取证 | [OSPF 验收计划](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases/blob/main/examples/plan-ospf-single.json) |
| [恒睿园区网：综合实战](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases/blob/main/docs/01-园区网实战-恒睿园区网.md) | 多设备实验组织、MSTP 域统一、双出口 HRP、财务域路由及验收取证 | [园区验收计划](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases/blob/main/examples/plan-hengrui-accept.json) / [批量 MSTP 配置](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases/blob/main/examples/batch-mstp-13.json) |

建议按以下顺序使用：

1. 按本仓库的[环境与兼容性](#环境与兼容性)、[快速开始](#快速开始)及[部署手册](docs/DEPLOYMENT.zh-CN.md)完成安装，并通过 `ensp_status` 确认当前会话实际加载的插件版本。
2. 首次实践从 OSPF 案例开始，熟悉“蓝图 → 拓扑 → 配置预览 → 下发 → 收敛 → 验收 → 取证”；需要综合方案时，再参考园区案例。[场景实验说明](docs/SCENARIO-LABS.zh-CN.md)说明了自动生成的配置范围和需要补全的协议配置。
3. 在线阅读案例，或使用 `git clone https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases.git` 单独获取[示例文件](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases/tree/main/examples)。按实际环境核对拓扑路径、设备名、接口、控制台端口和断言条件，先执行 `dry_run:true` 预览，再显式下发配置。

**路径与断言**：案例仓库的 `examples/` 提供 JSON 计划，未附带案例中引用的 `.topo`、设备运行目录和现场产物；拓扑需先生成或自行准备。`ensp_labtest` 默认将计划内的 `topology_path` 相对计划文件所在目录解析：例如 `plan-ospf-single.json` 的默认值为 `ospf-single.topo`，应将两者放在同一目录，或将 `topology_path` 修改为实际的相对路径。计划中显式设置 `topology_base:"workspace"` 时才相对工具工作区解析。批量配置清单也需复核 `expect` 与命令的对应关系；验收判据见[统一验收说明](docs/ACCEPTANCE-RUNNER.zh-CN.md)。

案例记录的是对应实验的环境与过程，不代表所有设备、固件或业务已通过验收；本项目当前状态仍以[验收摘要](docs/TOTAL-ACCEPTANCE.zh-CN.md)和[已知问题](docs/KNOWN-ISSUES.zh-CN.md)为准。

## 19 个统一工具

| 工具 | 作用 | 使用要点 |
| --- | --- | --- |
| `ensp_status` | 实例发现、桥接检查、拓扑和控制台探测 | 端口开放后仍需确认设备就绪 |
| `ensp_topo` | 读取拓扑、调整设备属性、检查和预览标签遮挡 | `layout-apply` 写入新的 `.topo` 副本，随后回读并在 eNSP 核对图面 |
| `ensp_build` | 按设备/链路或 scenario_id 生成新拓扑 | 场景模式返回地址配置预览计划；拒绝覆盖，不启动设备 |
| `ensp_scenarios` | 搜索和读取 50 个实验指导、蓝图与地址表 | 47 个蓝图可生成，其余明确标注原因；配置需按固件补全 |
| `ensp_inspect` | 采集版本、配置、接口、路由和 LLDP | 配置前只读探查，保留逐命令证据 |
| `ensp_cli` | 认证、预览、配置下发、断言、保存与显式恢复 | 失败时可能已有部分配置生效 |
| `ensp_wait` | 等待指定回显、OSPF Full 邻居或 OSPF 路由 | 使用明确条件和超时 |
| `ensp_labtest` | 执行只读验收计划，输出多格式结果 | 用 `expect` 定义通过条件 |
| `ensp_services` | HTTP 内容、DNS、匿名 FTP 下载校验和 TCP 探测 | 从宿主机发起，需另验 eNSP 终端路径 |
| `ensp_lldp` | 对比预期链路与双向 LLDP 证据 | 默认五分钟新鲜度；缺证据为 INCONCLUSIVE |
| `ensp_diagnose` | 离线错误分类、丢包分析和只读探测建议 | UNKNOWN 需要继续取证 |
| `ensp_gui` | 批量窗口操作、启动/停止与设备就绪检测 | 需要可交互桌面和正确权限 |
| `ensp_shot` | 截取主窗口、设备窗口或屏幕 | 截图作为证据，业务另行断言 |
| `ensp_capture` | 批量开窗、只读回显与截图取证 | 按只读命令计划执行 |
| `ensp_ref` | 离线查询 VRP 指令、提取参考文档文本 | 用 `action:commands` 查指令，用 `path` 转纯文本 |
| `ensp_doc` | 生成带图文或基于模板的 Word 报告 | 需要 Python 文档依赖 |
| `ensp_project` | 核对工程配置内容、创建检查点和对比磁盘资产 | 检查点不含 VM 磁盘；不证明重开加载 |
| `ensp_console_diagnose` | 单次控制台探测、按 UUID 关联串口与同步日志 | 只读诊断，不自动重启、不把 `#` 当 VRP |
| `ensp_logexport` | 从 JSONL/连续 Zstandard 会话生成脱敏副本，可按 operation_id 或 call_id 精确导出完整错误 | 原日志不改写，两种筛选互斥；Zstandard 需 Node 22.15+ |

通用构建器支持 **12 种型号**：S5700、S3700、AR2220、AR2240、AR1220、USG5500、USG6000V、AC6005、PC、Client、Server、Cloud。设备名使用 ASCII 标识符。Client/Server 支持原生 Ethernet 及 IPv4/DNS 启动参数；应用服务目录和启动状态需单独恢复、检查。

## 验证结果与已知限制

**1.1.10** 的兼容性检查覆盖 11 个 DSH 版本。`0.4.0-rc.1`、`0.4.0-rc.2` 和 `0.4.1-alpha.1` 还会用真实工具注册表和内存驱动检查 PTC 子调用。详见[版本说明](docs/releases/1.1.10.zh-CN.md)。

[全项目评估与修改记录](docs/PROJECT-REVIEW-20261226.zh-CN.md)列出了批量预览、验收恢复、拓扑写入和文档输出的保护。从 1.1.9 起，`dry_run` 要放在整批参数的最外层，`ensp_doc` 默认保留所有截图，`ensp_ref` 覆盖旧文本前需要显式许可。

从 npm 公开版 [1.1.9](docs/releases/1.1.9.zh-CN.md) 和 DSH `0.4.0-rc.1` 出发，分别升级到两个新增宿主和 1.1.10。两次升级都只加载一个插件实例，保留了 bundle 列表和 `cordis.patch.yml` 内的自定义超时值。**请勿把自定义配置写进 `cordis.yml`**，DSH 会重新生成它。详见[升级前的配置检查](docs/DEPLOYMENT.zh-CN.md#4-dsh接入)。

下表列出 1.1.10 的软件测试与历次现场验收结果。

| 层次 | 结果 | 已覆盖范围 |
| --- | --- | --- |
| 软件回归 | PASS | Windows 上 Node 22.24.0 和 24.24.0 各通过 440 项测试，Node 20.20.2 通过 438 项，因缺少 Zstandard 接口跳过 2 项。三个版本各通过 24 项 MCP 冒烟 |
| 分发检查 | PASS | 逐文件核对 1.1.10 安装包，验证全部 147 个文件、15 个入口、锁文件安装、普通用户安装和上级目录隔离 |
| DSH 宿主服务与 CLI | 隔离检查 PASS | `0.3.0-rc.1` 至 `rc.5` 和 `0.4.0-alpha.1` 至 `alpha.3` 各 21 项。`0.4.0-rc.1`、`0.4.0-rc.2` 和 `0.4.1-alpha.1` 各 26 项。另用 `0.4.0-rc.1` 的桌面宿主通过 26 项 |
| 拓扑绘图 | 样本已复核 | 21 台设备、29 条链路的估算冲突从 172 处降至 0 处，副本回读语义哈希一致。已在 eNSP 打开副本并复核当次视口截图 |
| 三台 USG 配置持久化 | PASS | 真实 VRP 控制台、版本及配置回读；设备保存、工程关闭并同路径重开后，选定关键项 39/39/23 全部匹配 |
| 72h 诊断采集 | **未完成 / 非验收** | 2026-11-22 主运行于 13h30m 后因 FW-01 console 连接超时触发保护性中断；覆盖率 18.75%，slot 806 有一条与人工 console 操作时间重合的无效样本。加固后 3 分钟 smoke 完成；30 分钟短跑约 236 秒时由用户要求停止。正式 72h 未启动。详见 [`项目基底`](docs/PROJECT-FOUNDATION.zh-CN.md) |
| 桌面安装与运行会话同步 | 历史核验 | 2026-11-14 的[部署核验](docs/releases/1.1.3.zh-CN.md#后续部署核验)仅对应当时构建。本次会话加载的版本请用 `ensp_status` 核对 |
| 园区业务总验收 | **FAIL** | 冷 ARP、端到端吞吐及指定固件 TCP 隔离仍有失败 |

宿主验证在独立进程调用已安装 DSH 的真实服务，不修改用户 profile，也不覆盖完整桌面模型会话。三台 USG 的配置持久化通过不能证明数据面、HRP 接管时限、吞吐或长时间稳定性通过。

本轮财务墙从原生导出的 `fwcw.cfg` 成功加载；源码修复了尾随 sysinfo ZIP 和自定义 `.cfg` 引起的检查假阴性。磁盘资产检查仍不能单独证明设备已加载配置，现场结论以关闭重开后的控制台回读为依据，详见[本轮验收记录](docs/USG-REOPEN-ACCEPTANCE-20261114.zh-CN.md)。

历史业务证据包括原生 HTTP/DNS/FTP、四台 Server 修复副本，以及两轮 0.5/2/8 Mbps、1/8/32 UDP 流的 USG 转发样本。入口/出口样本零丢包，外侧终端约 1.94 Mbps 的瓶颈尚未定位；这些样本不能推断最大吞吐或 TCP 并发。历史结果与未完成项见[验收摘要](docs/TOTAL-ACCEPTANCE.zh-CN.md)及 [1.1.2 说明](docs/releases/1.1.2.zh-CN.md)。

部署前还需了解：

- GUI 依赖解锁的 Windows 桌面；锁屏、模态窗、权限或窗口缩放可能中断操作。
- 配置执行失败后不会自动回滚已生效命令。先检查部分结果，再按[变更管理](docs/CHANGE-MANAGEMENT.zh-CN.md)与[恢复流程](docs/ACCEPTANCE-RUNNER.zh-CN.md)处理。
- 通用构建器的型号支持代表拓扑生成能力；AP/STA 通用构建、全部固件组合、24/72 小时稳定性与 200 Mbps 负载尚未完成验收。
- 包内不分发设备镜像、虚拟磁盘、凭据或原始现场数据。截图、历史日志和未知 CLI 语法仍需人工核查敏感内容。

## 开发与验证

在完整源码根目录执行：

```powershell
npm test
npm run check:plugin
npm run check:dsh:matrix
npm run test:package
npm run check:release
git diff --check
```

修改 DSH 依赖或注册契约时，在目标宿主环境额外执行：

```powershell
npm run check:dsh
# 非默认安装位置：
npm run check:dsh -- --app "C:/path/to/DeepSeek Harness.exe"
```

`check:dsh:matrix` 分别加载 11 组固定版本的 DSH 服务包。用 Node 24.24.0 运行 `npm run check:dsh:matrix -- --cli`，还会通过这 11 版官方 DSH CLI 分别安装压缩包、检查自动启用和配置合并，再从临时 profile 执行宿主检查。`test:package` 验证空目录安装、父目录隔离和锁文件安装。首次运行需要访问 npm，缓存完整时可使用 `--offline`。`check:dsh` 另需目标 DSH 桌面版。详见[开发与贡献](CONTRIBUTING.md)。

## 项目结构

| 目录或文件 | 职责 |
| --- | --- |
| `index.js`、`base.js` | DSH 入口、配置和基础工具注册 |
| `lib/` | 设备会话、GUI 桥、融合工具、验收与恢复 |
| `mcp/`、`bin/` | MCP 适配和命令行入口 |
| `skills/`、`locale/` | 宿主指导和本地化 |
| `upstream/` | 复用来源代码与许可证 |
| `examples/`、`test/`、`scripts/` | 示例、自动化测试和维护检查 |
| `docs/` | 部署、设计、验收及版本说明 |

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [配套实战案例集](https://github.com/lockeorion01-stack/dsh-ensp-fusion-cases) | 独立案例仓库：园区网实战、OSPF 场景蓝图、配置清单及验收计划；使用顺序见[实战案例与关联仓库](#实战案例与关联仓库) |
| [1.1.10 更新说明](docs/releases/1.1.10.zh-CN.md) / [上一版 1.1.9](docs/releases/1.1.9.zh-CN.md) / [更新日志](CHANGELOG.md) | DSH 兼容版本、安装方式、升级回退与验证范围 |
| [部署手册](docs/DEPLOYMENT.zh-CN.md) | DSH/MCP/CLI 接入、依赖与排错 |
| [场景实验准备](docs/SCENARIO-LABS.zh-CN.md) | 50 场景、47 蓝图生成、地址配置与当前限制 |
| [统一验收](docs/ACCEPTANCE-RUNNER.zh-CN.md) / [变更管理](docs/CHANGE-MANAGEMENT.zh-CN.md) | 计划、断言、日志和恢复 |
| [验收摘要](docs/TOTAL-ACCEPTANCE.zh-CN.md) / [已知问题](docs/KNOWN-ISSUES.zh-CN.md) | 成功范围、失败项和未测项 |
| [项目基底](docs/PROJECT-FOUNDATION.zh-CN.md) | 项目定位、运行架构、已验证基线、数据语义、操作流程与成熟度路线 |
| [可靠性修复](docs/RELIABILITY-HARDENING.zh-CN.md) / [模块实现记录](docs/REMAINING-MODULES.zh-CN.md) | 实现与验证过程 |
| [项目对比](docs/GRBJ-COMPARISON.zh-CN.md) / [源码分析](docs/ANALYSIS.zh-CN.md) | 来源分析和能力补齐 |
| [GitHub 发布指南](docs/GITHUB-RELEASE.zh-CN.md) | 提交检查、推送和分发边界 |

## 来源与许可

### 上游项目与作者署名

本项目包含上游代码复用与修改，来源如下：

| 来源 | 作者或来源标识 | 复用与衍生内容 | 保留的许可 |
| --- | --- | --- | --- |
| [dsh-ensp](https://github.com/lizi600jin/dsh-ensp) | lizi600jin | 拓扑构建、解析及实验场景模块，通过适配层接入融合版 | [GPL-3.0-or-later](upstream/lizi600jin/LICENSE) |
| [dsh-ensp](https://github.com/YunoSeng/dsh-ensp) | YunoSeng | 经 ENSPLB 增强实现接入的基础 GUI、控制台、拓扑编辑与文档流程 | [MIT 原始声明](LICENSE-MIT) |
| ENSPLB 增强实现 | 详见来源记录 | 设备会话、错误处理、保存确认、就绪检测与只读验收等增强 | 随来源保留相关声明 |

融合版在上述实现上增加统一工具注册与 DSH/MCP/CLI 适配，并扩展诊断、LLDP 链路核对、业务探测、工程检查点、脱敏日志导出及验收恢复流程。来源与修改说明见 [NOTICE.md](NOTICE.md)及[源码融合设计](docs/ANALYSIS.zh-CN.md)。这些扩展不改变上游代码的作者归属。

### 开源协议与再分发

本项目整体采用 **[GPL-3.0-or-later](LICENSE)**，即 GNU GPL 第 3 版或其后续版本。遵循 lizi600jin/dsh-ensp 的来源署名要求，修改或再次分发本项目时应：

1. 保留原有版权、许可及无担保声明，随附完整 `LICENSE`，并保留上游许可证与适用的 MIT 声明。
2. 在源码及随附文档中保留原项目名称 **dsh-ensp**、作者 **lizi600jin** 及仓库地址 **[https://github.com/lizi600jin/dsh-ensp](https://github.com/lizi600jin/dsh-ensp)**；同时保留其他来源的署名与许可。
3. 对外分发基于本项目形成的衍生作品时，遵循 **GPL-3.0-or-later**，并按 GPL 的适用条款向接收者提供对应源码或获取方式。
4. 对修改过的文件作出明确的修改说明并记录相关日期，保留来源与变更记录。

仅自行运行或作不对外分发的私人修改，不触发向他人提供源码的分发义务。以上为项目许可说明，具体权利与义务以 [LICENSE](LICENSE) 全文为准。保留原 MIT 声明用于记录对应代码的原始授权，不表示融合版整体改用 MIT，也不免除 GPL 对衍生作品的适用要求。

### 致谢

感谢 **lizi600jin**、**YunoSeng** 及 ENSPLB 增强实现的贡献者。本项目不包含华为 eNSP 本体、设备镜像或虚拟磁盘；相关软件与素材由使用者自行准备，并遵守各自许可。
