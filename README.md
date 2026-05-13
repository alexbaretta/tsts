# TSTS

TSTS means Type-safe TypeScript.

TSTS is a standalone TypeScript ultra-typechecker. It is designed to
enforce project-specific static type-safety rules that vanilla `tsc`
accepts but that are unsafe for public API contracts, generated client
inputs, validation schemas, and dispatch code.

The first rule family targets public union types. A public union must
have one required discriminator field whose literal value uniquely
identifies each variant. TSTS reports ambiguous unions so projects can
refactor them into mechanically narrowable contracts.

## Goals

- Compile and run independently of any consuming repository.
- Use the TypeScript compiler API for semantic analysis.
- Report the full non-fatal violation list for each run.
- Produce diagnostics that explain the violated rule and the source
  location.
- Integrate cleanly into project quality gates such as `pnpm check`,
  CI jobs, or pre-merge validation.

## Non-Goals

- TSTS is not a replacement for `tsc`.
- TSTS is not an ESLint configuration.
- TSTS must not assume any GWE-specific path, package, or repository
  layout.

## Development

Install dependencies:

```bash
pnpm install
```

Build:

```bash
pnpm build
```

Run tests:

```bash
pnpm test
```

Run all local checks:

```bash
pnpm check
```

Run the CLI:

```bash
pnpm tsts --project tsconfig.json
```

The initial CLI returns a successful empty report. Rule
implementation starts after the project skeleton is in place.
