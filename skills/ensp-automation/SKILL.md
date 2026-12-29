---
name: ensp-automation
description: 用 dsh-ensp 插件操作华为 eNSP：后台批量 GUI 驱动、telnet 下发命令、.topo 文件读写、实验截图与两份交付文档。需要打开拓扑、启动设备、改设备名/IP、跑命令、验证连通性、出实验报告时使用。含实测过的坐标、端口、坑与自愈流程。
---

# eNSP 实验自动化手册（实测版）

调用结果必须严格检查 `ok === true`，并保留失败项、跳过项及 `execution`。可从 `dsh-ensp-fusion/result` 导入 `assertOperationSucceeded` 检查工具业务结果；DSH 宿主的错误信封应先按宿主契约处理。禁止吞异常后返回空字符串、将“未抛错”计为成功。GUI 投递成功、设备配置成功、保存/重开成功和业务通过分别验收。`ensp_lldp` 的 DIFFERENT/INCONCLUSIVE 会聚合为失败/证据不足；完整用法见 docs/M1-IMPLEMENTATION.zh-CN.md。

本手册提供通用操作建议；设备与环境兼容性需要部署者验证。

## 0. 开工顺序（别跳）

1. `ensp_status`：看有没有已打开的 eNSP、本机装了几个版本、桥是否可用（`bridge.elevated` 必须是 true）。
   - 有正在运行的实例 → 直接接管，别重开。
   - 没运行 → 问用户是否要用某个版本（多个版本必须问）。
2. **配置前查内置知识库**。向 `ensp_ref` 传 `{"action":"commands","query":"OSPF 单区域","model":"AR2220","firmware":"V200R003C00"}`。按主题逐项查询，型号和完整固件版本可从 `display version` 取得。按起始视图填入拓扑参数，先用 `ensp_cli dry_run:true` 预览。条目缺失、固件未核实或设备报错时，查看对应视图的交互式 `?` 和只读回显。仍无法确认时说明缺少哪项命令依据。`reference/commands.md` 可供人工查阅历史案例和报错处理。
3. 需要真实点击（启动设备、拖设备）时先提醒用户"将短暂接管鼠标，结束后还原"。Windows 锁屏或安全桌面会阻断输入；不得绕过，先完成独立工作，等待桌面恢复。
4. 要截图时先问用户：**是否关闭显示调试信息**（`undo debugging all`、`undo terminal monitor`），否则回显里会混入调试日志。
5. 需要改名时问用户：按重要程度编号（SW1/SW2、AR1/AR2、FW1）；用户给了规则以用户为准。
6. **收尾必须保存配置**（见 3.5）：用户没说"不用保存"，就要每台配过的设备都落盘。

> **无人值守时遵循已有授权**：没有答复不代表同意改名、关闭调试、保存或关闭当前工程。
> 继续已授权的只读检查和离线准备；依赖缺失授权的动作保持未执行。子代理不能扩大原任务范围。

## 0.4 参考文档可能本身就是错的

题目 .docx、课件 .pptx 只能当**线索**，不能当真理。它们的常见错误：命令少了关键字、
视图写错（接口视图里的 system-view 命令）、显示命令名过时、地址规划与拓扑图不一致、
甚至把别的题目的配置抄了进来。

按影响分两档处理：

- **小错（可以在一次试跑内纠正）**：命令报 `Unrecognized` / `Wrong parameter` / `Incomplete`，
  或显示命令查不到。→ 用 `display ?` / `xxx ?` 探一下正确写法，改用设备接受的命令**继续做完**，
  并在交付文档的备注里记一句「参考文档 X 处写法有误，实际用 Y」。
- **大错（会改变结论或没法判断对错）**：拓扑/地址规划自相矛盾、关键步骤缺失、
  安全策略方向与题意相反、题目要求与设备能力不符。→ **停下来告诉用户**，说明哪一处冲突、
  你打算怎么改，等确认再动；不要自己编一套方案硬做。

交付时随手加一节「参考文档与实现不一致的地方」，把上面两类都列出来——这比默默绕过有价值。

使用 `ensp_ref` 的 `path` 参数把题目或课件转为带缓存的 `.txt`，再检索文本中的关键词。

## 0.5 效率铁律（比任何技巧都重要）

工具本身只要几百毫秒，**真正的成本是回合数**：每一步都要等模型重新想一遍（实测一步 20–40 s），
所以「一步只发一个工具调用」会让整场实验的时间随步数线性膨胀。实测一条完整实验只要 7% 的时间在工具上，
其余 90%+ 是逐回合的等待——**步数减半，总时长就减半**。

