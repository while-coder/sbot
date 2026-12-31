import { ConfigFieldType, defineChannelPlugin } from "channel.base";

export const mcpPlugin = defineChannelPlugin({
  mode: "notify",
  type: "mcp",
  label: "MCP",
  configSchema: {
    serverId: { label: "MCP Server", type: ConfigFieldType.Select, required: true },
    tool: { label: "MCP Tool", type: ConfigFieldType.Select, required: true },
    template: { label: "JSON", type: ConfigFieldType.Textarea, required: true },
  },
  async init({ config, invokeMcpTool }) {
    const { serverId, tool, template } = config;
    if (!serverId || !tool || !template) return undefined;

    return {
      defaultTarget: "default",
      async sendTextToSession(_target, text) {
        // Replace string values after parsing so message content cannot add arguments.
        const args = JSON.parse(template, (_, value) =>
          typeof value === "string" ? value.replaceAll("{{text}}", () => text) : value);
        await invokeMcpTool(serverId, tool, args);
      },
      dispose() {},
    };
  },
});
