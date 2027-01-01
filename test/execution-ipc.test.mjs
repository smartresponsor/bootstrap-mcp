import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createConnection } from "node:net";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createExecutionIpc, executeOverIpc } from "../execution-ipc.mjs";
import { createExecutor } from "../execution-service.mjs";
import { requireCloseOnExec } from "../service-identity.mjs";

const args={interpreter:"bash",cwd:".",command:"printf ok",timeoutMs:3000};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const fixture=async t=>{
  const root=mkdtempSync(path.join(tmpdir(),"bootstrap-ipc-test-"));
  const socketPath=path.join(root,"executor.sock");
  const execute=createExecutor({workspace:root});
  const server=createExecutionIpc(execute);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(socketPath,resolve);});
  t.after(async()=>{await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
  return {root,socketPath,server};
};
function framed(obj) {
  const buf=Buffer.from(JSON.stringify(obj));
  const head=Buffer.alloc(4);head.writeUInt32BE(buf.length);
  return Buffer.concat([head,buf]);
}
async function sendRaw(socketPath, raw) {
  return new Promise((resolve,reject)=>{
    const socket=createConnection(socketPath);
    const chunks=[];
    socket.once("connect",()=>socket.write(raw));
    socket.on("data",c=>chunks.push(c));
    socket.once("error",err=>err.code==="ECONNRESET"?resolve(Buffer.concat(chunks)):reject(err));
    socket.once("close",()=>resolve(Buffer.concat(chunks)));
  });
}

test("IPC independently validates request, rejects privilege/env injection",async t=>{
  const {root,socketPath}=await fixture(t);
  const bad = framed({...args,command:"touch must-not-exist",env:{CREDENTIALS_DIRECTORY:"/not-allowed"},exe:"/usr/bin/sh"});
  const result=await sendRaw(socketPath,bad);
  assert.equal(JSON.parse(result.subarray(4)).status,"INVALID_INPUT");
  assert.equal(existsSync(path.join(root,"must-not-exist")),false);
  const good=await executeOverIpc(socketPath,args);
  assert.equal(good.stdout,"ok");
  assert.equal(good.ok,true);
});

test("invalid framing does not dispatch and healthy IPC recovers",async t=>{
  const {root,socketPath}=await fixture(t);
  const oversized=Buffer.alloc(4);oversized.writeUInt32BE(65537);
  assert.equal((await sendRaw(socketPath,oversized)).length,0);
  const malformed=Buffer.from([0,0,0,1,0x7b]);
  assert.equal((await sendRaw(socketPath,malformed)).length,0);
  const trailing=Buffer.concat([framed({...args,command:"touch unexpected"}),Buffer.from([0])]);
  assert.equal((await sendRaw(socketPath,trailing)).length,0);
  assert.equal(existsSync(path.join(root,"unexpected")),false);
  assert.equal((await executeOverIpc(socketPath,args)).stdout,"ok");
});

test("IPC failure never falls back to a local command",async t=>{
  const root=mkdtempSync(path.join(tmpdir(),"bootstrap-no-fallback-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const result=await executeOverIpc(path.join(root,"missing.sock"),{...args,command:"touch "+path.join(root,"unexpected")});
  assert.equal(result.status,"EXECUTOR_UNAVAILABLE");
  assert.equal(existsSync(path.join(root,"unexpected")),false);
});

test("listener is close-on-exec and its socket inode is not inherited by command",async t=>{
  const {server,socketPath}=await fixture(t);
  const fd=server._handle.fd;
  requireCloseOnExec(fd);
  const inode=readlinkSync("/proc/self/fd/"+fd);
  const result=await executeOverIpc(socketPath,{interpreter:"python",cwd:".",timeoutMs:3000,
    command:"import os,json\npaths=[]\nfor fd in os.listdir('/proc/self/fd'):\n try: paths.append(os.readlink('/proc/self/fd/'+fd))\n except OSError: pass\nprint(json.dumps(paths))"});
  assert.equal(result.ok,true);
  assert.ok(!JSON.parse(result.stdout).includes(inode));
});

test("public HTTP and socket activation entrypoints refuse a normal engineering login",t=>{
  const root=mkdtempSync(path.join(tmpdir(),"bootstrap-identity-test-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(path.join(root,"bootstrap-token"),"a".repeat(64),{mode:0o600});
  const run=(file,...argv)=>spawnSync(process.execPath,[fileURLToPath(new URL("../"+file,import.meta.url)),...argv],
    {env:{PATH:"/usr/bin:/bin",AEQH_WORKSPACE:root,CREDENTIALS_DIRECTORY:root},encoding:"utf8",timeout:3000});
  const transport=run("native-server.mjs","--http");
  assert.notEqual(transport.status,0);
  assert.match(transport.stderr,/Dedicated non-administrator service identity required|Private transport-owned executor socket required/);
  const execution=run("native-executor.mjs");
  assert.notEqual(execution.status,0);
  assert.match(execution.stderr,/Dedicated non-administrator service identity required|Executor may not receive service credentials/);
  const stdio=run("native-server.mjs","--stdio");
  assert.notEqual(stdio.status,0);
  assert.match(stdio.stderr,/STDIO cannot run in credential-bearing service/);
});

test("activation descriptor fixture preserves CLOEXEC and tool execution", async t => {
  const {spawn} = await import("node:child_process");
  const root=mkdtempSync(path.join(tmpdir(),"bootstrap-activation-test-"));
  const socketPath=path.join(root,"executor.sock");
  const fixture=fileURLToPath(new URL("./fixtures/http-ipc-fixture.mjs",import.meta.url));
  const launcher="import os,socket,sys\ns=socket.socket(socket.AF_UNIX);s.bind(sys.argv[2]);s.listen(16)\nif s.fileno()!=3: os.dup2(s.fileno(),3)\nos.set_inheritable(3,True)\nenv=dict(os.environ,LISTEN_PID=str(os.getpid()),LISTEN_FDS='1',LISTEN_FDNAMES='execution')\nos.execve(sys.argv[1],[sys.argv[1],sys.argv[3],'activated-executor',sys.argv[2]],env)";
  const proc=spawn("/usr/bin/python3",["-I","-B","-c",launcher,process.execPath,socketPath,fixture],
    {env:{PATH:"/usr/bin:/bin",AEQH_WORKSPACE:root},stdio:["ignore","pipe","inherit"]});
  const closed=new Promise(r=>proc.once("close",r));
  t.after(async()=>{proc.kill("SIGKILL");await closed;rmSync(root,{recursive:true,force:true});});
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("activation fixture timeout")),5000);
    proc.stdout.once("data",value=>{clearTimeout(timer);assert.equal(value.toString(),"READY\n");resolve();});
    proc.once("exit",()=>{clearTimeout(timer);reject(Error("activation fixture exited"));});
  });
  const inode=readlinkSync("/proc/"+proc.pid+"/fd/3");
  const result=await executeOverIpc(socketPath,{interpreter:"python",cwd:".",timeoutMs:3000,
    command:"import os,json\npaths=[]\nfor fd in os.listdir('/proc/self/fd'):\n try: paths.append(os.readlink('/proc/self/fd/'+fd))\n except OSError: pass\nprint(json.dumps(paths))"});
  assert.equal(result.ok,true);
  assert.ok(!JSON.parse(result.stdout).includes(inode));
});
