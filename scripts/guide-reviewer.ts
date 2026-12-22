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

type Messages = Parameters<typeof auditTranscript>[0];
const reviewerTools = ["Read", "Glob", "StructuredOutput"];

// Never publish a model-supplied tool name, including private MCP server names.
function toolLabel(name: string) {
  if (["Grep", "Bash", "Edit", "Write", "ToolSearch", "TodoWrite", "Agent", "WebSearch", "WebFetch"].includes(name)) return name;
  return name.startsWith("mcp__") ? "MCP" : "unknown";
}

// tool_use records a request, not execution. The CLI reports missing tools
// as errors without adding them to permission_denials.
function rejectedTools(messages: Messages, tools: Set<string> | undefined) {
  const denials = messages.at(-1)?.permission_denials;
  const ids = new Set<string>();
  const results = new Set<string>();
  const pending = new Map<string, string>();
  const rejected = new Set<string>();
  for (const { type, message } of messages) {
    if (!Array.isArray(message?.content)) continue;
    for (const block of message.content) {
      if (block.type === "tool_use") {
        const { id, name } = block;
        if (type !== "assistant" || typeof id !== "string" || !id || ids.has(id) || results.has(id) || typeof name !== "string" || !name) {
          throw new ReviewFailure("ambiguous reviewer tool request", false);
        }
        ids.add(id);
        if (!reviewerTools.includes(name)) pending.set(id, name);
      }
      if (type !== "user" || block.type !== "tool_result" || !block.tool_use_id) continue;
      const id = block.tool_use_id;
      if (results.has(id)) throw new ReviewFailure("duplicate reviewer tool result", false);
      results.add(id);
      const name = pending.get(id);
      if (!name) continue;
      const label = toolLabel(name);
      const denied = Array.isArray(denials) && denials.some(entry => entry && typeof entry === "object"
        && "tool_use_id" in entry && entry.tool_use_id === id && "tool_name" in entry && entry.tool_name === name);
      const prefix = `<tool_use_error>Error: No such tool available: ${name}`;
      const unavailable = tools?.has(name) === false && (block.content === `${prefix}</tool_use_error>`
        || block.content === `${prefix}. ${name} is disabled for this session, in subagents as well as here.</tool_use_error>`);
      if (block.is_error !== true || !(denied || unavailable)) {
        throw new ReviewFailure(`unexpected reviewer tool (${label}): rejection not established`, false);
      }
      pending.delete(id);
      rejected.add(`${label} ${denied ? "denied" : "unavailable"}`);
    }
  }
  for (const name of pending.values()) {
    throw new ReviewFailure(`unexpected reviewer tool (${toolLabel(name)}): missing result`, false);
  }
  return [...rejected];
}

// Exact IDs: the installed CLI decides what the bare aliases mean.
const MODEL_IDS = { sonnet: "claude-sonnet-5-6", opus: "claude-opus-5-6" };

export type ReviewMeter = { model: "sonnet" | "opus"; calls: number; costUsd: number | null };

export function readReview(prompt: string, schema: string, meter?: ReviewMeter) {
  let cost: number | undefined;
  try {
    const home = process.env.HOME!;
    const env: NodeJS.ProcessEnv = { HOME: home, NODE_ENV: "production" };
    // The macOS CLI needs the account name to find its own Keychain login.
    if (process.platform === "darwin" && process.env.USER) env.USER = process.env.USER;
    for (const key of ["PATH", "TMPDIR", "LANG", "LC_ALL", "CLAUDE_CODE_OAUTH_TOKEN"]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    const child = spawnSync(join(home, ".local/bin/claude"), [
      "--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--settings", ".github/claude-ci-settings.json", "--setting-sources", "user",
      "--permission-mode", "dontAsk", "--tools", "Read,Glob", "--allowedTools", "Read,Glob,StructuredOutput",
      "--model", MODEL_IDS[meter?.model ?? "sonnet"], "--effort", "high", "--json-schema", schema,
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
    const messages: Messages = [];
    let tools: Set<string> | undefined;
    let resultSeen = false;
    for (const line of child.stdout.split("\n")) {
      if (!line.trim()) continue;
      const message: Messages[number] & { error?: string; tools?: unknown } = JSON.parse(line);
      if (typeof message?.type !== "string") throw new ReviewFailure("malformed reviewer message");
      if (message.type === "system" && message.subtype === "init" && !messages.length
        && Array.isArray(message.tools) && message.tools.every(name => typeof name === "string")) {
        tools = new Set(message.tools);
      }
      if (message.type !== "assistant" && message.type !== "user" && message.type !== "result") continue;
      if (resultSeen) throw new ReviewFailure("unexpected message after result");
      if (message.type === "result") {
        resultSeen = true;
        if ("total_cost_usd" in message && typeof message.total_cost_usd === "number"
          && Number.isFinite(message.total_cost_usd) && message.total_cost_usd >= 0) cost = message.total_cost_usd;
      } else {
        if (message.error === "authentication_failed") throw new ReviewFailure("reviewer authentication failed", false);
        if (message.error === "billing_error") throw new ReviewFailure("reviewer billing failure", false);
        if (message.error === "rate_limit") throw new ReviewFailure("reviewer rate limited", false);
        const blocks = message.message?.content;
        if (typeof blocks !== "string" && !Array.isArray(blocks)) throw new ReviewFailure("malformed reviewer message");
        if (Array.isArray(blocks)) {
          for (const block of blocks) {
            if (typeof block?.type !== "string") throw new ReviewFailure("malformed reviewer block");
          }
        }
      }
      messages.push(message);
    }
    const rejected = rejectedTools(messages, tools);
    if (!resultSeen && child.status === 0) throw new ReviewFailure("missing model result");
    const transcript = auditTranscript(messages);
    if (transcript.result?.subtype === "error_max_structured_output_retries") {
      throw new ReviewFailure("structured output attempts exhausted");
    }
    if (child.status !== 0) throw new ReviewFailure(`reviewer exited with status ${child.status}`);
    if (!transcript.modelSucceeded) throw new ReviewFailure("unsuccessful model result");
    const output = transcript.result?.structured_output;
    if (!output || typeof output !== "object" || Array.isArray(output)) throw new ReviewFailure("missing structured output");
    return { ...transcript, rejected };
  } catch (error) {
    if (error instanceof ReviewFailure) throw error;
    throw new ReviewFailure("invalid reviewer transcript");
  } finally {
    if (meter) {
      meter.calls++;
      // A failed or unmetered call makes the whole estimate unknown, not free.
      meter.costUsd = meter.costUsd === null || cost === undefined ? null : meter.costUsd + cost;
    }
  }
}
