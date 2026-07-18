import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkProject } from '../src/index.js';
import { stringifyJsonLosslessly } from '../src/lossless-json.js';
import type { TstsCheckResult } from '../src/index.js';

describe('unused code rule', (): void => {
    it('reports declarations not reachable from configured entrypoints', async (): Promise<void> => {
        const configPath: string = await createUnusedCodeFixture();
        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly string[] = result.diagnostics.map(
            (diagnostic): string => `${diagnostic.ruleId}:${diagnostic.message}`
        );

        assert.deepEqual(diagnostics, [
            'unused-value:Unused value declaration "unusedAppValue" is not reachable from configured entrypoints.',
            'unused-type:Unused type declaration "UnusedAppType" is not reachable from configured entrypoints.',
            'unused-type:Unused type declaration "UnusedLibraryType" is not reachable from configured entrypoints.',
            'unused-value:Unused value declaration "unusedLibraryValue" is not reachable from configured entrypoints.',
        ]);
    });
});

async function createUnusedCodeFixture(): Promise<string> {
    const fixtureDirectory: string = await mkdtemp(path.join(tmpdir(), 'tsts-unused-fixture-'));
    const appDirectory: string = path.join(fixtureDirectory, 'app');
    const libraryDirectory: string = path.join(fixtureDirectory, 'library');

    await mkdir(appDirectory);
    await mkdir(libraryDirectory);
    await writeFile(
        path.join(appDirectory, 'main.ts'),
        [
            "import { usedLibraryValue, type UsedLibraryType } from '@fixture/library';",
            '',
            'interface AppConfig {',
            '  readonly value: UsedLibraryType;',
            '}',
            '',
            'function start(config: AppConfig): string {',
            '  return usedLibraryValue(config.value);',
            '}',
            '',
            'function unusedAppValue(): string {',
            "  return 'unused';",
            '}',
            '',
            'type UnusedAppType = {',
            '  readonly value: string;',
            '};',
            '',
            "start({ value: { label: 'ok' } });",
            '',
        ].join('\n')
    );
    await writeFile(path.join(appDirectory, 'tsconfig.json'), createTsconfig(['main.ts']));
    await writeFile(
        path.join(libraryDirectory, 'index.ts'),
        [
            'export interface UsedLibraryType {',
            '  readonly label: string;',
            '}',
            '',
            'export interface UnusedLibraryType {',
            '  readonly label: string;',
            '}',
            '',
            'export function usedLibraryValue(input: UsedLibraryType): string {',
            '  return formatLabel(input.label);',
            '}',
            '',
            'export function unusedLibraryValue(): string {',
            "  return 'unused';",
            '}',
            '',
            'function formatLabel(label: string): string {',
            '  return label;',
            '}',
            '',
        ].join('\n')
    );
    await writeFile(path.join(libraryDirectory, 'tsconfig.json'), createTsconfig(['index.ts']));
    await writeFile(
        path.join(fixtureDirectory, 'tsts.json'),
        stringifyJsonLosslessly(
            {
                workspaces: [
                    {
                        entrypoints: ['main.ts'],
                        projectPath: 'app/tsconfig.json',
                    },
                    {
                        packageName: '@fixture/library',
                        projectPath: 'library/tsconfig.json',
                    },
                ],
            },
            2
        )
    );

    return path.join(fixtureDirectory, 'tsts.json');
}

function createTsconfig(files: readonly string[]): string {
    return stringifyJsonLosslessly(
        {
            compilerOptions: {
                exactOptionalPropertyTypes: true,
                module: 'NodeNext',
                moduleResolution: 'NodeNext',
                strict: true,
                target: 'ES2024',
            },
            files,
        },
        2
    );
}
