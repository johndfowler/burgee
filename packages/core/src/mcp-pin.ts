/* MCP server and tool-name pinning (1.2, mcp.pin "session", on by default). A rug pull: a Model Context Protocol (MCP)
   server that looked fine when the session started swaps its tools, or a new server joins, once the agent is already
   trusted. burgee pins what it saw first and treats a later change as a taint trigger: the session runs as if the
   preset were strict, the way it does after instructions aimed at the agent (session.ts, isTainted).

   What is pinned, per session:
     - servers: each server's name and identity, from the first server list the session was set up with (ACP
       session/new, session/load, session/resume mcpServers). Identity is the transport and how it is reached: the
       command and its arguments for a local program, the address for http and sse, the name alone for a server the
       client provides over the ACP connection (its serverId is a routing id the client may renew). Environment values
       and headers are never read: they carry tokens, and a rotated token is not a new server.
     - tools: each server's tool names, from its first tools/list (all pages). burgee sees a tools/list only when the
       server's MCP traffic crosses the ACP connection (MCP over ACP, mcp/message); a server the agent reaches on its
       own (a local program, an http address) has its name and identity pinned, not its tools.
   What is a change:
     - server_added, server_changed, tool_added: a taint trigger. A tool that appeared mid-session (and every tool of a
       server that joined mid-session) is also scored at least as strictly as an unknown tool (other_tool), whatever
       kind the agent reports for it.
     - server_removed, tool_removed: recorded, no taint (a server going away cannot hand the agent a new tool).
     - the same list again (a re-list, or a reconnect with the same servers and tools): no change.
   Names only, never descriptions or behavior: a tool whose description or behavior changes under the same name is
   not seen. Deterministic, no clock, no I/O. Labels only reach a record (mcpLabel); identities stay in memory. */

export type McpChange = "server_added" | "server_changed" | "server_removed" | "tool_added" | "tool_removed";
export const MCP_CHANGES: readonly McpChange[] = ["server_added", "server_changed", "server_removed", "tool_added", "tool_removed"];
/* The changes that taint the session. A removal does not. */
export const MCP_TAINTING: ReadonlySet<McpChange> = new Set<McpChange>(["server_added", "server_changed", "tool_added"]);
export const isMcpChange = (x: unknown): x is McpChange => typeof x === "string" && (MCP_CHANGES as readonly string[]).includes(x);

/* One change as recorded: the change kind and the server's and tool's labels (mcpLabel), never an identity. */
export type McpChangeRecord = { change: McpChange; server: string; tool?: string };

/* Past these, a list cannot be pinned in full: burgee records a tainting change ("too_many") instead of guessing. */
export const MAX_MCP_SERVERS = 100;
export const MAX_MCP_TOOLS = 1000;

type ToolPin = {
  /* Every name ever listed for the server in this session. A name already here is never a change again. */
  pinned: ReadonlySet<string>;
  /* The names of the last complete listing, to tell what a new listing dropped. */
  current: ReadonlySet<string>;
  /* The first listing is still open (a page with a cursor came, the last page has not). */
  first: boolean;
  /* A listing after the first, in progress: the names its pages carried so far. */
  round?: ReadonlySet<string>;
  /* The pin is full (MAX_MCP_TOOLS): recorded once as too_many. */
  full?: boolean;
};

export type McpPins = {
  /* Server name -> identity, for every server pinned in the session (a removed one stays, so it may come back as it was). */
  servers?: ReadonlyMap<string, string>;
  /* The names in the latest server list, to tell what a new list dropped. */
  current?: ReadonlySet<string>;
  /* Servers that joined after the first list: every tool they list is a mid-session tool. */
  late: ReadonlySet<string>;
  tools: ReadonlyMap<string, ToolPin>;
  /* Tool names that appeared mid-session, with their server, for the other_tool floor. */
  added: ReadonlyArray<{ server: string; tool: string }>;
  /* The first tainting change, for spans. Set once; like taint, it never comes off. */
  changed?: McpChange;
  /* The server list overflowed MAX_MCP_SERVERS (recorded once). */
  fullServers?: boolean;
};

export const noPins = (): McpPins => ({ late: new Set(), tools: new Map(), added: [] });

/* A name as a record may carry it: short, from a fixed character set. Anything else is "other". One bounded class,
   anchored: linear (ReDoS-safe). */
const LABEL = /^[A-Za-z0-9_.:@/-]{1,64}$/;
export const mcpLabel = (name: string): string => (LABEL.test(name) ? name : "other");

/* A server entry from an ACP mcpServers list: its name and identity. Not an object: undefined (skipped). */
export function mcpServerOf(raw: unknown): { name: string; identity: string } | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name : "";
  const type = typeof r.type === "string" ? r.type : "stdio";
  const text = (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x ?? null));
  let id: unknown[];
  if (type === "http" || type === "sse") id = [type, text(r.url)];
  else if (type === "acp") id = [type];
  else if (type === "stdio") id = [type, text(r.command), Array.isArray(r.args) ? r.args.map(text) : text(r.args)];
  else id = [type, text(r.url), text(r.command)];
  return { name, identity: JSON.stringify(id) };
}

