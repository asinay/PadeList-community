#!/usr/bin/env node
import readline from "node:readline/promises";
import { stdin as input, stderr as output } from "node:process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  getSessionFilePath,
  loadClubContext,
  signInWithEmailPassword,
  submitPollVote,
  updateLineupReplacement,
} from "./firebase.mjs";
import { registerPadeListTools } from "./tools.mjs";

async function promptHidden(promptText) {
  if (!process.stdin.isTTY) {
    const rl = readline.createInterface({ input, output });
    try {
      return await rl.question(promptText);
    } finally {
      rl.close();
    }
  }
  return new Promise((resolve) => {
    output.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (ch) => {
      if (ch.startsWith("\u001b")) return;
      for (const c of ch) {
        if (c === "\r" || c === "\n" || c === "\u0004") {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.removeListener("data", onData);
          output.write("\n");
          resolve(value);
          return;
        } else if (c === "\u0003") {
          stdin.setRawMode(Boolean(wasRaw));
          output.write("\n");
          process.exit(1);
        } else if (c === "\u007f" || c === "\b") {
          if (value.length > 0) value = value.slice(0, -1);
        } else {
          value += c;
        }
      }
    };
    stdin.on("data", onData);
  });
}

async function runLogin() {
  const rl = readline.createInterface({ input, output });
  let email = "";
  try {
    email = await rl.question("PadeList email: ");
  } finally {
    rl.close();
  }
  const password = await promptHidden("PadeList password: ");
  const session = await signInWithEmailPassword(email, password);
  console.error(`Signed in as ${session.email}. Session saved to ${getSessionFilePath()}`);
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === "login") {
    await runLogin();
    return;
  }

  const server = new McpServer({
    name: "padelist-mcp",
    version: "0.1.0",
  });
  registerPadeListTools(server, loadClubContext, {
    submitPollVote,
    updateLineupReplacement,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