1. 文件读取等独立操作可并行；同一 GUI 的操作和有依赖的设备配置必须顺序执行。
2. **多设备一次下发**：
   ```json
   ensp_cli {"topology_path":"…topo",
             "devices":[{"device":"FW","commands":[…],"credential_file":"credentials.local.json","credential_ref":"FW"},
                        {"device":"AR","commands":[…]},
                        {"device":"SW","commands":[…]}]}
   ```
   设备按顺序执行；默认首个失败后跳过后续设备。需要继续时显式传 `continue_on_error:true`。
3. **截图成批**：`ensp_shot {"shots":[{out…},{out…,"target":"screen"}]}` 一次调用截多张；
   要截命令行时，把同一台设备的 2–4 条 `display` 串进一次 `ensp_cli echo_to_window`，一张图顶几张。
4. **少读图**：核对以文本为准（`output_file` 落盘 + 检索），截图只在最后抽查 2–3 张确认排版；
   逐张 `read_image` 是纯浪费回合。
5. **一次问完**：需要用户拍板的事（口令、是否改名、是否关调试信息）合并成一次提问，别分三次。
6. **先想好再动手**：一个阶段（打开拓扑→配置→验证→截图→出文档）内的动作应该能在 3–6 步内发完；
   如果发现自己在「配一条→看一眼→再配一条」，立刻改成批量。

## 1. 通道选择（从快到慢）

| 需求 | 用什么 | 说明 |
| --- | --- | --- |
| 查设备配置指令 | `ensp_ref action=commands` | 离线返回起始视图、命令模板、只读核验和适用范围 |
| 读题目 docx / 课件 pptx | `ensp_ref` | 一次转成 .txt，之后用检索工具查，不要反复解析 Office |
| 看拓扑结构/设备名/端口/IP | `ensp_topo action=list` | 纯文件解析，零延迟 |
| 改设备名、改 PC IP、分配端口 | `ensp_topo action=rename/set-ip/set-ports` | 生成新 .topo，不动 GUI |
| 跑配置/取回显/保存 | `ensp_cli`（telnet） | 单条命令几十毫秒；改配置会自动 `save` |
| 启动/停止设备、开设备窗口 | `ensp_gui`（start_all / open_console） | 必须走 GUI |
| 交付截图（开窗+打字+截图+关窗一条龙） | `ensp_capture` | 一次调用出多张，最省回合 |
| 交付截图（单张 / 特殊裁切） | `ensp_shot` / `ensp_cli echo_to_window` | 窗口 DC 截图，不抢焦点 |

一次 GUI 动作要几百毫秒，一条 telnet 命令只要几十毫秒——**能用 telnet 就别点窗口**。


## 2. GUI 驱动要点

### 批量执行
`ensp_gui` 的 `steps` 数组在一次提权进程里跑完：启动成本约 0.3 s，之后每步 1–70 ms。把一整套点击写进一次调用，不要一步一次调用。

### 常用 steps
```json
{"op":"start_all"}                                  // 默认受保护 Ctrl+Alt+A，核对端口及 VRP 就绪
{"op":"stop_all"}                                   // 点停止 + 等端口全部关闭
{"op":"open_console","device":"SW1"}                // 需要 topology_path；内部走双击图标
{"op":"close_console","device":"SW1"}               // 截完图把设备窗口收掉，保持桌面干净
{"op":"shot","ensp":true,"out":"shots/1.png"}        // 主窗口截图（也可 hwnd/title）
{"op":"postclick","hwnd":123456,"x":100,"y":200}    // 消息投递点击：不动鼠标
{"op":"click","x":900,"y":400,"restore":true,"expect":"ensp"}   // 真实点击：先抬升窗口再点，结束后还原指针
{"op":"safetype","title":"SW1","text":"display vlan\r"}         // 真实键盘打字，窗口不是前台就拒绝
{"op":"activate","ensp":true}                       // 真正把 eNSP 激活到前台
{"op":"raise","ensp":true}                          // 只把窗口抬到最上层，不抢焦点
{"op":"show","title":"SW1"}                         // ⚠ 对设备窗口无效，见下
{"op":"texts","hwnd":123456,"depth":3}              // 读对话框上的文字（WM_GETTEXT）
```

### 启动设备（防火墙很慢，别用 sleep 盲等）

- `start_all` 默认使用受保护的 Ctrl+Alt+A；`method:"toolbar"` 才全选后点击工具栏。启动/停止控制每次只投递一次，端口超时不自动重放。检查 attempts、retrySuppressed 和 readiness，再基于当前状态制定新计划。
- 防火墙（USG6000V）是整台虚拟机，启动常要几分钟。**不要写 `Start-Sleep 90` 这种**：
  要么先配不依赖它的设备，要么一次等到位：
  `{"op":"wait_ports","ports":[2000],"timeout_ms":300000}`（返回等了多久、哪些端口开了）。
