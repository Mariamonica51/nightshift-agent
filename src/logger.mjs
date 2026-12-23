import fs from "node:fs";
import path from "node:path";

export class EventLogger {
  constructor(runDir) {
    this.runDir = runDir;
    fs.mkdirSync(runDir, { recursive: true });
    this.file = path.join(runDir, "events.jsonl");
  }

  log(event, details = {}) {
    const row = {
      timestamp: new Date().toISOString(),
      event,
      ...details,
    };
    fs.appendFileSync(this.file, `${JSON.stringify(row)}\n`, "utf8");
    const suffix = Object.keys(details).length ? ` ${JSON.stringify(details)}` : "";
    console.log(`[${row.timestamp}] ${event}${suffix}`);
    return row;
  }
}
