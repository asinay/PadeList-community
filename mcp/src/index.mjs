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

async function runLogin() {
  const rl = readline.createInterface({ input, output });
  try {
    const email = await rl.question("PadeList email: ");
    const password = await rl.question("PadeList password: ");
    const session = await signInWithEmailPassword(email, password);
    console.error(`Signed in as ${session.email}. Session saved to ${getSessionFilePath()}`);
  } finally {
    rl.close();
  }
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
