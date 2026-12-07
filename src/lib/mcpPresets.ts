export type McpClientPresetId =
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
}

export const MCP_CLIENT_PRESETS: McpClientPresetMeta[] = [
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    configHint: "claude_desktop_config.json",
    recommendedTransport: "stdio",
  },
  {
    id: "cursor",
    label: "Cursor",
    configHint: ".cursor/mcp.json",
    recommendedTransport: "http",
  },
  {
    id: "trae",
    label: "Trae",
    configHint: "Trae MCP 设置 → 手动配置 JSON",
    recommendedTransport: "http",
  },
  {
    id: "lingma",
    label: "通义灵码",
    configHint: "灵码设置 → MCP 服务 → JSON 配置",
    recommendedTransport: "http",
  },
  {
    id: "codebuddy",
    label: "CodeBuddy",
    configHint: "CodeBuddy MCP 设置 → mcpServers",
    recommendedTransport: "http",
  },
  {
    id: "cline",
    label: "Cline / Roo Code",
    configHint: "cline_mcp_settings.json",
    recommendedTransport: "http",
  },
];

export function buildMcpClientConfigSnippet(
  preset: McpClientPresetId,
  transport: McpTransportMode,
  url: string,
  token: string
): string {
  if (transport === "stdio") {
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
