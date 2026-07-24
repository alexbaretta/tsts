import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { checkProject } from '../src/index.js';
import type { TstsCheckResult, TstsDiagnostic } from '../src/index.js';

describe('versioned data contracts rule', (): void => {
    it('accepts exact readers and no adapters when none are required', async ():
        Promise<void> => {
        const configPath: string = await createFixture({
            source: contractSource('V1', 'V2'),
            supportedReadVersions: ['V1', 'V2'],
            supportedDowngradeVersions: [],
        });

        const result: TstsCheckResult = await checkProject({ configPath });

        assert.deepEqual(versionedDiagnostics(result), []);
    });

    it('reports missing readers and downgrade adapters', async (): Promise<void> => {
        const configPath: string = await createFixture({
            source: `${contractSource('V2')}
                export const ExampleDowngrades = {
                    V1: (input: Current): Current => input,
                };
            `,
            supportedReadVersions: ['V1', 'V2'],
            supportedDowngradeVersions: ['V1', 'V2'],
            downgradeRegistryExport: 'ExampleDowngrades',
        });

        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly TstsDiagnostic[] = versionedDiagnostics(result);

        assert.ok(
            diagnostics.some(
                (diagnostic: TstsDiagnostic): boolean =>
                    diagnostic.ruleId === 'versioned-data-contract-reader-missing' &&
                    diagnostic.message.includes('"V1"')
            )
        );
        assert.ok(
            diagnostics.some(
                (diagnostic: TstsDiagnostic): boolean =>
                    diagnostic.ruleId === 'versioned-data-contract-adapter-missing' &&
                    diagnostic.message.includes('"V2"')
            )
        );
    });
});

function contractSource(...versions: readonly string[]): string {
    const variants: string = versions
        .map(
            (version: string): string => `
                ${version}: {
                    normalize: (input: Current): Current => input,
                },
            `
        )
        .join('\n');

    return `
        export type Current = {
            readonly model_version: 2;
        };

        export const ExampleContract = {
            variants: {
                ${variants}
            },
            writerVariant: 'V2',
        } as const;
    `;
}

async function createFixture(input: {
    readonly source: string;
    readonly supportedReadVersions: readonly string[];
    readonly supportedDowngradeVersions: readonly string[];
    readonly downgradeRegistryExport?: string | undefined;
}): Promise<string> {
    const fixtureDirectory: string = await mkdtemp(
        path.join(tmpdir(), 'tsts-versioned-contracts-')
    );
    const appDirectory: string = path.join(fixtureDirectory, 'app');
    await mkdir(appDirectory);
    await writeFile(path.join(appDirectory, 'contract.ts'), input.source);
    await writeFile(
        path.join(appDirectory, 'tsconfig.json'),
        JSON.stringify({
            compilerOptions: {
                module: 'NodeNext',
                moduleResolution: 'NodeNext',
                strict: true,
                target: 'ES2024',
            },
            files: ['contract.ts'],
        })
    );

    const implementation: {
        readonly workspace: string;
        readonly module: string;
        readonly readerRegistryExport: string;
        readonly downgradeRegistryExport?: string | undefined;
    } = {
        workspace: 'app',
        module: 'app/contract.ts',
        readerRegistryExport: 'ExampleContract',
        ...(input.downgradeRegistryExport === undefined
            ? {}
            : { downgradeRegistryExport: input.downgradeRegistryExport }),
    };
    await writeFile(
        path.join(fixtureDirectory, 'versioned-data-contracts.json'),
        JSON.stringify({
            schemaVersion: 1,
            families: [
                {
                    id: 'example',
                    implementation,
                    currentVersion: 'V2',
                    versions: ['V1', 'V2'],
                    supportedReadVersions: input.supportedReadVersions,
                    supportedDowngradeVersions: input.supportedDowngradeVersions,
                },
            ],
        })
    );
    await writeFile(
        path.join(fixtureDirectory, 'tsts.json'),
        JSON.stringify({
            versionedDataContracts: {
                severity: 'error',
                manifestPath: 'versioned-data-contracts.json',
            },
            workspaces: [
                {
                    name: 'app',
                    projectPath: 'app/tsconfig.json',
                },
            ],
        })
    );

    return path.join(fixtureDirectory, 'tsts.json');
}

function versionedDiagnostics(result: TstsCheckResult): readonly TstsDiagnostic[] {
    return result.diagnostics.filter((diagnostic: TstsDiagnostic): boolean =>
        diagnostic.ruleId.startsWith('versioned-data-contract-')
    );
}
