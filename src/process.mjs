import { spawn } from "node:child_process";

export function runProcess(command, args, options = {}) {
  const {
    cwd,
    env = process.env,
    timeoutMs = 120_000,
    input,
    maxOutputBytes = 8 * 1024 * 1024,
  } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const append = (target, chunk) => {
      const next = target + chunk.toString("utf8");
      return next.length > maxOutputBytes ? next.slice(-maxOutputBytes) : next;
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);
    child.stdout.on("data", chunk => { stdout = append(stdout, chunk); });
    child.stderr.on("data", chunk => { stderr = append(stderr, chunk); });
    child.on("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, signal, stdout, stderr });
    });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

export function parseCommand(commandText) {
  // Intentionally supports simple executable + arguments only; no shell operators.
  const parts = commandText.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  const args = parts.map(part => part.replace(/^"(.*)"$/, "$1"));
  if (!args.length || /[;&|<>`$]/.test(commandText)) {
    throw new Error(`Unsafe command syntax rejected: ${commandText}`);
  }
  return { command: args[0], args: args.slice(1) };
}
