/*
 * Copyright (c) 2026 CTO's Club LLC. All rights reserved.
 * Author: Alex Baretta (alex@baretta.com).
 *
 * This file is proprietary and confidential. It is the property of CTO's Club LLC.
 * No part of this file may be used, copied, modified, distributed, reverse
 * engineered, disassembled, publicly displayed, or made available to third
 * parties without a separate written license from CTO's Club LLC.
 *
 * No rights are granted by this notice beyond the permissions explicitly
 * granted in the governing license.
 */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkProject } from '../src/index.js';
import type { TstsCheckResult, TstsDiagnostic } from '../src/index.js';
import { stringifyJsonLosslessly } from '../src/lossless-json.js';

describe('type-safe persisted serdes rule', (): void => {
    it('accepts canonical persisted request types and schemas', async (): Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            interface SchemaBuilder {
                optional(): SchemaBuilder;
            }

            declare const z: {
                object(shape: unknown): SchemaBuilder;
                literal(value: string): SchemaBuilder;
            };

            export interface GatewayLifecycleRequest {
                readonly request_kind: 'terminal_publish';
            }

            export const GatewayLifecycleRequestSchema = z.object({
                request_kind: z.literal('terminal_publish'),
            });

            export interface LifecycleEvent {
                readonly gatewayRequest?: GatewayLifecycleRequest;
            }

            export const LifecycleEventSchema = z.object({
                gatewayRequest: GatewayLifecycleRequestSchema.optional(),
            });
        `);

        const result: TstsCheckResult = await checkProject({ configPath });

        assert.deepEqual(typeSafeSerdesDiagnostics(result), []);
    });

    it('rejects unknown persisted request types', async (): Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            export interface LifecycleEvent {
                readonly gatewayRequest?: unknown;
            }
        `);

        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly TstsDiagnostic[] = typeSafeSerdesDiagnostics(result);

        assert.equal(diagnostics.length, 1);
        assert.match(diagnostics[0]?.message ?? '', /gatewayRequest/u);
        assert.match(diagnostics[0]?.message ?? '', /unknown/u);
        assert.match(diagnostics[0]?.message ?? '', /GatewayLifecycleRequest/u);
    });

    it('rejects untyped JSON persisted request types', async (): Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            export type JsonValue = string | number | boolean | null;

            export interface LifecycleEvent {
                readonly gateway_request?: JsonValue | null;
            }
        `);

        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly TstsDiagnostic[] = typeSafeSerdesDiagnostics(result);

        assert.equal(diagnostics.length, 1);
        assert.match(diagnostics[0]?.message ?? '', /gateway_request/u);
        assert.match(diagnostics[0]?.message ?? '', /JsonValue/u);
    });

    it('rejects private narrower reader request types', async (): Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            type ValorInitialSyncGatewayRequest = {
                readonly surchargeIndicator: 0 | 1;
            };

            export interface RefundReader {
                readonly gatewayRequestDetails: ValorInitialSyncGatewayRequest;
            }
        `);

        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly TstsDiagnostic[] = typeSafeSerdesDiagnostics(result);

        assert.equal(diagnostics.length, 1);
        assert.match(diagnostics[0]?.message ?? '', /gatewayRequestDetails/u);
        assert.match(diagnostics[0]?.message ?? '', /ValorInitialSyncGatewayRequest/u);
    });

    it('rejects private reader schemas for stored request parsing', async (): Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            interface SchemaBuilder {
                parse(input: unknown): unknown;
            }

            declare const ValorRefundInitialSyncGatewayRequestSchema: SchemaBuilder;

            export function parseInitialGatewayRequest(input: {
                readonly gateway_request: unknown;
            }): unknown {
                return ValorRefundInitialSyncGatewayRequestSchema.parse(
                    input.gateway_request
                );
            }
        `);

        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly TstsDiagnostic[] = typeSafeSerdesDiagnostics(result);

        assert.equal(diagnostics.length, 2);
        assert.match(diagnostics[1]?.message ?? '', /gateway_request/u);
        assert.match(
            diagnostics[1]?.message ?? '',
            /ValorRefundInitialSyncGatewayRequestSchema/u
        );
    });

    it('rejects non-canonical Zod schemas for persisted request fields', async ():
        Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            interface SchemaBuilder {
                optional(): SchemaBuilder;
            }

            declare const z: {
                object(shape: unknown): SchemaBuilder;
                unknown(): SchemaBuilder;
            };

            export const PaymentResultSchema = z.object({
                gatewayRequest: z.unknown().optional(),
            });
        `);

        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly TstsDiagnostic[] = typeSafeSerdesDiagnostics(result);

        assert.equal(diagnostics.length, 1);
        assert.match(diagnostics[0]?.message ?? '', /schema/u);
        assert.match(diagnostics[0]?.message ?? '', /z\.unknown/u);
    });

    it('accepts canonical contract variant helpers only inside canonical declarations', async ():
        Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            interface SchemaBuilder {
                optional(): SchemaBuilder;
            }

            declare const z: {
                object(shape: unknown): SchemaBuilder;
                unknown(): SchemaBuilder;
            };

            export type GatewayLifecycleRequestVariant<TGatewayRequest> = {
                readonly gateway_request_type: 'terminal_publish';
                readonly gateway_request: TGatewayRequest;
            };

            export type GatewayLifecycleRequest =
                GatewayLifecycleRequestVariant<{ readonly txn_type: 'publish' }>;

            export function gatewayLifecycleRequestVariantSchema(
                gatewayRequestSchema: SchemaBuilder
            ): SchemaBuilder {
                return z.object({
                    gateway_request_type: z.unknown(),
                    gateway_request: gatewayRequestSchema,
                });
            }

            export const GatewayLifecycleRequestSchema =
                gatewayLifecycleRequestVariantSchema(z.unknown());

            export interface UnsafeExternalDto {
                readonly gateway_request: unknown;
            }
        `);

        const result: TstsCheckResult = await checkProject({ configPath });
        const diagnostics: readonly TstsDiagnostic[] = typeSafeSerdesDiagnostics(result);

        assert.equal(diagnostics.length, 1);
        assert.match(diagnostics[0]?.message ?? '', /UnsafeExternalDto|gateway_request/u);
        assert.match(diagnostics[0]?.message ?? '', /unknown/u);
    });

    it('ignores ordinary object literals with matching property names', async ():
        Promise<void> => {
        const configPath: string = await createTypeSafeSerdesFixture(`
            export const fixture = {
                gatewayRequest: {
                    request_kind: 'terminal_publish',
                },
            };
        `);

        const result: TstsCheckResult = await checkProject({ configPath });

        assert.deepEqual(typeSafeSerdesDiagnostics(result), []);
    });
});

function typeSafeSerdesDiagnostics(result: TstsCheckResult): readonly TstsDiagnostic[] {
    return result.diagnostics.filter(
        (diagnostic: TstsDiagnostic): boolean => diagnostic.ruleId === 'type-safe-serdes'
    );
}

async function createTypeSafeSerdesFixture(sourceText: string): Promise<string> {
    const fixtureDirectory: string = await mkdtemp(path.join(tmpdir(), 'tsts-serdes-fixture-'));
    const appDirectory: string = path.join(fixtureDirectory, 'app');

    await mkdir(appDirectory);
    await writeFile(path.join(appDirectory, 'index.ts'), sourceText);
    await writeFile(path.join(appDirectory, 'tsconfig.json'), createTsconfig(['index.ts']));
    await writeFile(
        path.join(fixtureDirectory, 'tsts.json'),
        stringifyJsonLosslessly(
            {
                unusedCode: {
                    severity: 'warning',
                },
                typeSafeSerdes: {
                    severity: 'error',
                    contracts: [
                        {
                            contractName: 'gateway lifecycle request',
                            canonicalTypeName: 'GatewayLifecycleRequest',
                            canonicalSchemaName: 'GatewayLifecycleRequestSchema',
                            propertyNames: [
                                'gateway_request',
                                'gatewayRequest',
                                'gatewayRequestDetails',
                            ],
                        },
                    ],
                },
                workspaces: [
                    {
                        entrypoints: ['index.ts'],
                        projectPath: 'app/tsconfig.json',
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