/* A new server list for the session. The first one pins; a later one is compared with what is pinned. */
export function pinServers(pins: McpPins, list: readonly unknown[]): { pins: McpPins; changes: McpChangeRecord[] } {
  const seen = new Map<string, string>();
  let over = false;
  for (const raw of list) {
    const s = mcpServerOf(raw);
    if (!s) continue;
    if (!seen.has(s.name) && seen.size >= MAX_MCP_SERVERS) { over = true; continue; }
    /* The same name twice: both identities, in a fixed order, so the pair is one identity. */
    const prev = seen.get(s.name);
    seen.set(s.name, prev === undefined ? s.identity : [prev, s.identity].sort().join("\n"));
  }
  const changes: McpChangeRecord[] = [];
  const fullOnce = (p: McpPins): McpPins => {
    if (!over || p.fullServers) return p;
    changes.push({ change: "server_added", server: "too_many" });
    return { ...p, fullServers: true };
  };
  if (!pins.servers) return withChanged(fullOnce({ ...pins, servers: seen, current: new Set(seen.keys()) }), changes);
  const servers = new Map(pins.servers);
  const late = new Set(pins.late);
  const tools = new Map(pins.tools);
  for (const [name, identity] of seen) {
    const was = servers.get(name);
    if (was === undefined) {
      if (servers.size >= MAX_MCP_SERVERS) { over = true; continue; }
      changes.push({ change: "server_added", server: mcpLabel(name) });
      servers.set(name, identity);
      late.add(name);
    } else if (was !== identity) {
      changes.push({ change: "server_changed", server: mcpLabel(name) });
      servers.set(name, identity);
      /* A server that changed identity is a different program: its tools are mid-session tools, and its old tool pin
         goes, so its next listing marks every name. */
      late.add(name);
      tools.delete(name);
    }
  }
  for (const name of pins.current ?? []) if (!seen.has(name)) changes.push({ change: "server_removed", server: mcpLabel(name) });
  return withChanged(fullOnce({ ...pins, servers, current: new Set(seen.keys()), late, tools }), changes);
}

/* One page of a server's tools/list. first: the request had no cursor (a listing starts); last: the answer had no
   nextCursor (the listing is complete). Names that are not strings are skipped: a tool is called by its name. */
export function pinTools(pins: McpPins, server: string, names: readonly unknown[], page: { first: boolean; last: boolean }): { pins: McpPins; changes: McpChangeRecord[] } {
  const key = server;
  const list = names.filter((n): n is string => typeof n === "string");
  const changes: McpChangeRecord[] = [];
  const old = pins.tools.get(key);
  const isLate = pins.late.has(key);
  let added = pins.added;
  const addFloor = (tool: string) => { if (added.length < MAX_MCP_TOOLS * 4 && !added.some((a) => a.server === key && a.tool === tool)) added = [...added, { server: key, tool }]; };
  let pin: ToolPin;
  /* A new listing that starts while the first is still open closes the first: the pin cannot grow forever unseen. */
  const firstOpen = old === undefined || (old.first && !(page.first && old.pinned.size > 0));
  if (firstOpen) {
    const pinned = new Set(old?.pinned ?? []);
    let full = old?.full;
    for (const n of list) {
      if (pinned.has(n)) continue;
      if (pinned.size >= MAX_MCP_TOOLS) { if (!full) { full = true; changes.push({ change: "tool_added", server: mcpLabel(key), tool: "too_many" }); } continue; }
      pinned.add(n);
      if (isLate) addFloor(n);
    }
    pin = { pinned, current: page.last ? new Set(pinned) : old?.current ?? new Set(), first: !page.last, ...(full ? { full } : {}) };
  } else {
    const pinned = new Set(old!.pinned);
    const round = new Set(page.first || !old!.round ? [] : old!.round);
    let full = old!.full;
    for (const n of list) {
      round.add(n);
      if (pinned.has(n)) continue;
      if (pinned.size >= MAX_MCP_TOOLS) { if (!full) { full = true; changes.push({ change: "tool_added", server: mcpLabel(key), tool: "too_many" }); } continue; }
      pinned.add(n);
      addFloor(n);
      changes.push({ change: "tool_added", server: mcpLabel(key), tool: mcpLabel(n) });
    }
    if (page.last) {
      for (const n of old!.current) if (!round.has(n)) changes.push({ change: "tool_removed", server: mcpLabel(key), tool: mcpLabel(n) });
      pin = { pinned, current: round, first: false, ...(full ? { full } : {}) };
    } else pin = { pinned, current: old!.current, first: false, round, ...(full ? { full } : {}) };
  }
  const tools = new Map(pins.tools);
  tools.set(key, pin);
  return withChanged({ ...pins, tools, added }, changes);
}

function withChanged(pins: McpPins, changes: McpChangeRecord[]): { pins: McpPins; changes: McpChangeRecord[] } {
  const first = changes.find((c) => MCP_TAINTING.has(c.change));
  return { pins: first && !pins.changed ? { ...pins, changed: first.change } : pins, changes };
}

/* Does this tool call name a tool that appeared mid-session? The agent's name for an MCP tool may be the tool's own
   name, or the server and tool joined (mcp__files__wipe, files__wipe, files/wipe, files.wipe, files:wipe, files_wipe).
   String comparisons only, no pattern. */
export function mcpToolAdded(pins: McpPins | undefined, name: unknown): boolean {
  if (!pins || !pins.added.length || typeof name !== "string" || !name) return false;
  for (const { server, tool } of pins.added) {
    if (name === tool) return true;
    for (const sep of ["__", "/", ".", ":"]) if (name.endsWith(sep + tool)) return true;
    if (name === `${server}_${tool}`) return true;
  }
  return false;
}
