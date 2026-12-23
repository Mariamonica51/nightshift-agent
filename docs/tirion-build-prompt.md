# Tirion build and review prompt

Open this repository as a Tirion workspace connected to the same SonarQube Cloud project used by the hackathon submission. Ask Tirion to:

1. Inspect the full repository and explain the architecture before editing.
2. Verify the Omega integration against the installed `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` versions. Do not invent APIs; use the official Omega cookbook and current package types.
3. Review `src/omega.mjs` for correct durable run submission, worker execution, output extraction and restart behaviour.
4. Review `src/runner.mjs` for recovery edge cases, especially interruption during Tirion execution, staged Git changes, Sonar analysis and report generation.
5. Review `src/sonar.mjs` and verify the SonarQube Cloud API calls and branch quality-gate behaviour for this project.
6. Run `npm run check` and `npm test`; fix genuine failures.
7. Keep the safety rules: never modify main, never merge/deploy, never touch secrets or CI/infrastructure files, and never weaken the SonarQube quality gate.
8. Make the smallest necessary changes, explain each change and show the final diff.

Use the SonarQube MCP/Vortex checks if available. Do not fabricate a successful test, quality gate, six-hour run or crash-recovery result.
