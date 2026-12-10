import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CONTEXTFORGE_MCP_PROMPT_NAMES, CONTEXTFORGE_MCP_SERVER_NAME, CONTEXTFORGE_MCP_TOOL_NAMES } from "../mcp/mcpContracts.js";
import { mcpVersion } from "../mcp/mcpVersion.js";

export async function testDesktopMcpStdio(endpoint: string, token: string, signal: AbortSignal) {
  const entry = fileURLToPath(new URL("../../dist/mcp/desktopStdio.js", import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry, endpoint],
    env: { ELECTRON_RUN_AS_NODE: "1", CONTEXTFORGE_DESKTOP_MCP_SELF_TEST: token },
    stderr: "ignore",
  });
  const client = new Client({ name: "contextforge-desktop-self-test", version: mcpVersion });
  try {
    const options = { signal, timeout: 5000 };
    await client.connect(transport, options);
    const [tools, resources, prompts] = await Promise.all([
      client.listTools({}, options),
      client.listResourceTemplates({}, options),
      client.listPrompts({}, options),
    ]);
    const readTools = CONTEXTFORGE_MCP_TOOL_NAMES.filter(name => name !== "contextforge_create_task_pack");
    if (client.getServerVersion()?.name !== CONTEXTFORGE_MCP_SERVER_NAME ||
        tools.tools.length !== readTools.length ||
        !readTools.every(name => tools.tools.some(tool => tool.name === name)) ||
        prompts.prompts.length !== CONTEXTFORGE_MCP_PROMPT_NAMES.length ||
        !CONTEXTFORGE_MCP_PROMPT_NAMES.every(name => prompts.prompts.some(prompt => prompt.name === name)) ||
        !resources.resourceTemplates.length) throw new Error("desktop_mcp_test_discovery");
    return { tools: tools.tools.length, resources: resources.resourceTemplates.length, prompts: prompts.prompts.length };
  } finally {
    await client.close().catch(() => undefined);
  }
}