- **端口占用先确认身份**：端口开放只证明 TCP 可连接，不代表设备或 VRP 就绪。先关联工程 UUID、端口、PID/创建时间和串口日志；不得把占用者直接当作僵尸进程。free_ports 会终止进程，不作为就绪失败的默认恢复动作。

### 切换拓扑（从 A 拓扑换到 B 拓扑）

切换前核对当前工程和进程身份，按用户明确意图保存/关闭；已有未确认动作先只读取证。使用 close_project 检查当前保存框及明确 save 策略，不能默认 kill 全部 eNSP 进程。

open/explore/spawn 只确认投递。新工程是否加载，需要当前窗口、工程身份和设备证据独立核验；ensp_topo action=list 读取磁盘文件，不能证明 GUI 已加载该文件。核验后才可对指定拓扑运行 start_all。

### 点击策略
- 状态栏、工具栏、菜单在**非客户区**，消息投递无效，只能真实点击（`click` 带 `restore:true`）。
- 画布、设备图标、对话框按钮优先试 `postclick`（不动鼠标、不抢焦点）。
- 真机实测：画布上双击打开设备窗口目前只有真实点击可靠；`postclick` 双击不触发。
- **真实点击一定要带 `expect`**（`"ensp"`/窗口标题/句柄）。实测用户很可能开着别的全屏窗口（浏览器/IDE）盖住 eNSP：这种时候裸点击会打到别人的窗口里。带 `expect` 时桥会先用"置顶再取消置顶"把 eNSP 抬上来，然后确认该坐标真的属于 eNSP 才按下，否则报 `refusing to click ...`。`ensp_rel` 坐标自动带 `expect:"ensp"`。
- 抬升窗口用 `raise`/`activate`；`activate` 依次试 `SwitchToThisWindow` → `SetForegroundWindow` → `raise` → 点标题栏。**打字/快捷键前必须先 `activate`**，否则 Ctrl+A 会打到用户当前窗口里。

### 遮挡、前台与输入：到底什么时候必须置顶

用户最在意的体验是"别在我屏幕前面乱弹窗口"。先看清每条通道对"窗口被盖住"的敏感度：

| 动作 | 被别的窗口**盖住** | 窗口**最小化/隐藏** |
| --- | --- | --- |
| 窗口 DC 截图（`ensp_shot target=main`） | ✅ 正常，不需要置顶、不需要焦点 | ❌ 黑图或旧画面 |
| 消息投递点击 `postclick` | ✅ 生效（不经过桌面合成） | ⚠️ 能发消息，但控件可能不处理 |
| 真实点击 `click`（SendInput） | ❌ 打到最上层窗口上——所以必须带 `expect`，桥会先抬升再校验 | ❌ 无效 |
| 真实键盘 `safetype`/`key` | ❌ 按键进前台程序——必须先把 eNSP 激活，且桥会校验 | ❌ 拒绝执行 |
| telnet 命令 `ensp_cli` | ✅ 与窗口状态完全无关 | ✅ |

结论：**默认不要抢前台**。telnet 下发、主窗口截图、`.topo` 读写全都不需要 eNSP 在前面。只有两种场景必须置顶：① 截设备命令行窗口（先双击图标打开，`safetype` 要前台）；② 点非客户区（工具栏启动/停止、菜单）。做完了用 `close_console` 收掉设备窗口。

### 坐标
- 工具栏相对主窗口左上角固定：启动 ≈ `(+659,+56)`、停止 ≈ `(+698,+56)`、1:1 ≈ `(+624,+56)`（`ensp_gui` 里的 start_all/stop_all 已内置，可用 Config 覆盖）。
- 图标位置按实际画布客户区原点、滚动位置与 DPI 比例映射。标签可自由移动，不能将标签位置当作图标锚点。0.4.2 打开控制台前通过原生 1:1 请求归一化；Windows 150% DPI 下缩小两次后恢复并打开 R1 控制台已实测。

