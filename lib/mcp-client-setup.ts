// Client examples contain only the endpoint and a secret variable name.
// A minted bearer is never an input to this helper.
export const MCP_CLIENTS = ["Codex", "Claude Code", "Hermes"] as const
export type McpClient = (typeof MCP_CLIENTS)[number]

export function mcpClientSetup(origin: string, reportOnly: boolean, client: McpClient) {
  const base = new URL(origin)
  if (base.origin !== origin || base.username || base.password ||
      (base.protocol !== "https:" && !(base.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))) {
    throw Error("Use a trusted HTTPS Dock origin")
  }
  const url = new URL("/api/mcp", base).href
  const name = reportOnly ? "dock_reports" : "dock"
  const secret = reportOnly ? "DOCK_REPORT_TOKEN" : "DOCK_MCP_TOKEN"
  const header = "Bearer ${" + secret + "}"

  if (client === "Codex") {
    return {
      secret,
      destination: "~/.codex/config.toml",
      config: [
        `[mcp_servers.${name}]`,
        `url = "${url}"`,
        `bearer_token_env_var = "${secret}"`,
        ...(reportOnly ? ['enabled_tools = ["dock_report_pr"]'] : []),
        'default_tools_approval_mode = "prompt"',
      ].join("\n"),
    }
  }
  if (client === "Claude Code") {
    return {
      secret,
      destination: ".mcp.json",
      config: JSON.stringify({
        mcpServers: { [name]: { type: "http", url, headers: { Authorization: header } } },
      }, null, 2),
    }
  }
  return {
    secret,
    destination: "~/.hermes/config.yaml",
    config: [
      "mcp_servers:",
      `  ${name}:`,
      `    url: "${url}"`,
      "    headers:",
      `      Authorization: "${header}"`,
      ...(reportOnly ? ["    tools:", "      include: [dock_report_pr]"] : []),
    ].join("\n"),
  }
}
