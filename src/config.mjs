import "dotenv/config";
import path from "node:path";

const bool = (value, fallback = false) =>
  value === undefined || value === "" ? fallback : String(value).toLowerCase() === "true";

const num = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export function loadConfig(overrides = {}) {
  const repoPath = path.resolve(overrides.repo ?? process.env.REPOSITORY_PATH ?? "./sample-repo");
  const config = {
    repoPath,
    baseBranch: overrides.baseBranch ?? process.env.BASE_BRANCH ?? "main",
    branchPrefix: process.env.WORK_BRANCH_PREFIX ?? "nightshift",
    sonarHost: (process.env.SONAR_HOST_URL ?? "https://sonarcloud.io").replace(/\/$/, ""),
    sonarToken: process.env.SONAR_TOKEN ?? "",
    sonarOrganization: process.env.SONAR_ORGANIZATION ?? "",
    sonarCloudRegion: process.env.SONAR_CLOUD_REGION ?? "us",
    sonarProjectKey: process.env.SONAR_PROJECT_KEY ?? "",
    sonarMinSeverity: process.env.SONAR_MIN_SEVERITY ?? "MINOR",
    sonarIssueTypes: (process.env.SONAR_ISSUE_TYPES ?? "BUG,CODE_SMELL").split(",").map(x => x.trim()).filter(Boolean),
    sonarScannerBin: process.env.SONAR_SCANNER_BIN ?? "sonar-scanner",
    sonarGateTimeoutSeconds: num(process.env.SONAR_GATE_TIMEOUT_SECONDS, 300),
    sonarGatePollSeconds: num(process.env.SONAR_GATE_POLL_SECONDS, 10),
    tirionBin: process.env.TIRION_BIN ?? "tirion",
    tirionTimeoutSeconds: num(process.env.TIRION_TIMEOUT_SECONDS, 900),
    omegaModel: process.env.OMEGA_MODEL ?? "openai:gpt-4o-mini",
    durationHours: num(overrides.hours ?? process.env.RUN_DURATION_HOURS, 6),
    cycleIntervalMinutes: num(overrides.interval ?? process.env.CYCLE_INTERVAL_MINUTES, 10),
    maxTasksPerRun: num(process.env.MAX_TASKS_PER_RUN, 20),
    maxRetriesPerTask: num(process.env.MAX_RETRIES_PER_TASK, 2),
    maxChangedFiles: num(process.env.MAX_CHANGED_FILES_PER_TASK, 5),
    maxChangedLines: num(process.env.MAX_CHANGED_LINES_PER_TASK, 150),
    maxIssuesPerScan: num(process.env.MAX_ISSUES_PER_SCAN, 50),
    testCommand: process.env.TEST_COMMAND ?? "npm test",
    lintCommand: process.env.LINT_COMMAND ?? "",
    pushWorkBranch: bool(process.env.PUSH_WORK_BRANCH, false),
    modelCallsPerCycle: num(process.env.MAX_MODEL_CALLS_PER_CYCLE, 4),
  };
  return config;
}

export function validateConfig(config) {
  const missing = [];
  if (!config.sonarToken) missing.push("SONAR_TOKEN");
  if (!config.sonarProjectKey) missing.push("SONAR_PROJECT_KEY");
  if (!config.sonarOrganization) missing.push("SONAR_ORGANIZATION");
  if (!process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY &&
      !process.env.GEMINI_API_KEY && !process.env.OLLAMA_HOST &&
      !process.env.OPENROUTER_API_KEY && !process.env.DEEPSEEK_API_KEY &&
      !process.env.GROQ_API_KEY && !process.env.MISTRAL_API_KEY) {
    // Omega may also have credentials saved by `omega setup`; do not block that case.
    console.warn("[config] No common model key variable found; relying on credentials saved by `omega setup`.");
  }
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}. Copy .env.example to .env and configure it.`);
  }
}
