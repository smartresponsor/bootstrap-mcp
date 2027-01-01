// Test-only harness: production CLI identity/environment checks are never
// relaxed. Separate local processes exercise the real IPC/HTTP logic, but this
// fixture does not claim a cross-UID/systemd isolation qualification.
import { readFileSync } from "node:fs";
import path from "node:path";

const [mode, socketPath] = process.argv.slice(2);
if (mode === "executor" || mode === "activated-executor") {
  const { createExecutionIpc } = await import("../../execution-ipc.mjs");
  const { createExecutor } = await import("../../execution-service.mjs");
  const { requireCloseOnExec, requireInheritedListener } = await import("../../service-identity.mjs");
  const server = createExecutionIpc(createExecutor());
  const listenTarget = mode === "activated-executor" ? {fd:requireInheritedListener()} : socketPath;
  server.listen(listenTarget, () => {
    requireCloseOnExec(mode === "activated-executor" ? 3 : server._handle.fd);
    process.stdout.write("READY\n");
  });
} else if (mode === "transport") {
  const { executeOverIpc } = await import("../../execution-ipc.mjs");
  const { startHttpTransport } = await import("../../http-transport.mjs");
  const token = readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY,"bootstrap-token"),"utf8");
  startHttpTransport({port:Number(process.env.AEQH_PORT),token,
    execute:(args,signal)=>executeOverIpc(socketPath,args,signal)});
} else throw Error("Unsupported test fixture");
