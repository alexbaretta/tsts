#!/usr/bin/env node

import { checkProject, formatTextReport } from './index.js';
import type { TstsCheckResult } from './index.js';

export interface TstsCliOptions {
  readonly projectPath: string;
}

export interface TstsCliHelpRequest {
  readonly kind: 'help';
}

export interface TstsCliRunRequest {
  readonly kind: 'run';
  readonly options: TstsCliOptions;
}

// Discriminator: kind
export type TstsCliParseResult =
  | TstsCliHelpRequest
  | TstsCliRunRequest;

export function parseTstsCliArguments(
  args: readonly string[],
): TstsCliParseResult {
  if (args.includes('--help') || args.includes('-h')) {
    return { kind: 'help' };
  }

  const projectFlagIndex: number = args.indexOf('--project');
  const projectPath: string | undefined =
    projectFlagIndex >= 0 ? args[projectFlagIndex + 1] : undefined;

  return {
    kind: 'run',
    options: {
      projectPath: projectPath ?? 'tsconfig.json',
    },
  };
}

export async function runTstsCli(args: readonly string[]): Promise<number> {
  const parseResult: TstsCliParseResult = parseTstsCliArguments(args);

  switch (parseResult.kind) {
    case 'help': {
      process.stdout.write(`${usage()}\n`);
      return 0;
    }
    case 'run': {
      const result: TstsCheckResult = await checkProject({
        projectPath: parseResult.options.projectPath,
      });
      process.stdout.write(`${formatTextReport(result)}\n`);
      return result.diagnostics.length === 0 ? 0 : 1;
    }
  }
}

export function usage(): string {
  return [
    'Usage: tsts [--project <tsconfig.json>]',
    '',
    'TSTS strengthens TypeScript static type-safety checks.',
  ].join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const exitCode: number = await runTstsCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
