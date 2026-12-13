import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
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
  const env = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.AEQH_EXEC_HOME ?? root,
    LANG: "C.UTF-8"
  };
  // Opt in only on the dedicated SmartResponse service. Do not inherit
  // operator credentials or change host/global Git configuration.
  if (process.env.AEQH_GIT_TRUST_WORKSPACE === "1") {
    if (root !== "/home/alex/smartresponse") throw Error("Unexpected Git trust root");
    Object.assign(env, {
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "safe.directory", GIT_CONFIG_VALUE_1: root,
      GIT_CONFIG_KEY_2: "safe.directory", GIT_CONFIG_VALUE_2: root + "/*"
    });
  }
  return env;
}
let busy = false;
function resolveInside(relative, type) {
  if (path.isAbsolute(relative)) throw Error("Relative path required");
  const resolved = realpathSync(path.resolve(root, relative));
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Error("Outside admitted workspace");
  const s = statSync(resolved);
  if (type === "file" ? !s.isFile() : !s.isDirectory()) throw Error("Invalid path type");
  return resolved;
}
function makeServer() {
  const server = new McpServer({name:"aeqh-native-bootstrap", version:"0.1.1"});
  const reply = (obj, error=false) => ({content:[{type:"text",text:JSON.stringify(obj)}],isError:error});
  server.registerTool("execution", {
    description:"Run an inline engineering command or an existing script as a nonroot identity in the admitted workspace. No sudo or host privilege delegation.",
    inputSchema:z.object({
      interpreter:z.enum(["bash","python","powershell"]),
      scriptPath:z.string().min(1).max(500).optional(),
      command:z.string().min(1).max(16384).optional(),
      cwd:z.string().max(500).default("."),
      args:z.array(z.string().max(1000)).max(32).default([]),
      timeoutMs:z.number().int().min(1000).max(120000).default(30000)
    }).strict().shape
  }, async ({interpreter,scriptPath,command,cwd,args,timeoutMs}) => {
    if (busy) return reply({ok:false,status:"BUSY"},true);
    let script, directory;
    if ((scriptPath === undefined) === (command === undefined) || (command !== undefined && args.length)) {
      return reply({ok:false,status:"INVALID_INPUT",error:"Supply exactly one of scriptPath or command; args are for scriptPath only"},true);
    }
    try {
      directory=resolveInside(cwd,"directory");
      if (scriptPath !== undefined) {
        script=resolveInside(scriptPath,"file");
        if (!script.endsWith(interpreters[interpreter][2])) throw Error("Interpreter and extension mismatch");
      }
    } catch(e) { return reply({ok:false,status:"PATH_REJECTED",error:e.message},true); }
    busy=true;
    const [exe,prefix]=command === undefined ? interpreters[interpreter] : inlineInterpreters[interpreter];
    try {
      const result=await new Promise(resolve => {
        execFile(exe,command === undefined ? [...prefix,script,...args] : [...prefix,command],{cwd:directory,timeout:timeoutMs,maxBuffer:65536,killSignal:"SIGKILL",env:executionEnvironment()},(error,stdout,stderr)=>resolve({ok:!error,status:error?"FAILED":"SUCCEEDED",exitCode:error?.code??0,signal:error?.signal??null,stdout,stderr,uid:process.getuid()}));
      });
      return reply(result,!result.ok);
    } finally { busy=false; }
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
    const server=makeServer();
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.once("close",()=>{void server.close();});
    try{await server.connect(transport);await transport.handleRequest(req,res);}
    catch{if(!res.headersSent)res.writeHead(500);res.end();}
  });
  http.listen(port,"127.0.0.1");
  process.on("SIGTERM",()=>http.close());
} else throw Error("Choose --stdio or --http");
