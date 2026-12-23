import fs from "node:fs";
import path from "node:path";
import { loadConfig, validateConfig } from "./config.mjs";
import { startRun, generateReport } from "./runner.mjs";

function argValue(args, name, fallback = undefined) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

function usage() {
  console.log(`
Night Shift Tech Debt Agent

Commands:
  npm start -- start [--hours 6] [--interval 10] [--repo PATH]
  npm start -- resume --run-id RUN_ID
  npm start -- status --run-id RUN_ID
  npm start -- report --run-id RUN_ID
  npm start -- stop --run-id RUN_ID

Use a personal/disposable Git repository only. Never use employer code or secrets.
`);
}

const [command, ...args] = process.argv.slice(2);
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`Node.js 22.18.0 or later is required by Omega. Current version: ${process.versions.node}`);
  process.exit(1);
}
if (!command || command === "help" || command === "--help") {
  usage();
  process.exit(0);
}

if (command === "status" || command === "report" || command === "stop" || command === "resume") {
  const runId = argValue(args, "--run-id");
  if (!runId || !/^[a-zA-Z0-9-]+$/.test(runId)) {
    console.error("A valid --run-id is required.");
    process.exit(2);
  }
  const runDir = path.resolve("runs", runId);
  const stateFile = path.join(runDir, "state.json");
  if (!fs.existsSync(stateFile)) {
    console.error(`Run not found: ${runId}`);
    process.exit(2);
  }
  if (command === "status") {
    console.log(fs.readFileSync(stateFile, "utf8"));
    process.exit(0);
  }
  if (command === "stop") {
    fs.writeFileSync(path.join(runDir, "STOP"), new Date().toISOString());
    console.log(`Graceful stop requested for ${runId}.`);
    process.exit(0);
  }
  if (command === "report") {
    const report = await generateReport(runId);
    console.log(`Report written: ${report}`);
    process.exit(0);
  }
  const config = loadConfig();
  validateConfig(config);
  const result = await startRun(config, runId);
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

if (command === "start") {
  const config = loadConfig({
    hours: argValue(args, "--hours"),
    interval: argValue(args, "--interval"),
    repo: argValue(args, "--repo"),
  });
  validateConfig(config);
  const result = await startRun(config);
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

usage();
process.exit(2);
