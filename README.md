# Night Shift — Autonomous Tech Debt & Code Quality Agent

A bounded overnight code-maintenance crew built around the Night Shift hackathon stack:

- **Tirion** is the primary coding agent. It analyses and edits the repository through its documented headless CLI.
- **Omega** coordinates durable, specialist agent runs and persists work using `DurableRunController`, `DurableRunWorker` and `FileDurableRunStore`.
- **SonarQube Cloud** supplies real issues and independently checks code quality and the quality gate.

The system works only on a dedicated `nightshift/<run-id>` branch. It never commits to `main`, never merges, and never deploys.

> Important: run this only against a repository you own or are authorised to modify. Do not use employer code, credentials or data.

## Requirements

- Node.js **22.18.0 or later**
- Git
- Tirion CLI installed and authenticated
- Omega packages installed through `npm install`
- A model provider configured for Omega (for example `OPENAI_API_KEY`)
- SonarQube Cloud project imported from your GitHub repository
- SonarQube token with permission to browse/execute analysis for the project
- `sonar-scanner` installed and available on `PATH`
- A clean working tree on the configured base branch

The Omega runtime is TypeScript/Node-based. This project uses the hackathon's official `@future-agi/omega-*` package scope; do not install the unrelated `@omega/*` packages.

## Build this project with Tirion (hackathon requirement)

Tirion must be your main coding tool for the entry. Open this project folder in Tirion, connect the workspace to the same SonarQube Cloud project, and use `docs/tirion-build-prompt.md` as the initial implementation/review prompt. Make and review real changes through Tirion during the hackathon, commit the work, and show Tirion in the demo. This supplied source is a starting implementation; do not claim that it was built by Tirion unless you actually use Tirion to build and refine it.

## Setup

### 1. Check versions

```bash
node --version
git --version
tirion --version
sonar-scanner --version
```

Node must be at least `v22.18.0`.

### 2. Install Tirion

macOS/Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
```

Windows PowerShell:

```powershell
$installer = (iwr -UseBasicParsing -ErrorAction Stop 'https://raw.githubusercontent.com/tirioncode/tirion/main/install.ps1').Content
& ([scriptblock]::Create([string] $installer))
```

Open Tirion once, select a model provider and complete sign-in. Verify:

```bash
tirion --help
```

For headless use, Tirion supports `--prompt`, `--cd`, `--format result-json`, `--timeout` and `--prompt-permission-mode fail-on-ask`. The application invokes this documented interface and captures `final_text`.

### 3. Install Omega

```bash
npm i -g @future-agi/omega
omega --version
omega setup
```

`omega setup` is interactive and stores the model provider configuration locally. Alternatively set the provider key and `OMEGA_MODEL` in `.env`.

### 4. Configure this project

```bash
cp .env.example .env
npm install
```

Edit `.env`:

- Set `REPOSITORY_PATH` to a local clone of your personal/sample repository.
- Set `BASE_BRANCH` to its default branch (usually `main`).
- Set `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, `SONAR_CLOUD_REGION` (`us` or `eu`) and `SONAR_TOKEN`.
- Set `OMEGA_MODEL` and the corresponding model provider key.
- Ensure Tirion is authenticated and `sonar-scanner` is installed.

Example:

```dotenv
REPOSITORY_PATH=../my-personal-sample-app
BASE_BRANCH=main
SONAR_HOST_URL=https://sonarcloud.io
SONAR_ORGANIZATION=my-org
SONAR_PROJECT_KEY=my-org_my-personal-sample-app
SONAR_TOKEN=your-token
OMEGA_MODEL=openai:gpt-4o-mini
OPENAI_API_KEY=your-key
```

Do not commit `.env`.

### 5. Prepare the target repository

The target must be a Git repository with a clean working tree. It should have tests and a SonarQube Cloud project.

For a JavaScript/TypeScript target, configure a test script in `package.json`. For Python targets, set `TEST_COMMAND` to an appropriate command such as `python -m pytest -q`; make sure the command is safe and available in the environment.

