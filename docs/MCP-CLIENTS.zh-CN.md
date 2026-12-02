# MCP 客户端接入

融合版沿用上游的本机 stdio 接入方式。上游在 CLI 和宿主之间共享工具说明，融合版的 DSH、CLI 和 MCP 还共用工具实现。上游核对基线为 0.8.0 的提交 `9f1452b`。[上游 MCP 源码](https://github.com/lizi600jin/dsh-ensp/blob/9f1452bb8a5448f1f26283159fb02752f21ac0b2/src/mcp/server.mjs)

先准备装好 Node 依赖的插件目录和独立实验目录。示例中的脚本、工作区和可选 Python 路径应替换为本地绝对路径。客户端从图形桌面启动时，若找不到 `node`，请将 `command` 改为 `node.exe` 的绝对路径。执行 GUI 工具需要本机 Windows 交互桌面。离线场景搜索、拓扑读取和预览可用于先确认连接。

| 客户端 | 配置位置或命令 | 示例及依据 |
| --- | --- | --- |
| DeepSeek Harness | 安装本项目的 DSH bundle，再从使用的 profile 加载 | [DSH 部署手册](DEPLOYMENT.zh-CN.md#4-dsh接入) |
| Codex | 将 `[mcp_servers.ensp-fusion]` 表合并到 Codex 的 `config.toml`，也可以用 `codex mcp add ensp-fusion '--' node "<脚本>" --workspace "<目录>"` | [TOML 示例](../examples/mcp-codex.toml) · [Codex 配置 schema](https://github.com/openai/codex/blob/main/codex-rs/core/config.schema.json) |
| Claude Code | 在项目的 `.mcp.json` 中登记，或用 `claude mcp add --transport stdio ensp-fusion '--' node "<脚本>" --workspace "<目录>"` | [JSON 示例](../examples/mcp-client.json) · [Claude Code 文档](https://code.claude.com/docs/en/mcp) |
| Claude Desktop | 在 Windows 将 `mcpServers` 中的条目合并到 `%APPDATA%\Claude\claude_desktop_config.json` 后重启客户端 | [JSON 示例](../examples/mcp-client.json) · [MCP 本地服务器指南](https://modelcontextprotocol.io/docs/develop/connect-local-servers) |
| Cursor | 合并到项目 `.cursor/mcp.json`，并在 `ensp-fusion` 条目里加上 `"type": "stdio"` | [JSON 示例](../examples/mcp-client.json) · [本地 MCP 配置文档](https://cursor.com/docs/mcp) |
| VS Code / Copilot | 合并到项目 `.vscode/mcp.json`，服务器登记在 `servers` 下 | [VS Code 示例](../examples/mcp-vscode.json) · [VS Code 文档](https://code.visualstudio.com/docs/agent-customization/mcp-servers) |

MCP 服务默认每个工具调用最多运行 180 秒。若客户端允许设置工具超时，可为 GUI 等耗时操作留出超过 180 秒的预算。`--python` 同时用于 GUI 桥和 GB18030 拓扑编码。`--docs-python` 可单独指定文档工具的解释器。

连通性检查应能列出 19 个工具。先调用 `ensp_scenarios`，传入 `{"query":"ospf"}`。如果实验目录有 `lab.topo`，再调用 `ensp_topo`，传入 `{"action":"list","topology_path":"lab.topo"}`。若客户端支持读取资源，可通过 `ensp://workspace` 查看实际目录，`ensp://topology/current` 提供最近一次成功读取的拓扑快照。

MCP 2025-06-18 及以后的已支持版本会同时收到 `structuredContent` 和文本内容。旧版本可继续读取 `content`。工具失败保留 `isError` 和执行证据，客户端可据此检查取消、未确认停止或失败的具体步骤。[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
