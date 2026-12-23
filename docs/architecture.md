# Architecture

```text
SonarQube Cloud API
        |
        v
Scanner / Issue normaliser
        |
        v
Omega durable triage agent
        |
        v
Omega durable prioritiser agent
        |
        v
Safety policy ----> human review if unsafe
        |
        v
Tirion headless coding agent
        |
        v
Diff/path/size policy
        |
        v
Tests + optional lint
        |
        v
SonarScanner + Quality Gate polling
        |
        v
Omega independent validator
        |
   PASS / REVIEW
        |
        v
Local commit on nightshift/<run-id>
        |
        v
Append-only event log + checkpoint + morning report
```

Omega owns the specialist model work and durable agent execution. The application checkpoint records the current maintenance task and repository branch. Tirion is invoked using its documented non-interactive CLI. SonarQube is the external source of truth for issue data and quality-gate status.
