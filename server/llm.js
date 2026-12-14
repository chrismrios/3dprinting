// Calls the Claude Code CLI headless, so generation uses the existing Claude login (no API key).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function claudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const npmExe = join(process.env.APPDATA || "", "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
  return existsSync(npmExe) ? npmExe : "claude";
}

/** images: [{ mediaType, data(base64) }]. No tools, no MCP, no user settings. */
export function askClaude({ system, prompt, images = [], model = "sonnet", onText, signal, timeoutMs = 600000 }) {
  const cwd = join(tmpdir(), "print-studio");
  mkdirSync(cwd, { recursive: true });
  const args = [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--model", model, "--system-prompt", system, "--tools", "", "--strict-mcp-config", "--setting-sources", "",
    "--disable-slash-commands", "--no-session-persistence",
  ];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE(CODE$|_CODE_)/.test(k)));
  const content = [
    ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.data } })),
    { type: "text", text: prompt },
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin(), args, { cwd, env, windowsHide: true, signal, timeout: timeoutMs });
    let buffer = "", result = null, errors = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.type === "stream_event" && msg.event?.delta?.type === "text_delta") onText?.(msg.event.delta.text);
        if (msg.type === "result") result = msg;
      }
    });
    child.stderr.on("data", (d) => { errors = (errors + d).slice(-2000); });
    child.on("error", (e) => reject(e.name === "AbortError" ? new Error("cancelled") : new Error(`could not run Claude CLI: ${e.message}`)));
    child.on("close", (code) => {
      if (result && !result.is_error) resolve(result.result);
      else reject(new Error(result?.result || errors.trim() || `Claude CLI exited with code ${code}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
  });
}