### 设备窗口（实测有坑）
- 设备窗口是 `#32770`，标题就是设备名；PC/Server 的窗口在拓扑加载时就已创建，AR/SW/FW 的在首次双击图标时才**真正**创建。
- **别用 `show`（ShowWindow）去显示设备窗口**：eNSP 会在几百毫秒内把它重新隐藏。唯一可靠的方式就是人类动作——双击画布图标（`open_console` 或 `ensp_shot target=device` + `topology_path`）。
- **隐藏窗口的 BitBlt 是旧画面**（能返回图像，但是几分钟前的帧，看起来"截图成功"其实内容错）。所以截图前一定要确认窗口是可见的；`ensp_shot target=device` 已经强制先确保可见，拿不到可见窗口就报错而不是给你假图。
- **最小化 ≈ 没有**：主窗口最小化时 `rect` 是 `-32000` 的废值，算出来的图标坐标全错（症状：7 个偏移都点不中，报"面板可能不在可见画布内"）；设备窗口最小化时 BitBlt 同样是旧画面。工具现在会自动 `SW_RESTORE` 还原（主窗口或控制台都行，实测 PC1 最小化的控制台能直接还原并截到正确画面），代价是这次动作必定占前台。
- 只读文本用 `texts`，不要往里发自定义 WM_USER 消息。


### 坑（实测崩溃级）
- **不要读 eNSP 状态栏**：给自绘 `msctls_statusbar32` 发 `SB_GETPARTS` 会让整个客户端崩溃。要看"选中数量"就截图。
- 窗口句柄每次拓扑重载都会变，一律按标题/类名重新查找。
- 每个拓扑一个 `eNSP_Client.exe` 进程；关掉一个实例不影响另一个。
- no such hwnd 可能是窗口重建、目标退出或崩溃；先重新采集状态、进程身份和 incident 证据，不复用旧句柄，不据此自动强杀/重启全部实例。
- 从提权桥里用 Explorer 拉起 eNSP（`{"op":"explore","path":"...eNSP_Client.exe"}`），进程才会在调用结束后继续活着。

## 3. telnet 通道

- 端口 = `.topo` 里设备的 `com_port`（FW=2000、R1=2001、SW1=2002 …）；设备没启动时端口不开放。
- 连接后先在预算内短暂读取主动问候；已有待交互提示时不发送空回车。静默控制台才发送一次唤醒回车，后续按当前认证/交互状态推进；100ms 观察窗不能排除更晚到达的提示。
- 分屏：VRP 控制台不支持 `screen-length 0 temporary`（会报 `The type of the included user interface must be VTY.`）；`ensp_cli` 已自动应答 `---- More ----`。
- 配置命令用 `system_view:true` 进入 `system-view`；`quit`/`return` 自己按需写进命令列表。
- 防火墙 USG6000V：控制台可能只回 `##` 之类的垃圾或根本没起来。**不要卡在这里**，告知用户后跳过，其余设备照常做。
- 凭据只使用用户/题目明确提供的值，优先 credential_file/credential_ref。不要推测出厂密码或生成候选；兼容 passwords 只供本次明确授权的候选使用。认证失败停止本次就绪探测；强制改密需要明确的新口令和改密意图。
- **长回显可能被上层压缩**：结果超过几百字节时，`results[].output` 可能被替换成 `<<ccr:…,1.2KB>>` 这类标记，
  `| include` 过滤也救不回来。对策（按顺序试）：
  1. 传 `output_file: "工作区/回显/xx.txt"` 把完整回显落盘，再用 `ops_grep` 精确检索；
  2. 用 `echo_to_window:true` + `screenshot_out` 截图，`read_image` 看回显（学生视角也更真实）；
  3. 把一条大命令拆成几条小的（`display current-configuration | include nat` 而不是整份配置）。

典型流程：
```json
ensp_cli { "topology_path": "lab/3-1.topo", "device": "SW1",
           "commands": ["display current-configuration"] }
```

### 用 expect 让工具判对错（省掉「看一眼再决定」的回合）

`commands` 旁边加一个等长的 `expect` 数组，`expect[i]` 必须出现在 `commands[i]` 的回显里
（大小写不敏感的子串；写成 `/正则/` 时按正则匹配）。返回值多出 `checks[]` 和 `ok`，
不需要再把整段回显读进上下文：

```json
ensp_cli { "topology_path": "lab/3-3.topo", "device": "FW", "save": false,
           "commands": ["display nat-policy rule all", "display ip routing-table protocol static"],
           "expect":   ["destination-nat", "2.2.10.10/32"] }
→ { "ok": false, "checks": [ {"command": "…", "pass": true, "missing": []},
                             {"command": "…", "pass": false, "missing": ["2.2.10.10/32"]} ] }
```

配置类命令不写 `expect` 就只返回回显；验证类命令建议都写，`ok` 就是这一批的结论。

### 批量取证：ensp_capture

报告里那些「窗口里一条 display + 一张截图」的图，别再自己 open_console → 打字 → shot → close，
一条调用交清单即可（每项内部会：开窗 → 激活 → 补回车唤醒 → 逐条打字 → 等回显 → 重新激活 → 截图 → 关窗）：

