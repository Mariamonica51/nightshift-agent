import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventLogger } from "./logger.mjs";
import { RunState, createRunId } from "./state.mjs";
import { runProcess, parseCommand } from "./process.mjs";
import { validateChangedPaths, parseDiffStat } from "./safety.mjs";
import { fetchIssues, getQualityGate, runSonarAnalysis } from "./sonar.mjs";
import { OmegaCrew } from "./omega.mjs";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = value => crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);

async function git(repoPath, args, allowedCodes = [0]) {
  const result = await runProcess("git", args, { cwd: repoPath, timeoutMs: 60_000 });
  if (!allowedCodes.includes(result.code)) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

async function prepareBranch(config, runId, state, logger) {
  const repo = config.repoPath;
  if (!fs.existsSync(path.join(repo, ".git"))) throw new Error(`REPOSITORY_PATH is not a Git repository: ${repo}`);
  const currentBranch = await git(repo, ["branch", "--show-current"]);
  const branch = state.get()?.branchName ?? `${config.branchPrefix}/${runId}`;
  const status = await git(repo, ["status", "--porcelain"]);
  if (status && !state.get()?.branchName) {
    throw new Error("Target repository has uncommitted changes. Commit/stash them before starting; the agent will not overwrite a dirty workspace.");
  }
  if (currentBranch === config.baseBranch && !state.get()?.branchName) {
    await git(repo, ["switch", "-c", branch]);
  } else if (currentBranch !== branch) {
    const existing = await git(repo, ["branch", "--list", branch]);
    if (existing) await git(repo, ["switch", branch]);
    else if (currentBranch === config.baseBranch) await git(repo, ["switch", "-c", branch]);
    else throw new Error(`Expected branch ${config.baseBranch} or ${branch}, found ${currentBranch}.`);
  }
  logger.log("git.work_branch.ready", { branch, baseBranch: config.baseBranch });
  state.save({ branchName: branch, repoPath: repo });
  return branch;
}

async function tirionFix(config, issue, repoPath, logger) {
  const prompt = [
    "You are fixing ONE bounded SonarQube issue in this repository.",
    "Make the smallest safe code change that resolves the issue.",
    "Do not change secrets, authentication, authorisation, payment logic, CI/CD, infrastructure, deployment, dependencies or generated/vendor files.",
    "Do not edit files outside src/, app/, lib/, tests/, test/ or __tests__/.",
    "Do not run destructive commands, do not commit, do not push, and do not merge.",
    "Run no tests; the orchestrator will run the configured test command.",
    "If the issue cannot be safely fixed with a small local change, make no changes and explain why.",
    `SonarQube issue: ${JSON.stringify(issue)}`,
    "Inspect relevant code before editing. At the end, explain the exact files changed and why."
  ].join("\n\n");

  const args = [
    "--prompt", prompt,
    "--cd", repoPath,
    "--format", "result-json",
    "--prompt-permission-mode", "fail-on-ask",
    "--timeout", String(config.tirionTimeoutSeconds),
  ];
  logger.log("tirion.fix.started", { issueFingerprint: issue.fingerprint, file: issue.file, line: issue.line });
  const result = await runProcess(config.tirionBin, args, {
    cwd: repoPath,
    env: {
      ...process.env,
      TIRION_VORTEX_TOKEN: config.sonarToken,
      TIRION_VORTEX_CLOUD: config.sonarCloudRegion,
      TIRION_VORTEX_ORGANIZATION: config.sonarOrganization,
      TIRION_VORTEX_PROJECT: config.sonarProjectKey,
    },
    timeoutMs: (config.tirionTimeoutSeconds + 30) * 1000,
    maxOutputBytes: 5 * 1024 * 1024,
  });
  if (result.code !== 0) {
    throw new Error(`Tirion exited with ${result.code}: ${result.stderr.slice(-1000)} ${result.stdout.slice(-500)}`);
  }
  let parsed;
  try { parsed = JSON.parse(result.stdout); }
  catch { parsed = { final_text: result.stdout }; }
  logger.log("tirion.fix.completed", {
    issueFingerprint: issue.fingerprint,
    outcome: parsed.outcome ?? "completed",
    sessionId: parsed.session_id ?? null,
  });
  return parsed.final_text ?? result.stdout;
}

async function runConfiguredCommand(commandText, cwd, label, logger) {
  if (!commandText) return { ok: true, skipped: true, output: "Not configured" };
  const { command, args } = parseCommand(commandText);
  logger.log(`${label}.started`, { command, args });
  const result = await runProcess(command, args, { cwd, timeoutMs: 10 * 60_000 });
  logger.log(`${label}.completed`, { exitCode: result.code, stderrTail: result.stderr.slice(-500) });
  return { ok: result.code === 0, exitCode: result.code, output: result.stdout.slice(-3000), error: result.stderr.slice(-3000) };
}

async function changedFiles(repoPath) {
  const output = await git(repoPath, ["diff", "--name-only", "HEAD"]);
  return output ? output.split("\n").filter(Boolean) : [];
}

async function getDiffStat(repoPath) {
  return git(repoPath, ["diff", "--stat", "HEAD"]);
}

function parseJsonFromAgent(content) {
  const text = String(content).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error(`Omega agent did not return JSON: ${text.slice(0, 500)}`);
  return JSON.parse(text.slice(start, end + 1));
}

async function pushBranchIfEnabled(config, repoPath, branch, logger) {
  if (!config.pushWorkBranch) return;
  logger.log("git.push.started", { branch });
  await git(repoPath, ["push", "-u", "origin", branch]);
  logger.log("git.push.completed", { branch });
}

async function processOneCycle({ config, state, logger, omega, runId, branch }) {
  const issues = await fetchIssues(config);
  logger.log("sonarqube.issues.fetched", { count: issues.length });
  if (!issues.length) return { attempted: 0, completed: 0, message: "No eligible unresolved SonarQube issues." };

  const alreadyDone = new Set(state.get()?.completedFingerprints ?? []);
  const deferred = new Set(state.get()?.deferredFingerprints ?? []);
  const candidates = issues.filter(issue => !alreadyDone.has(issue.fingerprint) && !deferred.has(issue.fingerprint));
  if (!candidates.length) return { attempted: 0, completed: 0, message: "No new eligible issues." };

  const triageText = await omega.runRole("triage", candidates, runId);
  const triage = parseJsonFromAgent(triageText);
  const prioritizationText = await omega.runRole("prioritize", {
    issues: candidates,
    triage: triage.items ?? [],
    policy: "Only choose low-risk, localised code smell or bug issues. Never choose security or sensitive code.",
  }, runId);
  const plan = parseJsonFromAgent(prioritizationText);
  if (!plan.selectedFingerprint) {
    logger.log("agent.no_safe_issue", { reason: plan.reason ?? "No issue passed conservative triage." });
    return { attempted: 0, completed: 0, message: "No safe issue selected; human review required." };
  }

  const issue = candidates.find(item => item.fingerprint === plan.selectedFingerprint);
  if (!issue) throw new Error("Omega selected an issue fingerprint that was not in the input set.");
  const triageItem = (triage.items ?? []).find(item => item.fingerprint === issue.fingerprint);
  if (triageItem && (triageItem.safeToAttempt !== true || triageItem.risk !== "low")) {
    logger.log("agent.issue_rejected_by_policy", { fingerprint: issue.fingerprint, triage: triageItem });
    return { attempted: 0, completed: 0, message: "Omega triage marked the selected issue unsafe." };
  }
  if (issue.type === "VULNERABILITY" || issue.type === "SECURITY_HOTSPOT" || /security|secret|auth|credential|payment|token/i.test(`${issue.rule} ${issue.file} ${issue.message}`)) {
    logger.log("safety.issue_blocked", { fingerprint: issue.fingerprint, rule: issue.rule });
    return { attempted: 0, completed: 0, message: "Issue matched a sensitive-code safety rule." };
  }

  const taskId = hash(issue.fingerprint);
  const completed = state.get()?.completedFingerprints ?? [];
  const lastCommitMessage = await git(config.repoPath, ["log", "-1", "--format=%B"]);
  if (lastCommitMessage.includes(`[nightshift-task:${taskId}]`)) {
    state.save({
      completedFingerprints: [...new Set([...completed, issue.fingerprint])],
      completedTasks: (state.get()?.completedTasks ?? 0) + 1,
      activeTask: null,
      lastStep: "commit_reconciled_after_restart",
    });
    logger.log("recovery.commit_reconciled", { taskId, issueFingerprint: issue.fingerprint });
    return { attempted: 1, completed: 1, message: "Recovered completion from the task marker in the latest Git commit." };
  }
  state.save({
    activeTask: { taskId, fingerprint: issue.fingerprint, issue, status: "IMPLEMENTING", startedAt: new Date().toISOString() },
    lastStep: "before_tirion",
  });
  logger.log("task.claimed", { taskId, issue: issue.message, file: issue.file, severity: issue.severity });

  let tirionSummary = "";
  const existingFiles = await changedFiles(config.repoPath);
  if (existingFiles.length) {
    logger.log("recovery.dirty_diff_detected", { files: existingFiles, action: "validate_existing_patch" });
    tirionSummary = "Recovered existing uncommitted patch after process interruption; validating it rather than rerunning Tirion.";
  } else {
    tirionSummary = await tirionFix(config, issue, config.repoPath, logger);
  }

  const files = await changedFiles(config.repoPath);
  const pathCheck = validateChangedPaths(files);
  const stat = parseDiffStat(await getDiffStat(config.repoPath));
  const sizeOk = stat.files <= config.maxChangedFiles && stat.changedLines <= config.maxChangedLines;
  if (!files.length) {
    state.save({ activeTask: { taskId, fingerprint: issue.fingerprint, status: "NEEDS_HUMAN_REVIEW" }, deferredFingerprints: [...new Set([...(state.get()?.deferredFingerprints ?? []), issue.fingerprint])], lastStep: "no_patch" });
    logger.log("task.no_patch", { taskId, tirionSummary: String(tirionSummary).slice(0, 700) });
    return { attempted: 1, completed: 0, message: "Tirion made no code changes; sent for human review." };
  }
  if (!pathCheck.ok || !sizeOk) {
    state.save({ activeTask: { taskId, fingerprint: issue.fingerprint, status: "NEEDS_HUMAN_REVIEW" }, deferredFingerprints: [...new Set([...(state.get()?.deferredFingerprints ?? []), issue.fingerprint])], lastStep: "diff_rejected" });
    logger.log("safety.diff_rejected", { taskId, rejectedPaths: pathCheck.rejected, diffStat: stat, sizeOk });
    return { attempted: 1, completed: 0, message: "Diff exceeded safety policy; human review required." };
  }

  state.save({ activeTask: { taskId, fingerprint: issue.fingerprint, status: "VALIDATING" }, lastStep: "tests" });
  const tests = await runConfiguredCommand(config.testCommand, config.repoPath, "tests", logger);
  const lint = await runConfiguredCommand(config.lintCommand, config.repoPath, "lint", logger);
  if (!tests.ok || !lint.ok) {
    state.save({ activeTask: { taskId, fingerprint: issue.fingerprint, status: "NEEDS_HUMAN_REVIEW" }, deferredFingerprints: [...new Set([...(state.get()?.deferredFingerprints ?? []), issue.fingerprint])], lastStep: "tests_failed" });
    logger.log("task.validation_failed", { taskId, testsOk: tests.ok, lintOk: lint.ok });
    return { attempted: 1, completed: 0, message: "Tests/lint failed; patch retained on work branch for review." };
  }

  state.save({ lastStep: "sonarqube_analysis" });
  const sonar = await runSonarAnalysis(config, config.repoPath, branch, logger);
  const evidence = {
    taskId,
    issueFingerprint: issue.fingerprint,
    diffFiles: files,
    diffStat: stat,
    tests: { ok: tests.ok, output: tests.output },
    lint: { ok: lint.ok, output: lint.output },
    sonarQualityGate: sonar.status,
  };
  const validatorText = await omega.runRole("validate", evidence, runId);
  const decision = parseJsonFromAgent(validatorText);
  if (decision.decision !== "PASS" || sonar.status !== "OK") {
    state.save({ activeTask: { taskId, fingerprint: issue.fingerprint, status: "NEEDS_HUMAN_REVIEW" }, deferredFingerprints: [...new Set([...(state.get()?.deferredFingerprints ?? []), issue.fingerprint])], lastStep: "validator_rejected" });
    logger.log("task.needs_human_review", { taskId, decision, sonarGate: sonar.status });
    return { attempted: 1, completed: 0, message: "Independent validation did not pass; human review required." };
  }

  await git(config.repoPath, ["add", "--", ...files]);
  await git(config.repoPath, ["commit", "-m", `fix: address SonarQube issue ${issue.rule} [nightshift-task:${taskId}]`]);
  const commitSha = await git(config.repoPath, ["rev-parse", "HEAD"]);
  await pushBranchIfEnabled(config, config.repoPath, branch, logger);

  const fingerprints = [...new Set([...completed, issue.fingerprint])];
  state.save({
    completedFingerprints: fingerprints,
    completedTasks: (state.get()?.completedTasks ?? 0) + 1,
    activeTask: null,
    lastStep: "task_completed",
    lastCommit: commitSha,
  });
  logger.log("task.completed", { taskId, commitSha, issueFingerprint: issue.fingerprint, sonarGate: sonar.status });
  return { attempted: 1, completed: 1, message: `Fixed and validated ${issue.rule} in ${files.length} file(s).` };
}

export async function startRun(config, existingRunId = null) {
  const runId = existingRunId ?? createRunId();
  const runDir = path.resolve("runs", runId);
  if (existingRunId) {
    try { fs.unlinkSync(path.join(runDir, "STOP")); } catch {}
  }
  const logger = new EventLogger(runDir);
  const state = new RunState(runDir);
  const previous = state.get();
  const startedAt = previous?.startedAt ?? new Date().toISOString();
  const omega = new OmegaCrew(config, process.cwd(), logger);

  logger.log(existingRunId ? "run.resume.requested" : "run.created", { runId, repoPath: config.repoPath });
  const branch = await prepareBranch(config, runId, state, logger);
  const targetHours = previous?.targetDurationHours ?? config.durationHours;
  const endAt = new Date(startedAt).getTime() + targetHours * 60 * 60 * 1000;
  state.save({
    runId,
    status: "RUNNING",
    startedAt,
    targetDurationHours: targetHours,
    branchName: branch,
    repoPath: config.repoPath,
    completedTasks: previous?.completedTasks ?? 0,
    completedFingerprints: previous?.completedFingerprints ?? [],
    recoveredAt: existingRunId ? new Date().toISOString() : null,
  });
  if (existingRunId) logger.log("run.recovered", { runId, lastStep: state.get()?.lastStep, completedTasks: state.get()?.completedTasks });

  let cycle = state.get()?.cycleCount ?? 0;
  while (Date.now() < endAt && (state.get()?.completedTasks ?? 0) < config.maxTasksPerRun) {
    if (fs.existsSync(path.join(runDir, "STOP"))) {
      logger.log("run.stop_requested");
      break;
    }
    cycle += 1;
    state.save({ cycleCount: cycle, lastHeartbeatAt: new Date().toISOString(), status: "RUNNING" });
    logger.log("cycle.started", { cycle, elapsedHours: Number(((Date.now() - new Date(startedAt).getTime()) / 3600000).toFixed(3)) });
    try {
      const result = await processOneCycle({ config, state, logger, omega, runId, branch });
      logger.log("cycle.completed", { cycle, ...result });
    } catch (error) {
      logger.log("cycle.failed", { cycle, error: error.message });
      state.save({ lastError: error.message, lastStep: "cycle_failed" });
      const failures = (state.get()?.consecutiveFailures ?? 0) + 1;
      state.save({ consecutiveFailures: failures });
      if (failures >= config.maxRetriesPerTask + 1) {
        logger.log("run.paused_after_repeated_failures", { failures });
        state.save({ status: "PAUSED" });
        break;
      }
    }
    state.save({ consecutiveFailures: 0, lastHeartbeatAt: new Date().toISOString() });
    const remaining = endAt - Date.now();
    if (remaining > 0) {
      const waitMs = Math.min(config.cycleIntervalMinutes * 60_000, remaining);
      logger.log("cycle.sleep", { sleepMs: waitMs });
      await sleep(waitMs);
    }
  }

  const finalStatus = fs.existsSync(path.join(runDir, "STOP")) ? "STOPPED" :
    Date.now() >= endAt ? "COMPLETED" : state.get()?.status === "PAUSED" ? "PAUSED" : "COMPLETED";
  state.save({ status: finalStatus, endedAt: new Date().toISOString() });
  await generateReport(runId, logger, state, omega, config);
  logger.log("run.finished", { runId, status: finalStatus, completedTasks: state.get()?.completedTasks ?? 0 });
  return { runId, status: finalStatus, reportPath: path.join(runDir, "morning-report.md") };
}

export async function generateReport(runId, logger = null, state = null, omega = null, config = null) {
  const runDir = path.resolve("runs", runId);
  const stateData = state?.get() ?? JSON.parse(await (await import("node:fs/promises")).readFile(path.join(runDir, "state.json"), "utf8"));
  const events = (await (await import("node:fs/promises")).readFile(path.join(runDir, "events.jsonl"), "utf8"))
    .split("\n").filter(Boolean).map(line => JSON.parse(line));
  const summary = {
    runId,
    status: stateData.status,
    startedAt: stateData.startedAt,
    endedAt: stateData.endedAt ?? null,
    targetDurationHours: stateData.targetDurationHours,
    completedTasks: stateData.completedTasks ?? 0,
    cycleCount: stateData.cycleCount ?? 0,
    lastError: stateData.lastError ?? null,
    events: events.slice(-100),
  };
  let narrative = "";
  if (omega && config) {
    try { narrative = await omega.runRole("report", summary, runId); }
    catch (error) { logger?.log("report.agent_failed", { error: error.message }); }
  }
  const completed = events.filter(event => event.event === "task.completed");
  const failed = events.filter(event => event.event === "cycle.failed" || event.event === "task.validation_failed");
  const recovered = events.filter(event => event.event === "run.recovered");
  const report = [
    "# Night Shift Morning Report",
    "",
    `- **Run ID:** ${runId}`,
    `- **Status:** ${stateData.status}`,
    `- **Started:** ${stateData.startedAt}`,
    `- **Ended:** ${stateData.endedAt ?? "Still running"}`,
    `- **Target duration:** ${stateData.targetDurationHours} hours`,
    `- **Cycles:** ${stateData.cycleCount ?? 0}`,
    `- **Validated fixes:** ${stateData.completedTasks ?? 0}`,
    "",
    "## Completed fixes",
    ...(completed.length ? completed.map(event => `- ${event.timestamp}: ${event.issueFingerprint ?? event.taskId ?? "Issue"} — commit ${event.commitSha ?? "not recorded"}`) : ["- No fixes were recorded as completed."]),
    "",
    "## Failures and items requiring attention",
    ...(failed.length ? failed.map(event => `- ${event.timestamp}: ${event.error ?? event.message ?? "Validation did not pass."}`) : ["- No failed cycles were recorded."]),
    "",
    "## Recovery",
    ...(recovered.length ? recovered.map(event => `- ${event.timestamp}: resumed the same run.`) : ["- No process-restart recovery event was recorded."]),
    "",
    "## Omega-generated handover",
    narrative || "No narrative was generated; use the timestamped event log above as the source of truth.",
    "",
    "## Evidence",
    `- Event log: \`events.jsonl\``,
    `- Application checkpoint: \`state.json\``,
    "- A fix is counted only after tests, diff policy, SonarQube quality gate and Omega validation passed.",
    "",
  ].join("\n");
  const reportPath = path.join(runDir, "morning-report.md");
  const fsPromises = await import("node:fs/promises");
  await fsPromises.writeFile(reportPath, report, "utf8");
  return reportPath;
}
