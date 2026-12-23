import path from "node:path";

const BLOCKED = [
  /^\.env(?:\..*)?$/i,
  /(^|\/)(?:secrets?|credentials?)(\/|$)/i,
  /(^|\/)(?:\.github\/workflows|\.gitlab-ci\.yml)(\/|$)/i,
  /(^|\/)(?:terraform|infra|infrastructure|k8s|kubernetes)(\/|$)/i,
  /(^|\/)(?:vendor|node_modules|dist|build|coverage)(\/|$)/i,
  /\.(?:pem|key|p12|pfx)$/i,
];

export function isAllowedChangedPath(filePath) {
  const normalized = filePath.replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (!normalized || normalized.startsWith("../") || path.isAbsolute(filePath)) return false;
  if (BLOCKED.some(pattern => pattern.test(normalized))) return false;
  return /^(src|app|lib|tests?|test|__tests__)\//.test(normalized);
}

export function validateChangedPaths(paths) {
  const rejected = paths.filter(file => !isAllowedChangedPath(file));
  return { ok: rejected.length === 0, rejected };
}

export function parseDiffStat(output) {
  const match = output.match(/(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/);
  if (!match) return { files: 0, insertions: 0, deletions: 0, changedLines: 0 };
  const files = Number(match[1] ?? 0);
  const insertions = Number(match[2] ?? 0);
  const deletions = Number(match[3] ?? 0);
  return { files, insertions, deletions, changedLines: insertions + deletions };
}
