import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const serverPath = fileURLToPath(new URL('../native-server.mjs', import.meta.url));

for (const configured of [false, true]) {
  test(`execution forwards only configured SSH agent path (${configured})`, async () => {
    const socket = '/run/owner-agent-test/agent.sock';
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverPath, '--stdio'],
      env: {
        AEQH_WORKSPACE: workspace,
        AEQH_EXEC_HOME: workspace,
        AEQH_TEST_SECRET: 'synthetic-secret-not-for-child',
        ...(configured ? { SSH_AUTH_SOCK: socket } : {})
      }
    });
    const client = new Client({ name: 'agent-environment-test', version: '1.0.0' });
    try {
      await client.connect(transport);
      const result = await client.callTool({ name: 'execution', arguments: {
        interpreter: 'bash',
        cwd: '.',
        command: 'printf "%s\\n" "${SSH_AUTH_SOCK:-unset}" "${AEQH_TEST_SECRET:-unset}"',
        timeoutMs: 3000
      }});
      assert.equal(result.isError, false);
      const payload = JSON.parse(result.content[0].text);
      assert.equal(payload.ok, true);
      assert.equal(payload.stdout, `${configured ? socket : 'unset'}\nunset\n`);
    } finally {
      await client.close();
    }
  });
}
