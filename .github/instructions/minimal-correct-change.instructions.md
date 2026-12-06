---
description: "Use when implementing features, fixing bugs, refactoring, changing architecture, adding dependencies, or reviewing MDGraph changes for AI over-engineering. Enforces the smallest correct change while preserving MDGraph contracts, security, and tests."
name: "Minimal Correct Change"
applyTo: ["src/**/*.ts", "__tests__/**/*.ts", "docs/**/*.md", "package.json", "tsconfig.json", "AGENTS.md", ".github/instructions/**/*.md"]
---

# Minimal Correct Change Guardrail

- Prefer the smallest correct change that preserves MDGraph architecture, public contracts, testing requirements, and explicit user requests.
- Before adding code, check whether deleting code, reusing existing module boundaries, Node.js standard APIs, SQLite constraints, or existing dependencies solves the current need.
- Avoid new abstractions, dependencies, config knobs, services, or cross-module layers unless they remove real current duplication, simplify a concrete contract, or support an existing second use case.
- Prefer focused edits inside existing MDGraph modules over new cross-module layers.
- Do not add speculative blocking guards or adversarial sandboxing for trusted local workspace files; align safety checks with real failure modes and keep recovery paths clear.
- For non-trivial logic, leave the smallest focused test or runnable check that would fail if the behavior regresses.
