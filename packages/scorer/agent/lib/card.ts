/* MCP Server Card (SEP-2127). Public metadata only: no credentials, no internal endpoints. */
export const ORIGIN = "https://mcp.johndfowler.com";
export const MCP_URL = `${ORIGIN}/mcp`;
export const CARD_URL = `${MCP_URL}/server-card`;
export const SERVER_NAME = "io.github.johndfowler/blast-radius-scorer";
export const SERVER_VERSION = "1.2.0";
/* serverInfo.name in initialize replies (the short name; SERVER_NAME is the MCP Registry name). */
export const SERVER_INFO_NAME = "blast-radius-scorer";

/* Every MCP protocol revision this server negotiates, newest first: 2026-07-28 through the modern request
   envelope, the rest through initialize (eve's MCP SDK, checked against a local build 2026-12-16).
   An initialize asking for any other revision gets 2025-11-25 back. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"] as const;

export const SERVER_CARD = {
  $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: SERVER_NAME,
  version: SERVER_VERSION,
  title: "Blast-radius scorer",
  description: "Scores an AI agent action into three tiers: runs freely, needs a human, refused when fx asks. Same rules as the burgee gate (github.com/johndfowler/burgee).",
  websiteUrl: "https://johndfowler.com/scorer/",
  icons: [{ src: "https://johndfowler.com/icon.svg", mimeType: "image/svg+xml", sizes: ["any"] }],
  remotes: [{ type: "streamable-http", url: MCP_URL, supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS }],
} as const;

export const AI_CATALOG = {
  specVersion: "1.0",
  entries: [{ identifier: "urn:air:johndfowler.com:mcp:blast-radius-scorer", type: "application/mcp-server-card+json", url: CARD_URL }],
} as const;
