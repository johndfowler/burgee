import type { XmcpConfig } from "xmcp";

const config: XmcpConfig = {
  http: {
    endpoint: "/mcp",
    maxSubscriptions: 0,
  },
  stdio: true,
  paths: {
    tools: "src/tools",
    prompts: false,
    resources: false,
  },
  typescript: {
    skipTypeCheck: true,
  },
  template: {
    name: "burgee-scorer-xmcp",
    description:
      "Example xmcp Model Context Protocol (MCP) variant of burgee's deterministic blast-radius scorer (no AI model decisions).",
  },
};

export default config;
