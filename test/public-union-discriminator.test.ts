import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkProject } from '../src/index.js';
import type { TstsCheckResult, TstsDiagnostic } from '../src/index.js';

describe('public union discriminator rule', (): void => {
  it('accepts a valid discriminated public union', async (): Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface RawAchPaymentRequest {
        readonly request_kind: 'raw_ach';
        readonly type: 'ach';
        readonly account: string;
      }

      export interface StoredAchPaymentRequest {
        readonly request_kind: 'stored_ach';
        readonly type: 'ach';
        readonly stored_payment_method_id: string;
      }

      // Discriminator: request_kind
      export type PaymentRequest =
        | RawAchPaymentRequest
        | StoredAchPaymentRequest;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });

    assert.deepEqual(result.diagnostics, []);
  });

  it('accepts const-backed string literal discriminants', async ():
    Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export const RawRequestKind = 'raw';
      export const StoredRequestKind = 'stored';

      export interface RawRequest {
        readonly request_kind: typeof RawRequestKind;
      }

      export interface StoredRequest {
        readonly request_kind: typeof StoredRequestKind;
      }

      // Discriminator: request_kind
      export type PaymentRequest = RawRequest | StoredRequest;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });

    assert.deepEqual(result.diagnostics, []);
  });

  it('rejects a public union with duplicate discriminator values', async (): Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface RawAchPaymentRequest {
        readonly type: 'ach';
        readonly account: string;
      }

      export interface StoredAchPaymentRequest {
        readonly type: 'ach';
        readonly stored_payment_method_id: string;
      }

      export type PaymentRequest =
        | RawAchPaymentRequest
        | StoredAchPaymentRequest;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });
    const diagnostic: TstsDiagnostic = singleDiagnostic(result);

    assert.equal(diagnostic.ruleId, 'public-union-discriminator');
    assert.match(diagnostic.message, /PaymentRequest/u);
    assert.match(diagnostic.message, /"type" reuses/u);
    assert.match(diagnostic.message, /"ach" appears in 2 variants/u);
  });

  it('rejects the old unsafe TakePaymentRequest shape', async ():
    Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface TerminalCardTakePaymentRequest {
        readonly type: 'card';
        readonly terminal_id: string;
      }

      export interface UserInitiatedCardTakePaymentRequest {
        readonly type: 'card';
        readonly payment_link_recipient: string;
      }

      export interface AchTakePaymentRequest {
        readonly type: 'ach';
        readonly account_number: string;
      }

      export interface StoredAchTakePaymentRequest {
        readonly type: 'ach';
        readonly stored_payment_method_id: string;
      }

      export type TakePaymentRequest =
        | TerminalCardTakePaymentRequest
        | UserInitiatedCardTakePaymentRequest
        | AchTakePaymentRequest
        | StoredAchTakePaymentRequest;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });
    const diagnostic: TstsDiagnostic = singleDiagnostic(result);

    assert.equal(diagnostic.ruleId, 'public-union-discriminator');
    assert.match(diagnostic.message, /TakePaymentRequest/u);
    assert.match(diagnostic.message, /"type" reuses/u);
    assert.match(diagnostic.message, /"card" appears in 2 variants/u);
    assert.match(diagnostic.message, /"ach" appears in 2 variants/u);
  });

  it('accepts PAAPI marketplace payment row result variants', async ():
    Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface PaapiMarketplacePaymentSucceededRow {
        readonly rowResultKind: 'succeeded';
        readonly paymentId: string;
      }

      export interface PaapiMarketplacePaymentFailedRow {
        readonly rowResultKind: 'failed';
        readonly errorCode: string;
      }

      // Discriminator: rowResultKind
      export type PaapiMarketplacePaymentBatchRowResult =
        | PaapiMarketplacePaymentSucceededRow
        | PaapiMarketplacePaymentFailedRow;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });

    assert.deepEqual(result.diagnostics, []);
  });

  it('rejects ambiguous PAAPI marketplace payment variants', async ():
    Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface PaapiCardMarketplacePaymentRequest {
        readonly paymentType: 'card';
        readonly cardTokenId: string;
      }

      export interface PaapiStoredCardMarketplacePaymentRequest {
        readonly paymentType: 'card';
        readonly storedPaymentMethodId: string;
      }

      export type PaapiMarketplacePaymentRequest =
        | PaapiCardMarketplacePaymentRequest
        | PaapiStoredCardMarketplacePaymentRequest;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });
    const diagnostic: TstsDiagnostic = singleDiagnostic(result);

    assert.equal(diagnostic.ruleId, 'public-union-discriminator');
    assert.match(diagnostic.message, /PaapiMarketplacePaymentRequest/u);
    assert.match(diagnostic.message, /"paymentType" reuses/u);
    assert.match(diagnostic.message, /"card" appears in 2 variants/u);
  });

  it('rejects a public union with no shared required literal field', async (): Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface RawAchPaymentRequest {
        readonly request_kind: 'raw_ach';
        readonly account: string;
      }

      export interface StoredAchPaymentRequest {
        readonly stored_payment_method_id: string;
      }

      export type PaymentRequest =
        | RawAchPaymentRequest
        | StoredAchPaymentRequest;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });
    const diagnostic: TstsDiagnostic = singleDiagnostic(result);

    assert.match(diagnostic.message, /No required string-literal field/u);
  });

  it('explains shared required fields that are not literal in every variant', async (): Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface USAddress {
        readonly country: 'US';
        readonly line_1: string;
      }

      export interface OtherAddress {
        readonly country: string;
        readonly line_1: string;
      }

      export type PostalAddress = USAddress | OtherAddress;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });
    const diagnostic: TstsDiagnostic = singleDiagnostic(result);

    assert.match(diagnostic.message, /PostalAddress/u);
    assert.match(diagnostic.message, /"country" is not a string literal/u);
    assert.match(diagnostic.message, /1 variant/u);
  });

  it('rejects optional discriminator fields', async (): Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface RawAchPaymentRequest {
        readonly request_kind?: 'raw_ach';
        readonly account: string;
      }

      export interface StoredAchPaymentRequest {
        readonly request_kind: 'stored_ach';
        readonly stored_payment_method_id: string;
      }

      export type PaymentRequest =
        | RawAchPaymentRequest
        | StoredAchPaymentRequest;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });
    const diagnostic: TstsDiagnostic = singleDiagnostic(result);

    assert.match(diagnostic.message, /No required string-literal field/u);
  });

  it('ignores non-object unions outside the rule scope', async (): Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export type StringOrNumber = string | number;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });

    assert.deepEqual(result.diagnostics, []);
  });

  it('reports every non-fatal violation', async (): Promise<void> => {
    const projectPath: string = await createFixtureProject(`
      export interface FirstA {
        readonly type: 'shared';
      }

      export interface FirstB {
        readonly type: 'shared';
      }

      export type FirstRequest = FirstA | FirstB;

      export interface SecondA {
        readonly kind: 'shared';
      }

      export interface SecondB {
        readonly kind: 'shared';
      }

      export type SecondRequest = SecondA | SecondB;
    `);

    const result: TstsCheckResult = await checkProject({ projectPath });

    assert.equal(result.diagnostics.length, 2);
    assert.match(result.diagnostics[0]?.message ?? '', /FirstRequest/u);
    assert.match(result.diagnostics[1]?.message ?? '', /SecondRequest/u);
  });
});

async function createFixtureProject(sourceText: string): Promise<string> {
  const fixtureDirectory: string = await mkdtemp(
    path.join(tmpdir(), 'tsts-fixture-'),
  );
  const sourcePath: string = path.join(fixtureDirectory, 'contract.ts');
  const projectPath: string = path.join(fixtureDirectory, 'tsconfig.json');

  await writeFile(sourcePath, sourceText);
  await writeFile(
    projectPath,
    [
      '{',
      '  "compilerOptions": {',
      '    "exactOptionalPropertyTypes": true,',
      '    "module": "NodeNext",',
      '    "moduleResolution": "NodeNext",',
      '    "strict": true,',
      '    "target": "ES2024"',
      '  },',
      '  "include": ["contract.ts"]',
      '}',
      '',
    ].join('\n'),
  );

  return projectPath;
}

function singleDiagnostic(result: TstsCheckResult): TstsDiagnostic {
  assert.equal(result.diagnostics.length, 1);

  const diagnostic: TstsDiagnostic | undefined = result.diagnostics[0];
  if (diagnostic === undefined) {
    throw new Error('Expected one diagnostic.');
  }

  return diagnostic;
}