```json
ensp_capture { "topology_path": "lab/3-3.topo",
  "shots": [
    {"device": "FW", "commands": ["display nat-policy rule all"], "out": "截图/t6/05_fw_nat.png"},
    {"device": "AR", "commands": ["display ip routing-table protocol static"], "out": "截图/t6/08_ar_route.png"},
    {"device": "SW", "commands": ["display vlan"], "out": "截图/t6/10_sw_vlan.png"} ] }
```

一项 1–4 条**短的 display** 最合适（图和回显都要放得下）；`settle_ms` 默认 1600，回显特别长时加到 2500。
拓扑图本身（画布那个）还是用 `ensp_shot target=main` 截主窗口再裁。

**先断言再截图**：条目里加 `expect`（与 `commands` 等长），工具会先用 telnet 跑一遍并核对，
**断言不过就不截图**，返回 `skipped: true` + 缺什么；这样「拍完再看一眼对不对」的回合就没了：

```json
ensp_capture { "topology_path": "lab/3-4.topo", "shots": [
  {"device": "FW", "commands": ["display firewall server-map"],
   "expect": ["2.2.10.10"], "out": "截图/t7/04_servermap.png"} ] }
```

## 3.6 ensp_doc 的自检（别自己写脚本数段落）

`ensp_doc` 生成完会自己比对模板和成品，直接返回结构校验，不需要再用 pwsh/python 去数：

```json
"verification": {
  "template": {"paragraphs": 49, "textParagraphs": 9, "images": 1},
  "output":   {"paragraphs": 52, "textParagraphs": 9, "images": 15},
  "addedImages": 14, "textUnchanged": true, "ok": true }
```

- `textUnchanged: false` = 纯截图版的正文被改了，必须停下修。
- `template_path` 找不到时会按名字近似匹配（中文文件名多一个空格、全角括号都能对上），
  返回的 `notes` 会说明匹配到了哪个文件。
- `clean_probe` 默认关闭。仅在用户明确要求清理时设为 `true`，两份报告都生成后才清理图片目录下未被本次报告引用的 `_probe-*.png`、`_probe-*.jpg`、`_probe-*.jpeg`。其他下划线开头的图片保留。
- 默认遮盖凭据表中的值，并在新写入的正文、命令、说明和备注中遮盖已列凭据与常见口令行。截图像素和原模板内容会原样保留，交付前要单独检查。
- `ensp_ref` 直接读取已有的 `.txt`。转换其他文件时，若目标文本比源文件旧，先核实目标可以替换，再传 `allow_overwrite:true` 或指定新的 `out`。

## 3.5 保存配置（收尾必做）

实测 `save` 的正确姿势：**只能在用户视图**执行（系统视图下会报错），且设备会反问 `Are you sure to continue?[Y/N]`（AR2220 是 `(y/n)[n]:`），必须答 `y`。`ensp_cli` 已经把这套做完：

- 本批命令只要**包含配置改动**（不是纯 `display/ping/tracert/dir`），就会在最后自动 `return` → `save`，耗时约 0.3–1 s。
- 返回值里的 `saved` 字段告诉你结果：`{performed:true, ok:true, output:"Save the configuration successfully."}`。`ok:false` 要人工再查一次。
- 用户明确说"不用保存/临时实验"才传 `save:false`；单条读取想省时间也可以传 `save:false`。
- `stop_all` / 重启设备会让**没 save 的配置全部丢失**（设备从 `vrpcfg.cfg` 重新加载），所以保存必须发生在停设备之前。
- 核对 `display saved-configuration` 的预期条目；文件时间戳或大小只能作为线索，不能证明当前基线已保存。

### 3.5.1 保存拓扑（比 save 更容易漏）

设备保存、工程回写和重开恢复是三层证据，分别记录。Ctrl+S 只是请求保存；同步日志报错、文件为空或旧配置都必须报告失败或未完成。

1. 用设备回显确认 `save`，检查 `display saved-configuration` 中预期基线。
2. 刷新 `ensp_status`，确认主窗口和保存对话框；向已核对的句柄发送 Ctrl+S，再检查对话框和原生同步日志。`key` 的成功仅代表投递。
3. 用 `ensp_project action:inspect` 和 `expected_file` 核对真实配置内容；USG 读 `vrpcfg.cfg`，其他 CLI 设备解析 `flash.efz` 的配置归档。缺失、空文件、损坏或缺预期条目均不通过。内嵌归档不证明挂载文件系统指针或冷启动。
4. `ensp_project action:checkpoint` 新建配置资产检查点，备份目录必须位于项目外。它不复制 VM 磁盘，不等同完整工程备份。切换或关闭现场前另行备份完整工程及非空历史配置。
5. 在用户授权的维护范围内关闭、重开同一工程，重新读取版本、当前配置并执行业务断言；`action:compare` 只能比较磁盘哈希，`reloadVerified:false` 不可改称重开通过。不能为做验收丢弃未保存现场。

