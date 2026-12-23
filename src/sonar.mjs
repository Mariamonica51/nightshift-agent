import { runProcess } from "./process.mjs";

function authHeader(token) {
  return `Basic ${Buffer.from(`${token}:`).toString("base64")}`;
}

async function sonarGet(config, endpoint, params = {}) {
  const url = new URL(`${config.sonarHost}${endpoint}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, {
    headers: { Authorization: authHeader(config.sonarToken), Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`SonarQube API ${response.status}: ${body.slice(0, 800)}`);
  return body ? JSON.parse(body) : {};
}

export async function fetchIssues(config) {
  const data = await sonarGet(config, "/api/issues/search", {
    componentKeys: config.sonarProjectKey,
    resolved: "false",
    types: config.sonarIssueTypes.join(","),
    severities: "BLOCKER,CRITICAL,MAJOR,MINOR,INFO",
    ps: config.maxIssuesPerScan,
    p: 1,
  });
  const issues = (data.issues ?? []).filter(issue => {
    const severityRank = { BLOCKER: 5, CRITICAL: 4, MAJOR: 3, MINOR: 2, INFO: 1 };
    const minRank = severityRank[config.sonarMinSeverity] ?? 2;
    return (severityRank[issue.severity] ?? 0) >= minRank &&
      issue.component && issue.component.includes(":");
  });
  return issues.map(issue => ({
    key: issue.key,
    rule: issue.rule,
    component: issue.component,
    file: issue.component.split(":").slice(1).join(":"),
    line: issue.line ?? null,
    severity: issue.severity,
    type: issue.type,
    message: issue.message,
    status: issue.status,
    fingerprint: `${issue.rule}|${issue.component}|${issue.line ?? 0}|${issue.message}`,
  }));
}

export async function getQualityGate(config, branch) {
  return sonarGet(config, "/api/qualitygates/project_status", {
    projectKey: config.sonarProjectKey,
    ...(branch ? { branch } : {}),
  });
}

export async function runSonarAnalysis(config, repoPath, branch, logger) {
  const args = [
    `-Dsonar.projectKey=${config.sonarProjectKey}`,
    `-Dsonar.organization=${config.sonarOrganization}`,
    `-Dsonar.host.url=${config.sonarHost}`,
    `-Dsonar.branch.name=${branch}`,
  ];
  logger.log("sonarqube.analysis.started", { branch, projectKey: config.sonarProjectKey });
  const result = await runProcess(config.sonarScannerBin, args, {
    cwd: repoPath,
    env: { ...process.env, SONAR_TOKEN: config.sonarToken },
    timeoutMs: 10 * 60_000,
  });
  if (result.code !== 0) {
    throw new Error(`sonar-scanner failed (${result.code}): ${result.stderr.slice(-1200)}`);
  }
  const deadline = Date.now() + config.sonarGateTimeoutSeconds * 1000;
  let gate;
  while (Date.now() < deadline) {
    try {
      gate = await getQualityGate(config, branch);
      const status = gate.projectStatus?.status;
      if (status && status !== "NONE") {
        logger.log("sonarqube.quality_gate", { branch, status });
        return { status, details: gate.projectStatus.conditions ?? [] };
      }
    } catch (error) {
      logger.log("sonarqube.gate.poll_warning", { message: error.message });
    }
    await new Promise(resolve => setTimeout(resolve, config.sonarGatePollSeconds * 1000));
  }
  throw new Error("Timed out waiting for SonarQube quality-gate result.");
}
