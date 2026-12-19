import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { auditTranscript } from "./guide-audit";

// Only fixed diagnostics can cross the private transcript boundary. Never
// attach the original error, process output, or a model-supplied subtype.
export class ReviewFailure extends Error {
  constructor(reason: string, readonly retryable = true) {
    super(reason);
  }
}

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
    if (child.error) {
      const code = (child.error as NodeJS.ErrnoException).code;
      if (code === "ETIMEDOUT") throw new ReviewFailure("reviewer timeout");
      if (code === "ENOBUFS") throw new ReviewFailure("reviewer output limit");
      throw new ReviewFailure("reviewer startup failed", false);
    }
    if (child.signal) throw new ReviewFailure("reviewer terminated by signal", false);
    const messages: Parameters<typeof auditTranscript>[0] = [];
    let resultSeen = false;
    for (const line of child.stdout.split("\n")) {
      if (!line.trim()) continue;
      const message: typeof messages[number] & { error?: string } = JSON.parse(line);
      if (typeof message?.type !== "string") throw new ReviewFailure("malformed reviewer message");
      if (message.type !== "assistant" && message.type !== "user" && message.type !== "result") continue;
      if (resultSeen) throw new ReviewFailure("unexpected message after result");
      if (message.type === "result") {
        resultSeen = true;
      } else {
        if (message.error === "authentication_failed") throw new ReviewFailure("reviewer authentication failed", false);
        if (message.error === "billing_error") throw new ReviewFailure("reviewer billing failure", false);
        if (message.error === "rate_limit") throw new ReviewFailure("reviewer rate limited", false);
        const blocks = message.message?.content;
        if (typeof blocks !== "string" && !Array.isArray(blocks)) throw new ReviewFailure("malformed reviewer message");
        if (Array.isArray(blocks)) {
          for (const block of blocks) {
            if (typeof block?.type !== "string") throw new ReviewFailure("malformed reviewer block");
            if (block.type === "tool_use" && !["Read", "Glob", "StructuredOutput"].includes(block.name ?? "")) {
              throw new ReviewFailure("unexpected reviewer tool", false);
            }
          }
        }
      }
      messages.push(message);
    }
    if (!resultSeen && child.status === 0) throw new ReviewFailure("missing model result");
    const transcript = auditTranscript(messages);
    if (transcript.result?.subtype === "error_max_structured_output_retries") {
      throw new ReviewFailure("structured output attempts exhausted");
    }
    if (child.status !== 0) throw new ReviewFailure(`reviewer exited with status ${child.status}`);
    if (!transcript.modelSucceeded) throw new ReviewFailure("unsuccessful model result");
    const output = transcript.result?.structured_output;
    if (!output || typeof output !== "object" || Array.isArray(output)) throw new ReviewFailure("missing structured output");
    return transcript;
  } catch (error) {
    if (error instanceof ReviewFailure) throw error;
    throw new ReviewFailure("invalid reviewer transcript");
  }
}