已检查的 eNSP 保存框可使用 `dialog_decision`，必须提供当前 `hwnd`、`dialog_hwnd` 和 `decision:save/discard/cancel`；未知框不发送决定。对话框消失也不证明保存或加载完成。

## 4. .topo 文件通道

- 是带 BOM 的 XML：`<topo><devices><dev .../></devices><lines/><shapes/><txttips/></topo>`。
- 每个 `<dev>` 上有：`id`(GUID)、`name`、`model`、`com_port`、`cx/cy`（图标左上角）、`edit_left/edit_top`（标签锚点）、`settings`（PC/Server 的 `-simpc_ip`、`-ipaddr` 等）。
- 只能改名/IP/端口这类属性；加设备、连线、改图标很难靠改文件做对，交给 GUI。
- 手工拼出来的最小 topo 打开是**空白画布**（缺 `shapes`/`txttips`），别手搓拓扑。
- 改完要关掉拓扑再重开，eNSP 不会热加载。
- 复制整个拓扑文件夹到别处通常能打开，但个别拓扑（设备多、含 S5700）复制后会崩，先试再批量。

## 5. 实验标准流程

1. `ensp_status` + `ensp_topo list` 摸清现状（设备、型号、端口、标注里的地址规划）。
2. 规划：谁做网关、谁做 DNS/Web、地址段从标注里读，不要自己编。
3. 改名/IP 能离线做就先用 `ensp_topo` 改，再开拓扑。
4. 启动设备 → 检查 start_all readiness 中提示符与 display version；端口开放不等于就绪。
5. **先看再配**：拓扑可能已经预配了一部分（接口地址、静态路由），盲配会得到
   `Error: The address already exists.` / `Error: The route already exists.`。
   先跑一条 `display ip interface brief` + `display ip routing-table` 摸清基线，已有的跳过。
   设备名 vs 主机名：`.topo` 里的 `name` 是图标名，VRP 主机名是另一回事（USG 出厂叫 `USG6000V1`）；
   题目提示符写 `[FW]` 时，用 `sysname FW` 对齐，截图和文档才对得上。
6. 配置依次下发（`ensp_cli` + `system_view`），每台设备配完立刻复制回显留档；**配完就 `save`**（`ensp_cli` 会自动做，检查 `saved.ok`）。
6. **验证**（见下），不通过就查错误目录，不要急着截图。
7. 截图：需要界面证据时，用 `ensp_cli echo_to_window:true` 把同样命令用**真实键盘**打进设备窗口再截（命令会再执行一次，仅允许 display/ping/tracert；配置不为截图重复执行）。回显前检查窗口可见及前台归属，检查失败则拒绝输入。截完用 `close_console` 收掉本次打开的窗口。
8. `ensp_doc` 出两份文档；普通报告和回复只说明凭据引用，不列明文口令。敏感凭据仅在用户明确要求时单独交付。

## 6. 四层验证（缺一层就不算通过）

1. **配置层**：`display current-configuration` 里能看到刚下发的条目。
2. **接口层**：`display ip interface brief` 全部 Up/Up。
3. **路由层**：`display ip routing-table` 有明细路由或默认路由。
4. **连通层**：`ping` 5 个包全通，`tracert` 路径符合规划。

时间与 NAT：跨设备 ping 要等 ARP/路由收敛，**首包超时是正常现象**，截图前等 10–14 s；NAT 转换用 `display nat session all` 或抓包确认，别只看 ping 通就写"配置正确"。

