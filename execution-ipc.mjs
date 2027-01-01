import { createConnection, createServer } from "node:net";
import { executionInput } from "./execution-input.mjs";

const REQUEST_LIMIT = 65536;
const RESPONSE_LIMIT = 1048576;
const IO_GRACE_MS = 5000;

function frame(value, limit) {
  const data = Buffer.from(JSON.stringify(value), "utf8");
  if (!data.length || data.length > limit) throw Error("IPC frame outside limit");
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(data.length);
  return Buffer.concat([prefix, data]);
}

// One length-prefixed JSON value per connection. Trailing bytes, oversize
// frames and invalid JSON close the connection. We never transport raw HTTP
// headers, credentials, executable paths or caller-controlled environment.
function receive(socket, limit, dispatch, invalid) {
  let bytes = Buffer.alloc(0);
  let complete = false;
  socket.on("data", chunk => {
    if (complete || chunk.length > limit + 4 - bytes.length) return invalid();
    bytes = Buffer.concat([bytes, chunk]);
    if (bytes.length < 4) return;
    const length = bytes.readUInt32BE(0);
    if (length === 0 || length > limit || bytes.length > length + 4) return invalid();
    if (bytes.length !== length + 4) return;
    complete = true;
    let value;
    try { value = JSON.parse(bytes.subarray(4).toString("utf8")); }
    catch { invalid(); return; }
    bytes = Buffer.alloc(0);
    dispatch(value);
  });
}

export function createExecutionIpc(execute) {
  const server = createServer(socket => {
    const controller = new AbortController();
    const invalid = () => socket.destroy();
    socket.on("error", invalid);
    socket.once("close", () => controller.abort());
    socket.setTimeout(IO_GRACE_MS, invalid);
    receive(socket, REQUEST_LIMIT, async request => {
      socket.setTimeout(0);
      // Validate independently in the executor, before any command is admitted.
      const parsed = executionInput.safeParse(request);
      let result;
      try {
        result = parsed.success
          ? await execute(parsed.data, controller.signal)
          : {ok:false,status:"INVALID_INPUT",error:"Invalid IPC execution arguments"};
      } catch {
        result = {ok:false,status:"EXECUTOR_RESULT_UNKNOWN",error:"Execution result unavailable"};
      }
      if (socket.destroyed) return;
      try { socket.end(frame(result, RESPONSE_LIMIT)); }
      catch { invalid(); }
    }, invalid);
  });
  // At most 16 active jobs + 128 waiting jobs, and bounded handshake slack.
  server.maxConnections = 160;
  return server;
}

export function executeOverIpc(socketPath, raw, signal) {
  const parsed = executionInput.safeParse(raw);
  if (!parsed.success) return Promise.resolve({ok:false,status:"INVALID_INPUT",error:"Invalid execution arguments"});
  if (signal?.aborted) return Promise.resolve({ok:false,status:"CANCELLED"});
  let payload;
  try { payload = frame(parsed.data, REQUEST_LIMIT); }
  catch { return Promise.resolve({ok:false,status:"INVALID_INPUT",error:"IPC request exceeds size limit"}); }
  return new Promise(resolve => {
    let sent = false, completed = false, timer;
    const socket = createConnection({path:socketPath});
    const finish = result => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      socket.destroy();
      resolve(result);
    };
    const failure = () => finish(sent
      ? {ok:false,status:"EXECUTOR_RESULT_UNKNOWN",error:"Command may have started; do not replay blindly"}
      : {ok:false,status:"EXECUTOR_UNAVAILABLE",error:"Command not dispatched"});
    const abort = () => finish({ok:false,status:"CANCELLED"});
    socket.on("error", failure);
    socket.once("close", failure);
    signal?.addEventListener("abort", abort, {once:true});
    if (signal?.aborted) return abort();
    socket.once("connect", () => {
      if (completed) return;
      sent = true;
      socket.write(payload);
    });
    receive(socket, RESPONSE_LIMIT, result => {
      if (!result || Array.isArray(result) || typeof result !== "object" ||
          typeof result.ok !== "boolean" || typeof result.status !== "string") return failure();
      finish(result);
    }, failure);
    timer = setTimeout(failure, parsed.data.timeoutMs + 2 * IO_GRACE_MS);
  });
}
