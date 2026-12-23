import {
  agent,
  createOmega,
  createProviderFromModel,
  DurableRunController,
  DurableRunWorker,
  FileDurableRunStore,
} from "@future-agi/omega-core";
import path from "node:path";
import fs from "node:fs";

const ROLES = {
  triage: {
    id: "sonar-triage",
    name: "Sonar Issue Triage Agent",
    instructions: `You are a conservative code-quality triage agent. Categorise the supplied SonarQube issues.
Return ONLY valid JSON: {"items":[{"fingerprint":"...","category":"bug|maintainability|security|other","risk":"low|medium|high","reason":"...","safeToAttempt":true|false}]}.
Never mark security, authentication, secrets, payment, infrastructure, CI/CD, or unclear issues safe. Do not invent issues.`,
  },
  prioritize: {
    id: "issue-prioritizer",
    name: "Safe Issue Prioritizer",
    instructions: `You select exactly one safest useful issue from the supplied triage results.
Return ONLY valid JSON: {"selectedFingerprint":"... or null","reason":"..."}.
Choose low-risk, localised issues only. Return null if none is safe.`,
  },
  validate: {
    id: "change-validator",
    name: "Independent Change Validator",
    instructions: `You are a strict reviewer. Evaluate the evidence provided for a code change.
Return ONLY valid JSON: {"decision":"PASS"|"NEEDS_HUMAN_REVIEW","reasons":["..."]}.
PASS only when tests passed, SonarQube quality gate is OK, diff policy passed, and there is evidence for each. Never trust an unsupported claim.`,
  },
  report: {
    id: "morning-reporter",
    name: "Morning Report Agent",
    instructions: `Write a concise, factual overnight engineering handover in Markdown. Separate completed work, failed work, deferred work, tests, quality gate, restart/recovery and items needing a human. Never claim a success not present in the evidence.`,
  },
};

export class OmegaCrew {
  constructor(config, projectRoot, logger) {
    this.config = config;
    this.logger = logger;
    this.storePath = path.join(projectRoot, ".omega", "durable-runs.json");
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    this.app = createOmega({
      providers: [createProviderFromModel(config.omegaModel)],
    });
    this.controller = new DurableRunController({
      runtime: this.app.runtime,
      store: new FileDurableRunStore(this.storePath),
    });
    this.workerId = `nightshift-${process.pid}`;
  }

  async runRole(role, input, runId) {
    const definition = ROLES[role];
    if (!definition) throw new Error(`Unknown Omega role: ${role}`);
    const specialist = agent({
      id: definition.id,
      name: definition.name,
      instructions: definition.instructions,
      model: this.config.omegaModel,
      tools: [],
    });
    const queued = await this.controller.submit(specialist, {
      input: typeof input === "string" ? input : JSON.stringify(input),
      metadata: { nightShiftRunId: runId, role },
    });
    this.logger.log("omega.run.submitted", {
      role,
      omegaRunId: queued.id ?? queued.runId ?? null,
      status: queued.status,
    });
    const worker = new DurableRunWorker({ controller: this.controller, workerId: this.workerId });
    const result = await worker.run();
    const run = [...(result.runs ?? [])].reverse().find(item =>
      item.agent?.id === definition.id || item.agentId === definition.id
    ) ?? result.runs?.at(-1);
    if (!run) throw new Error(`Omega worker did not return a result for role ${role}.`);
    if (run.status === "failed") throw new Error(`Omega ${role} failed: ${run.error ?? "unknown error"}`);
    const content = run.output?.content ?? run.output?.text ?? run.output ?? "";
    this.logger.log("omega.run.completed", {
      role,
      status: run.status,
      dispatched: result.dispatched,
      stoppedReason: result.stoppedReason,
    });
    return typeof content === "string" ? content : JSON.stringify(content);
  }
}
