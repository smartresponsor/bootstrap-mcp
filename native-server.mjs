import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { createServer } from "node:http";
import { ExecutionPool, executionScope, integerSetting } from "./execution-pool.mjs";
import { realpathSync, statSync, readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";

if (process.getuid?.() === 0) throw Error("Native engineering worker must not run as root");
const root = realpathSync(process.env.AEQH_WORKSPACE ?? "");
if (!process.env.AEQH_WORKSPACE || !statSync(root).isDirectory() || root === "/") throw Error("Dedicated workspace required");
const interpreters = {
  bash: ["/usr/bin/bash", [], ".sh"],
  python: ["/usr/bin/python3", ["-I", "-B"], ".py"],
  powershell: ["/usr/bin/pwsh", ["-NoProfile", "-NonInteractive", "-File"], ".ps1"]
};
const inlineInterpreters = {
  bash: ["/usr/bin/bash", ["--noprofile", "--norc", "-c"]],
  python: ["/usr/bin/python3", ["-I", "-B", "-c"]],
  powershell: ["/usr/bin/pwsh", ["-NoProfile", "-NonInteractive", "-Command"]]
};
function executionEnvironment() {
  return {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.AEQH_EXEC_HOME ?? root,
    LANG: "C.UTF-8",
    ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {})
  };
}
const pool = new ExecutionPool({
  concurrency: integerSetting("AEQH_MAX_CONCURRENCY", 4, 1, 16),
  queueLimit: integerSetting("AEQH_MAX_QUEUE", 16, 0, 128)
});
function resolveInside(relative, type) {
  if (path.isAbsolute(relative)) throw Error("Relative path required");
  const resolved = realpathSync(path.resolve(root, relative));
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Error("Outside admitted workspace");
  const s = statSync(resolved);
  if (type === "file" ? !s.isFile() : !s.isDirectory()) throw Error("Invalid path type");
  return resolved;
}
function makeServer(disconnectSignal) {
  const server = new McpServer({name:"aeqh-native-bootstrap", version:"0.1.1"});
  const reply = (obj, error=false) => ({content:[{type:"text",text:JSON.stringify(obj)}],isError:error});
  server.registerTool("execution", {
    description:"Run an inline engineering command or an existing script as a nonroot identity in the admitted workspace. No sudo or host privilege delegation.",
    inputSchema:z.object({
      interpreter:z.enum(["bash","python","powershell"]),
      scriptPath:z.string().min(1).max(500).optional(),
      command:z.string().min(1).max(16384).optional(),
      cwd:z.string().max(500).optional().describe('Explicit workspace-relative working directory. Use "." only for intentionally workspace-wide execution.'),
      args:z.array(z.string().max(1000)).max(32).default([]),
      timeoutMs:z.number().int().min(1000).max(120000).default(30000)
    }).strict().shape
  }, async ({interpreter,scriptPath,command,cwd,args,timeoutMs}, extra) => {
    let script, directory;
    if ((scriptPath === undefined) === (command === undefined) || (command !== undefined && args.length)) {
      return reply({ok:false,status:"INVALID_INPUT",error:"Supply exactly one of scriptPath or command; args are for scriptPath only"},true);
    }
    if (cwd === undefined || cwd.trim() === "") {
      return reply({ok:false,status:"CWD_REQUIRED",error:'Specify a workspace-relative cwd. Use "." only for intentionally workspace-wide execution.'},true);
    }
    try {
      directory=resolveInside(cwd,"directory");
      if (scriptPath !== undefined) {
        script=resolveInside(scriptPath,"file");
        if (!script.endsWith(interpreters[interpreter][2])) throw Error("Interpreter and extension mismatch");
      }
    } catch(e) { return reply({ok:false,status:"PATH_REJECTED",error:e.message},true); }
    const [exe,prefix]=command === undefined ? interpreters[interpreter] : inlineInterpreters[interpreter];
    const signal = disconnectSignal ? AbortSignal.any([extra.signal, disconnectSignal]) : extra.signal;
    const result = await pool.run({
      exe, argv: command === undefined ? [...prefix,script,...args] : [...prefix,command],
      directory, scope: executionScope(root, directory), timeoutMs, env: executionEnvironment()
    }, signal);
    return reply(result,!result.ok);
  });
  return server;
}
if (process.argv[2] === "--stdio") {
  await makeServer().connect(new StdioServerTransport());
} else if (process.argv[2] === "--http") {
  const credentialDir=process.env.CREDENTIALS_DIRECTORY;
  if(!credentialDir) throw Error("Credential directory required");
  const token=readFileSync(path.join(credentialDir,"bootstrap-token"),"utf8").trim();
  if(!/^[a-f0-9]{64}$/.test(token)) throw Error("Invalid credential");
  const expected=Buffer.from("Bearer "+token);
  const port=Number(process.env.AEQH_PORT??18768);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error("Invalid port");
  const http=createServer({requestTimeout:150000,headersTimeout:5000,maxHeaderSize:8192},async(req,res)=>{
    if(req.url!=="/mcp"){res.writeHead(404).end();return;}
    const actual=Buffer.from(req.headers.authorization??"");
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected)){res.writeHead(401).end();return;}
    if(req.method!=="POST"){res.writeHead(405).end();return;}
    const size=Number(req.headers["content-length"]);
    if(!Number.isInteger(size)||size<1||size>65536){res.writeHead(413).end();return;}
    const disconnected = new AbortController();
    const server=makeServer(disconnected.signal);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.once("close",()=>{if(!res.writableFinished) disconnected.abort(); void server.close();});
    try{await server.connect(transport);await transport.handleRequest(req,res);}
    catch{if(!res.headersSent)res.writeHead(500);res.end();}
  });
  http.listen(port,"127.0.0.1");
  process.on("SIGTERM",()=>http.close());
} else throw Error("Choose --stdio or --http");
