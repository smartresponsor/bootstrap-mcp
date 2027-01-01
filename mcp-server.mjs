import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { executionInput } from "./execution-input.mjs";

export function makeServer(execute, disconnectSignal) {
  const server = new McpServer({name:"aeqh-native-bootstrap", version:"0.2.0"});
  server.registerTool("execution", {
    description:"Run an inline engineering command or an existing script as a nonroot identity in the admitted workspace. No sudo or host privilege delegation.",
    inputSchema: executionInput.shape
  }, async (args, extra) => {
    const signal = disconnectSignal ? AbortSignal.any([extra.signal, disconnectSignal]) : extra.signal;
    const result = await execute(args, signal);
    return {content:[{type:"text",text:JSON.stringify(result)}],isError:!result.ok};
  });
  return server;
}
