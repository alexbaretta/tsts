# TSTS Architecture

## Purpose

TSTS is an independently buildable TypeScript static-analysis tool.
It strengthens TypeScript projects by enforcing type-safety rules that
the TypeScript compiler does not enforce by default.

TSTS must remain reusable across repositories. A consuming project,
such as GWE, supplies configuration that identifies which TypeScript
projects and source files to analyze. TSTS itself must not depend on
the consuming repository's directory layout or package structure.

## Design Principles

- Use the TypeScript compiler API for syntax, type, and symbol
  analysis.
- Treat vanilla `tsc` success as a prerequisite, not as proof of
  contract safety.
- Report all non-fatal diagnostics in one run.
- Make diagnostics actionable by naming the rule, source location,
  subject type or construct, and reason for failure.
- Keep rules deterministic and independent of editor-only behavior.
- Keep project integration declarative through CLI flags or a future
  config file.

## Runtime Shape

The CLI accepts a TypeScript project path and analyzes the program
created from that project.

```text
CLI arguments
  -> project loader
  -> TypeScript Program
  -> rule registry
  -> diagnostics
  -> report formatter
```

The first implementation stage provides the CLI, public API types, and
stubbed checker flow. Later tasklets add concrete rule implementations.

## Initial Rule Family

The first concrete rule family will check public union types:

- A public union of object-like variants must have one shared required
  discriminator field.
- The discriminator field must have a unique literal value in every
  variant.
- TSTS must explain why failed discriminator candidates are invalid.
- TSTS must flag ambiguous contracts such as a union where multiple
  variants reuse `type: "ach"` for different request shapes.

## Integration Model

TSTS is consumed as a package and CLI. A project integrates it by:

1. Installing or linking the TSTS package.
2. Supplying the TypeScript project to analyze.
3. Adding a script that runs TSTS in focused or full-project mode.
4. Wiring that script into the project's quality gate.

TSTS must not import from or assume files inside GWE. GWE-specific
policy belongs in GWE configuration or wrapper scripts.
