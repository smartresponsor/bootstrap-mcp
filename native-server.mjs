import { readFileSync } from "node:fs";
import path from "node:path";

if (process.argv[2] === "--stdio") {
  // Local operator-only compatibility. STDIO does not load transport
  // credentials and is not an external HTTP service.
  if (process.env.CREDENTIALS_DIRECTORY) throw Error("STDIO cannot run in credential-bearing service");
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const { createExecutor } = await import("./execution-service.mjs");
  const { makeServer } = await import("./mcp-server.mjs");
  await makeServer(createExecutor({allowLocalAgent:true})).connect(new StdioServerTransport());
} else if (process.argv[2] === "--http") {
  // Public-path transport cannot construct a local executor or spawn jobs.
  const { requireServiceIdentity, requireTransportSocket, SOCKET_PATH } = await import("./service-identity.mjs");
  requireServiceIdentity("aeqh-transport");
  requireTransportSocket();
  const credentialDir=process.env.CREDENTIALS_DIRECTORY;
  if(!credentialDir) throw Error("Credential directory required");
  const token=readFileSync(path.join(credentialDir,"bootstrap-token"),"utf8").trim();
  const { startHttpTransport } = await import("./http-transport.mjs");
  const { executeOverIpc } = await import("./execution-ipc.mjs");
  const http=startHttpTransport({
    port:Number(process.env.AEQH_PORT??18768), token,
    execute:(args,signal)=>executeOverIpc(SOCKET_PATH,args,signal)
  });
  process.on("SIGTERM",()=>http.close());
} else throw Error("Choose --stdio or --http");
