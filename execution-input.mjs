import { z } from "zod";

export const executionInput = z.object({
  interpreter: z.enum(["bash", "python", "powershell"]),
  scriptPath: z.string().min(1).max(500).optional(),
  command: z.string().min(1).max(16384).optional(),
  cwd: z.string().max(500).optional().describe('Explicit workspace-relative working directory. Use "." only for intentionally workspace-wide execution.'),
  args: z.array(z.string().max(1000)).max(32).default([]),
  timeoutMs: z.number().int().min(1000).max(120000).default(30000)
}).strict();
