export type McpClientPresetId =
  | "deepseek-harness"
  | "workbuddy"
  | "claude-desktop"
  | "cursor"
  | "trae"
  | "lingma"
  | "codebuddy"
  | "cline";

export type McpTransportMode = "http" | "stdio";

export interface McpClientPresetMeta {
  id: McpClientPresetId;
  label: string;
  configHint: string;
  recommendedTransport: McpTransportMode;
  format?: "json" | "yaml";
}

export const MCP_CLIENT_PRESETS: McpClientPresetMeta[] = [
  {
    id: "deepseek-harness",
    label: "DeepSeek Harness (DSH)",
    configHint: "~/.dsh/profiles/web/cordis.patch.yml（或 dsh plugin --profile web add dsh-arcshell）",
    recommendedTransport: "stdio",
    format: "yaml",
  },
  {
    id: "workbuddy",
    label: "WorkBuddy（腾讯）",
    configHint: "专家·技能·连接器 → 自定义连接器 (~/.workbuddy-ai/mcp.json)",
    recommendedTransport: "stdio",
    format: "json",
  },
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    configHint: "claude_desktop_config.json",
    recommendedTransport: "stdio",
    format: "json",
  },
  {
    id: "cursor",
    label: "Cursor",
    configHint: ".cursor/mcp.json",
    recommendedTransport: "http",
    format: "json",
  },
  {
    id: "trae",
    label: "Trae",
    configHint: "Trae MCP 设置 → 手动配置 JSON",
    recommendedTransport: "http",
    format: "json",
  },
  {
    id: "lingma",
    label: "通义灵码",
    configHint: "灵码设置 → MCP 服务 → JSON 配置",
    recommendedTransport: "http",
    format: "json",
  },
  {
    id: "codebuddy",
    label: "CodeBuddy",
    configHint: "CodeBuddy MCP 设置 → mcpServers",
    recommendedTransport: "http",
    format: "json",
  },
  {
    id: "cline",
    label: "Cline / Roo Code",
    configHint: "cline_mcp_settings.json",
    recommendedTransport: "http",
    format: "json",
  },
];

export function buildMcpClientConfigSnippet(
  preset: McpClientPresetId,
  transport: McpTransportMode,
  url: string,
  token: string
): string {
  if (preset === "deepseek-harness") {
    if (transport === "http") {
      return [
        "# 追加到 ~/.dsh/profiles/web/cordis.patch.yml",
        "- id: mcp-arcshell",
        "  name: '@deepseek-ai/dsh-mcp-client'",
        "  config:",
        "    serverName: arcshell",
        "    transport: streamable-http",
        `    url: ${url}`,
        "    headers:",
        `      Authorization: 'Bearer ${token}'`,
      ].join("\n");
    }
    return [
      "# 方式 A：CLI 安装插件 -> dsh plugin --profile web add dsh-arcshell",
      "# 方式 B：追加到 ~/.dsh/profiles/web/cordis.patch.yml",
      "- id: mcp-arcshell",
      "  name: '@deepseek-ai/dsh-mcp-client'",
      "  config:",
      "    serverName: arcshell",
      "    transport: stdio",
      "    command: arcshell-mcp",
      "    args: []",
    ].join("\n");
  }

  if (transport === "stdio") {
    if (preset === "workbuddy") {
      return JSON.stringify(
        {
          mcpServers: {
            arcshell: {
              type: "stdio",
              command: "arcshell-mcp",
              args: [],
            },
          },
        },
        null,
        2
      );
    }
    return JSON.stringify(
      {
        mcpServers: {
          arcshell: {
            command: "arcshell-mcp",
            args: [],
          },
        },
      },
      null,
      2
    );
  }

  if (preset === "cline") {
    return JSON.stringify(
      {
        mcpServers: {
          arcshell: {
            type: "streamableHttp",
            url,
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        },
      },
      null,
      2
    );
  }

  return JSON.stringify(
    {
      mcpServers: {
        arcshell: {
          url,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2
  );
}
