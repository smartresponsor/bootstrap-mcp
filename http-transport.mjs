import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { makeServer } from "./mcp-server.mjs";

export function startHttpTransport({ port, token, execute }) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error("Invalid credential");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid port");
  const expected = Buffer.from("Bearer " + token);
  const http = createServer({requestTimeout:150000,headersTimeout:5000,maxHeaderSize:8192},async(req,res)=>{
    if(req.url!=="/mcp"){res.writeHead(404).end();return;}
    const actual=Buffer.from(req.headers.authorization??"");
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected)){res.writeHead(401).end();return;}
    if(req.method!=="POST"){res.writeHead(405).end();return;}
    const size=Number(req.headers["content-length"]);
    if(!Number.isInteger(size)||size<1||size>65536){res.writeHead(413).end();return;}
    const disconnected = new AbortController();
    const server=makeServer(execute,disconnected.signal);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.once("close",()=>{if(!res.writableFinished) disconnected.abort(); void server.close();});
    try{await server.connect(transport);await transport.handleRequest(req,res);}
    catch{if(!res.headersSent)res.writeHead(500);res.end();}
  });
  http.listen(port,"127.0.0.1");
  return http;
}
