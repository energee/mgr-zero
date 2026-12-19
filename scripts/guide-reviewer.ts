import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { auditTranscript } from "./guide-audit";

export function readReview(prompt: string, schema: string): ReturnType<typeof auditTranscript> {
  try {
    const home = process.env.HOME!;
    const env: NodeJS.ProcessEnv = { HOME: home, NODE_ENV: "production" };
    for (const key of ["PATH", "TMPDIR", "LANG", "LC_ALL", "CLAUDE_CODE_OAUTH_TOKEN"]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    const child = spawnSync(join(home, ".local/bin/claude"), [
      "--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--settings", ".github/claude-ci-settings.json", "--setting-sources", "user",
      "--permission-mode", "dontAsk", "--tools", "Read,Glob", "--allowedTools", "Read,Glob,StructuredOutput",
      "--model", "sonnet", "--effort", "high", "--json-schema", schema,
      // --bare disables OAuth. Exclude skills and external tools explicitly.
      "--disable-slash-commands", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--disallowedTools", "mcp__*",
    ], { input: prompt, encoding: "utf8", env, maxBuffer: 16 * 1024 * 1024, timeout: 600_000 });
    if (child.error || child.status !== 0) throw new Error();

    const messages: Parameters<typeof auditTranscript>[0] = [];
    let resultSeen = false;
    for (const line of child.stdout.split("\n")) {
      if (!line.trim()) continue;
      const message: Parameters<typeof auditTranscript>[0][number] = JSON.parse(line);
      if (!message || typeof message.type !== "string") throw new Error();
      if (message.type !== "assistant" && message.type !== "user" && message.type !== "result") continue;
      if (resultSeen) throw new Error();
      if (message.type === "result") {
        resultSeen = true;
      } else {
        const blocks = message.message?.content;
        if (typeof blocks !== "string" && !Array.isArray(blocks)) throw new Error();
        if (Array.isArray(blocks)) {
          for (const block of blocks) {
            if (!block || typeof block.type !== "string") throw new Error();
            if (block.type === "tool_use" && !["Read", "Glob", "StructuredOutput"].includes(block.name ?? "")) throw new Error();
          }
        }
      }
      messages.push(message);
    }
    if (!resultSeen) throw new Error();
    const transcript = auditTranscript(messages);
    const output = transcript.result?.structured_output;
    if (!transcript.modelSucceeded || !output || typeof output !== "object" || Array.isArray(output)) throw new Error();
    return transcript;
  } catch {
    // Subprocess errors and JSON parser messages can contain private source,
    // prompts, credentials or model output. Never attach the original error.
    throw new Error("Guide reviewer failed; accuracy unknown");
  }
}
