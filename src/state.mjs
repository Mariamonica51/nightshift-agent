import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function createRunId() {
  return `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${crypto.randomBytes(3).toString("hex")}`;
}

export class RunState {
  constructor(runDir, initial = null) {
    this.runDir = runDir;
    this.file = path.join(runDir, "state.json");
    fs.mkdirSync(runDir, { recursive: true });
    this.data = initial ?? this.read() ?? null;
  }

  read() {
    if (!fs.existsSync(this.file)) return null;
    return JSON.parse(fs.readFileSync(this.file, "utf8"));
  }

  save(patch = {}) {
    this.data = {
      ...(this.data ?? {}),
      ...patch,
      updatedAt: new Date().toISOString(),
      sequence: (this.data?.sequence ?? 0) + 1,
    };
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2));
    fs.renameSync(temp, this.file);
    return this.data;
  }

  get() {
    return this.data;
  }
}
