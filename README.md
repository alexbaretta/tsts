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

Run unused-code reachability analysis for a monorepo:

```bash
pnpm tsts --config ../../tsts.json
```

The config file may also enable repo-agnostic rule families:

```json
{
  "noAliasing": {
    "enabled": true,
    "severity": "warning"
  },
  "unusedCode": {
    "severity": "warning"
  },
  "workspaces": [
    {
      "projectPath": "packages/example/tsconfig.json",
      "entrypoints": ["src/index.ts"]
    }
  ]
}
```

Projects may enforce exact versioned reader and downgrade support through a
separate manifest:

```json
{
  "versionedDataContracts": {
    "manifestPath": "versioned-data-contracts.json",
    "severity": "error"
  },
  "workspaces": [
    {
      "name": "api-types",
      "projectPath": "packages/api-types/tsconfig.json"
    }
  ]
}
```

Each manifest family identifies an exported reader registry and declares exact
known, readable, and downgrade version sets. TSTS reports missing and
undeclared implementations without assuming project-specific names or paths.

`noAliasing.enabled` reports named import and named export specifiers that rename
a symbol with `as`, for example `import { Foo as Bar } from './types.js'`.

The config file declares TypeScript workspaces. Workspaces with
`entrypoints` seed reachability from those files. Workspaces without
entrypoints are private modules: their declarations are reachable only
when another configured workspace imports and uses them.

Diagnostics are printed as file/line entries and the CLI exits non-zero
when violations are found.