The scanner expects a `sonar-project.properties` file or sufficient scanner configuration. At minimum, the project key, organization and source directories must be configured. This app passes the project key, organization, host and token at scan time.

## Run

First run local tests:

```bash
npm run check
npm test
```

Start a six-hour autonomous run:

```bash
npm start -- start
```

Start with a shorter duration for a smoke test (not hackathon evidence):

```bash
npm start -- start --hours 0.05 --interval 1
```

The application prints a `RUN_ID`. Save it.

Check status in another terminal:

```bash
npm start -- status --run-id YOUR_RUN_ID
```

Generate or view the report:

```bash
npm start -- report --run-id YOUR_RUN_ID
```

Request a graceful stop:

```bash
npm start -- stop --run-id YOUR_RUN_ID
```

## Pull-the-plug / crash recovery demo

1. Start a run and wait until it has logged at least one completed workflow step.
2. Note the `RUN_ID`.
3. Terminate the process abruptly (for example, `kill -9 <pid>` on Linux/macOS or End Task on Windows). This is the intentional crash demonstration.
4. Restart with the same ID:

```bash
npm start -- resume --run-id YOUR_RUN_ID
```

The app restores its application checkpoint and uses the same Omega durable-run store. It inspects the work branch and working-tree diff before deciding whether to resume an interrupted fix or start a new task.

Do not fabricate or edit run logs. The six-hour log must be produced by a genuine unattended run during the hackathon.

## How the workflow works

1. Bootstrap validates configuration, Git state, tools and credentials.
2. Omega durable agent classifies SonarQube issues and prioritises a low-risk issue.
3. Tirion analyses and implements one bounded fix.
4. The safety layer checks changed paths and diff size.
5. The test runner executes configured tests.
6. SonarScanner submits analysis and the app polls the real SonarQube quality gate.
7. Omega's validator reviews the collected evidence; only passing fixes are committed to the work branch.
8. Events and checkpoints are appended to `runs/<run-id>/`.
9. The app repeats until the wall-clock duration expires and writes `morning-report.md`.

## Safety defaults

- No direct commits to `main`.
- No auto-merge or deployment.
- Only source/test paths are eligible for changes by default.
- `.env`, secrets, credentials, CI/CD, infrastructure, generated and vendor paths are blocked.
- Maximum files/lines changed per task are configurable.
- Test failure, Sonar failure, uncertain agent output or policy violation prevents task completion.
- Repeated failures are moved to human review.
- All external commands have timeouts and are invoked with argument arrays (not shell interpolation).

## Output files

```text
.omega/
  durable-runs.json          # Omega durable run store (local; do not commit)
runs/
  <run-id>/
    state.json                # application checkpoint
    events.jsonl              # append-only timestamped events
    morning-report.md         # generated handover report
```

The `.omega/` store and private `state.json` are ignored. Keep the genuine `events.jsonl` and morning report under `runs/<run-id>/` as submission evidence after reviewing them for sensitive information. Do not edit or fabricate timestamps.

## Hackathon submission checklist

- [ ] Public GitHub repository created during the hackathon, with an open-source license and README.
- [ ] SonarQube Cloud project link; main branch quality gate passes without weakening the gate.
- [ ] Genuine six-hour unattended run log from within the hackathon period.
- [ ] Pull-the-plug test shown: stop in the middle of a job, restart, same run continues.
- [ ] Demo video is 3 minutes or less and shows Tirion, Omega agents, SonarQube and recovery.
- [ ] Organiser feedback form completed.

## Limitations and honest evidence

This code is a buildable reference implementation, not a guarantee that every external account, model, repository, SonarQube configuration or Tirion installation is correctly configured on your machine. First run the short smoke test, confirm a real Tirion change and a real SonarQube analysis, then start the six-hour run. Do not claim a quality gate passed unless SonarQube returned `OK`.