## 7. 错误目录（实测）

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `(5, 'PostMessage', '拒绝访问')` | 调用方权限低于 eNSP | 走 `ensp_gui`（自带提权桥），别自己调 win32 API |
| `refusing to click ... belongs to '<别的程序>'` | 目标坐标被别的窗口盖住 | 先 `{"op":"activate","ensp":true}`，或直接用带 `expect` 的点击让桥自己抬升 |
| `refusing to send keystrokes ...` / `refusing to type` | 目标窗口没拿到前台，怕把按键打到用户窗口里 | 先 `activate`，再 `safetype`；确认 eNSP 真的在最前面 |
| `no such hwnd ...` | 客户端崩溃或窗口重建 | 重新 `ensp_status`，必要时重启 eNSP 并重开拓扑 |
| 点启动没反应 | 没有选中设备 / 窗口没激活 | 默认 start_all 使用受保护 Ctrl+Alt+A；工具栏方式需显式 method。超时后检查实际状态，不重复启动 |
| telnet 端口 timeout | 设备没启动 / 还没起完 | `start_all` 会自己等端口；手动等 5–15 s；FW 可能要几分钟或直接失败 |
| 首条命令超时、partial output 只有 `##` | 端口已开放但未证明 VRP 就绪；不能仅凭该输出确定根因 | 先核查控制台/任务终态及原生日志；unconfirmed 时不重放。确认原操作停止后使用单次就绪诊断，再决定新计划 |
| `Error: The type of the included user interface must be VTY.` | 在控制台用了 VTY 专属命令 | 改用自动应答分屏 |
| 截图为全黑/旧画面 | 窗口没绘制、已隐藏，或被遮挡 | 设备窗口必须用 `open_console` 打开后再截；主窗口用 `ensp_shot` 的窗口 DC 截图，不需要置顶 |
| 回显截图里只有命令行、没有输出 | 旧版把行尾写成 `\r`，桥的 `type_text` 会跳过 `\r`，命令没提交 | 0.2.1 已改成 `\n`（映射 VK_RETURN）；若仍缺输出，加大 `echo_settle_ms` |
| 打开拓扑即崩溃 | 拓扑本身/副本有问题 | 用原路径打开；先关掉其它实例 |
| `设备窗口「SW1」当前没有显示` | 传了 `target=device` 但没给 `topology_path` | 补上 `topology_path`，或先 `open_console` |
| GUI 桥不可用 / 一直超时 | 没装 pywin32·Pillow、`pythonExecutable` 指错，或 **UAC 授权框被拒绝**（`ShellExecuteW` 返回 1223 = 用户取消） | 看 `ensp_status.notes`；让用户以管理员身份运行 DSH，或点"是"授权一次 |
| 换机器后第一次 GUI 动作卡住十几秒 | 该机 UAC 是默认级别，`runas` 会给**每个 job** 弹授权框（实测一次冷启动开设备窗口 ≈ 7 个 job，一场实验 20–60 次） | 让用户点一次，或把 `mode` 设成 `"serve"`（提权侧车只启动一次），最省事是让用户以管理员身份运行 DSH（`runas` 变成继承，0 次弹框） |
| `面板可能不在可见画布内（试过 7 个图标位置）` | eNSP 主窗口被**最小化**了，`rect` 是 `-32000` 废值 | 已自动 `SW_RESTORE` 后重算；若仍失败让用户先还原 eNSP 窗口 |
| `bridge.elevated:false` 但 eNSP 在跑 | 桥没提权，对提权窗口的消息会被 UIPI 拒绝 | 以管理员身份运行 DSH；telnet/.topo 通道仍然可用 |
| `saved.ok:false` | 未确认设备保存 | 核对 `display saved-configuration` 的具体基线及工程配置内容，不能仅检查时间戳 |
| AR2220 保存交互 | 按设备实际提示确认并核对成功回显 | 使用 save:true，不拼接多行命令；两台 AR2220 实测通过。 |
| `console authentication failed for user "admin"` | 口令不对，或改密流程没走完（答 `N` 会被踢回 `Login authentication`） | 停止重试，核对本次明确提供的凭据；仅在已获改密授权且有明确新口令时传 new_password |
| USG6000V 登录卡在 `The password needs to be changed. Change now? [Y/N]:` | 出厂口令首次登录强制改密 | 通过本地凭据引用提供已知凭据和明确新口令；没有改密意图则停止，不发送空回车或默认 Y |
| 重开 `.topo` 后配置缺失 | 保存、工程同步或启动加载任一层可能失败，根因需取证 | 保护历史非空备份，关联同步日志，核对配置内容及重开后的当前配置；不能直接归因于漏 Ctrl+S |
| 设备窗口截图是旧画面（不刷新） | 窗口被遮挡/不在前台时，窗口 DC 不重绘，BitBlt 拿到上一屏 | 工具已在截图前 `RedrawWindow`+`UpdateWindow`；仍不行就先 `activate` 该窗口再截 |
| telnet 能用但窗口打字乱码/丢字符 | 控制台空闲超时（`Configuration console time out, please press any key to log on`），第一个按键被吃掉；或打字太快 | TCP 会话先读取主动问候，静默时才发唤醒回车；窗口回显另受前台守卫与输入延迟控制 |
| 重置拓扑文件夹后设备配置还在 | eNSP 的设备状态保存在设备镜像里，重新解压 .zip 不等于复位 | 真复位要在设备上 `reset saved-configuration` 再 `reboot`；否则先 `display current-configuration` 核对残留 |
| 会话表查不到刚做的 HTTP 访问 | HTTP 会话读完响应很快就拆，查询有个时间窗 | 触发访问后 0.3 s 内查；或连查 2–3 次 / 用 `display firewall session table verbose` |
| 停设备后配置全丢 | 重启会从 `vrpcfg.cfg` 重新加载，RAM 里没 `save` 的改动全丢 | 停设备**之前**先 `save`；`ensp_cli` 改配置时会自动保存 |


## 8. 交付清单

- **两份文档**：`<任务>-说明版.docx`（每张截图下一句话说明 + 账号表）、`<任务>-纯截图版.docx`。
  纯截图版**必须以用户给的原始题目文档为底**：原文字、原题号、原排版一律不动，只把截图塞进
  对应题号/步骤下面的空白处。**不要自己建章节、不要重排或补题号**——生成一份只有
  自己编号的"截图册"是错的。
  直接给 `ensp_doc` 传 `template_path: "题目.docx"`，`sections[].heading` 写 `步骤3` 这种短标识，
  工具会自己找锚点、按顺序填空白段落（不够时按最后一个空段的格式新建）。以前这步要现写
  python-docx 脚本，半小时起步。
- **纯截图版的第一个 section 永远是实际拓扑图**：插在题目自带的参考拓扑图**正下方**，同样不加
  任何文字说明。题目有 `图1 …拓扑连接图` 这种图注就用 `heading: "图1"`；没有图注（图后面直接接
  正文）就用 `anchor: "#pic1"`，表示「模板里第 1 张图所在的那一段」。成品顺序应为：
  题目拓扑图 → 图注 → 实际拓扑图 → 操作步骤，与用户认可的样例一致。
- **凭据**：普通报告、日志和回复不列明文口令；敏感信息按用户指定方式单独处理。
- **回显留档**：关键验证输出（ping/路由表/接口状态）连同命令一起保存。
- **分层保存证据**：saved.ok:true 仅为设备保存流程证据；工程同步、ensp_project 磁盘配置检查、同路径重开和业务断言分别记录。只有对应层核验通过才宣称落盘/重开通过；未请求与未知单列。
- 交付前自查：设备名是否按规则、接口是否全 Up、截图是否与题目一一对应、有没有残留调试日志、设备窗口/多余窗口是否已关掉。


## ENSPLB 0.4.1 实测补充

- .topo 控制台端口限定 0..9999，0 表示未分配，非零端口唯一；该范围用于兼容拓扑文件的控制台端口约束。直接 TCP CLI 端口仍支持 1..65535。
- start_all 与 stop_all 要求 topology_path，逐次核对端口；start_all 还会验证提示符和 display version。认证失败不猜密码、不改密，报告 readiness 分类。
- GUI 的整体 ok 和 steps[].ok 反映操作或等待失败；不要仅凭已点击就报告成功。
- 关闭主窗口可能出现保存确认；WM_CLOSE 投递成功不能当作进程退出。皮肤按钮可能忽略 BM_CLICK，需要看实际截图。

## ENSPLB 0.4.2 加固补充

- GUI 默认失败即停，检查整体 ok、steps[].ok、skipped 和 uncertain；发生传输不确定时先观察实际状态，不自动重放。
- 关闭测试项目使用 close_project；默认 ask 返回确认框信息。已查看的旧确认框需传 dialog_hwnd 和明确 save 策略。已识别 eNSP 保存框使用 WM_COMMAND，随后确认窗口消失；未知框不自动接受。
- 多个 eNSP 主窗口不自动猜测；控制台查找核对所属进程。
- start_all 就绪阶段默认请求普通拓扑 120000ms、含 USG 拓扑 240000ms；仍受工具总预算与前序耗时约束。端口开放后还必须取得提示符和 VRP 回显。portStateVerified:false 表示端口未检查，open:null 不能理解为全部关闭。
- 实机复测入口与未验证范围见 docs/HARDENING.md；不要将旧版实机记录当作新流程已经通过。

## M2.1 契约与重复操作边界

- GUI 整批静态预校验；shot/screen 使用 out，path 为兼容别名，冲突拒绝。参数/路径错误包含 stepIndex 与 field，预校验失败不发送前序输入；执行前仍检查窗口归属、前台与几何。
- 待认证、待交互、非 VRP 回显在一次就绪调用中停止，不持续重连。连接拒绝等暂态错误在单调总截止时间内有界退避；新调用重新核对当前状态，不永久屏蔽端口。
- ensp_status 的 observedAt 是本次观测时间，build.loadedAt 是模块加载时间。安装核验默认只接受五分钟内且 root/fingerprint 一致的观测；隔离宿主验证不能代替桌面会话回读。

拓扑绘图、排版或标注覆盖时使用 ensp-topology-drawing。ensp_topo 的 layout-inspect 检查原图，layout-preview 预览避让，layout-apply 写入新 .topo 副本。
