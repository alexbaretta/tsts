import path from 'node:path';

import ts from 'typescript';

export type TstsDiagnosticSeverity = 'error' | 'warning';

export interface TstsDiagnostic {
  readonly column?: number | undefined;
  readonly filePath?: string | undefined;
  readonly line?: number | undefined;
  readonly message: string;
  readonly ruleId: string;
  readonly severity: TstsDiagnosticSeverity;
}

export interface TstsCheckProjectInput {
  readonly projectPath: string;
}

export interface TstsCheckResult {
  readonly checkedFileCount: number;
  readonly diagnostics: readonly TstsDiagnostic[];
}

interface DeclarationIndex {
  readonly interfaces: ReadonlyMap<string, ts.InterfaceDeclaration>;
  readonly typeAliases: ReadonlyMap<string, ts.TypeAliasDeclaration>;
}

type RequiredStringLiteralPropertyMap = ReadonlyMap<string, string>;

export async function checkProject(
  input: TstsCheckProjectInput,
): Promise<TstsCheckResult> {
  const diagnostics: TstsDiagnostic[] = [];
  const parsedCommandLine: ts.ParsedCommandLine | undefined =
    ts.getParsedCommandLineOfConfigFile(
      path.resolve(input.projectPath),
      {},
      {
        fileExists: ts.sys.fileExists,
        getCurrentDirectory: ts.sys.getCurrentDirectory,
        onUnRecoverableConfigFileDiagnostic: (
          diagnostic: ts.Diagnostic,
        ): void => {
          diagnostics.push(toTstsDiagnostic(diagnostic));
        },
        readDirectory: ts.sys.readDirectory,
        readFile: ts.sys.readFile,
        useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
      },
    );

  if (parsedCommandLine === undefined) {
    return {
      checkedFileCount: 0,
      diagnostics,
    };
  }

  const program: ts.Program = ts.createProgram(
    parsedCommandLine.fileNames,
    parsedCommandLine.options,
  );
  const sourceFiles: readonly ts.SourceFile[] = program
    .getSourceFiles()
    .filter((sourceFile: ts.SourceFile): boolean => !sourceFile.isDeclarationFile);
  const declarationIndex: DeclarationIndex = buildDeclarationIndex(sourceFiles);

  for (const sourceFile of sourceFiles) {
    diagnostics.push(
      ...checkSourceFilePublicUnionDiscriminators({
        declarationIndex,
        sourceFile,
      }),
    );
  }

  return {
    checkedFileCount: sourceFiles.length,
    diagnostics,
  };
}

export function formatTextReport(result: TstsCheckResult): string {
  if (result.diagnostics.length === 0) {
    return `TSTS checked ${result.checkedFileCount} files: no violations found.`;
  }

  const lines: string[] = result.diagnostics.map(
    (diagnostic: TstsDiagnostic): string => {
      const location: string = formatDiagnosticLocation(diagnostic);

      return `${location}${diagnostic.severity} ${diagnostic.ruleId}: ${
        diagnostic.message
      }`;
    },
  );

  return lines.join('\n');
}

function formatDiagnosticLocation(diagnostic: TstsDiagnostic): string {
  if (diagnostic.filePath === undefined) {
    return '';
  }

  if (diagnostic.line === undefined) {
    return `${diagnostic.filePath}: `;
  }

  if (diagnostic.column === undefined) {
    return `${diagnostic.filePath}:${diagnostic.line}: `;
  }

  return `${diagnostic.filePath}:${diagnostic.line}:${diagnostic.column}: `;
}

function buildDeclarationIndex(
  sourceFiles: readonly ts.SourceFile[],
): DeclarationIndex {
  const interfaces: Map<string, ts.InterfaceDeclaration> = new Map();
  const typeAliases: Map<string, ts.TypeAliasDeclaration> = new Map();

  for (const sourceFile of sourceFiles) {
    for (const statement of sourceFile.statements) {
      if (ts.isInterfaceDeclaration(statement)) {
        interfaces.set(statement.name.text, statement);
      }

      if (ts.isTypeAliasDeclaration(statement)) {
        typeAliases.set(statement.name.text, statement);
      }
    }
  }

  return { interfaces, typeAliases };
}

function checkSourceFilePublicUnionDiscriminators(input: {
  readonly declarationIndex: DeclarationIndex;
  readonly sourceFile: ts.SourceFile;
}): readonly TstsDiagnostic[] {
  const diagnostics: TstsDiagnostic[] = [];

  for (const statement of input.sourceFile.statements) {
    if (
      ts.isTypeAliasDeclaration(statement) &&
      isExportedDeclaration(statement) &&
      ts.isUnionTypeNode(statement.type)
    ) {
      const diagnostic: TstsDiagnostic | undefined =
        checkPublicUnionDiscriminator({
          declarationIndex: input.declarationIndex,
          sourceFile: input.sourceFile,
          typeAlias: statement,
          unionTypeNode: statement.type,
        });

      if (diagnostic !== undefined) {
        diagnostics.push(diagnostic);
      }
    }
  }

  return diagnostics;
}

function checkPublicUnionDiscriminator(input: {
  readonly declarationIndex: DeclarationIndex;
  readonly sourceFile: ts.SourceFile;
  readonly typeAlias: ts.TypeAliasDeclaration;
  readonly unionTypeNode: ts.UnionTypeNode;
}): TstsDiagnostic | undefined {
  const variants: RequiredStringLiteralPropertyMap[] = [];

  for (const typeNode of input.unionTypeNode.types) {
    const variant: RequiredStringLiteralPropertyMap | undefined =
      collectRequiredStringLiteralProperties({
        declarationIndex: input.declarationIndex,
        typeNode,
        visitedTypeNames: new Set(),
      });

    if (variant === undefined) {
      return undefined;
    }

    variants.push(variant);
  }

  if (variants.length < 2) {
    return undefined;
  }

  const discriminatorAnalysis: DiscriminatorAnalysis =
    analyzeDiscriminatorCandidates(variants);

  if (discriminatorAnalysis.validDiscriminator !== undefined) {
    return undefined;
  }

  const location: ts.LineAndCharacter =
    input.sourceFile.getLineAndCharacterOfPosition(
      input.typeAlias.name.getStart(input.sourceFile),
    );

  return {
    column: location.character + 1,
    filePath: input.sourceFile.fileName,
    line: location.line + 1,
    message: formatDiscriminatorFailureMessage({
      analysis: discriminatorAnalysis,
      unionName: input.typeAlias.name.text,
    }),
    ruleId: 'public-union-discriminator',
    severity: 'error',
  };
}

interface CollectRequiredStringLiteralPropertiesInput {
  readonly declarationIndex: DeclarationIndex;
  readonly typeNode: ts.TypeNode;
  readonly visitedTypeNames: ReadonlySet<string>;
}

function collectRequiredStringLiteralProperties(
  input: CollectRequiredStringLiteralPropertiesInput,
): RequiredStringLiteralPropertyMap | undefined {
  if (ts.isParenthesizedTypeNode(input.typeNode)) {
    return collectRequiredStringLiteralProperties({
      ...input,
      typeNode: input.typeNode.type,
    });
  }

  if (ts.isTypeLiteralNode(input.typeNode)) {
    return collectPropertiesFromMembers(input.typeNode.members);
  }

  if (ts.isIntersectionTypeNode(input.typeNode)) {
    return collectPropertiesFromIntersection(input);
  }

  if (ts.isTypeReferenceNode(input.typeNode)) {
    return collectPropertiesFromTypeReference(input);
  }

  return undefined;
}

function collectPropertiesFromIntersection(
  input: CollectRequiredStringLiteralPropertiesInput,
): RequiredStringLiteralPropertyMap | undefined {
  if (!ts.isIntersectionTypeNode(input.typeNode)) {
    return undefined;
  }

  const intersectionTypeNode: ts.IntersectionTypeNode = input.typeNode;
  const properties: Map<string, string> = new Map();

  for (const typeNode of intersectionTypeNode.types) {
    const memberProperties: RequiredStringLiteralPropertyMap | undefined =
      collectRequiredStringLiteralProperties({
        ...input,
        typeNode,
      });

    if (memberProperties === undefined) {
      return undefined;
    }

    for (const [propertyName, literalValue] of memberProperties) {
      properties.set(propertyName, literalValue);
    }
  }

  return properties;
}

function collectPropertiesFromTypeReference(
  input: CollectRequiredStringLiteralPropertiesInput,
): RequiredStringLiteralPropertyMap | undefined {
  if (!ts.isTypeReferenceNode(input.typeNode)) {
    return undefined;
  }

  const typeReferenceNode: ts.TypeReferenceNode = input.typeNode;

  if (!ts.isIdentifier(typeReferenceNode.typeName)) {
    return undefined;
  }

  const typeName: string = typeReferenceNode.typeName.text;

  if (input.visitedTypeNames.has(typeName)) {
    return undefined;
  }

  const visitedTypeNames: Set<string> = new Set(input.visitedTypeNames);
  visitedTypeNames.add(typeName);

  const interfaceDeclaration: ts.InterfaceDeclaration | undefined =
    input.declarationIndex.interfaces.get(typeName);

  if (interfaceDeclaration !== undefined) {
    return collectPropertiesFromInterface({
      declarationIndex: input.declarationIndex,
      interfaceDeclaration,
      visitedTypeNames,
    });
  }

  const typeAliasDeclaration: ts.TypeAliasDeclaration | undefined =
    input.declarationIndex.typeAliases.get(typeName);

  if (typeAliasDeclaration !== undefined) {
    return collectRequiredStringLiteralProperties({
      declarationIndex: input.declarationIndex,
      typeNode: typeAliasDeclaration.type,
      visitedTypeNames,
    });
  }

  return undefined;
}

function collectPropertiesFromInterface(input: {
  readonly declarationIndex: DeclarationIndex;
  readonly interfaceDeclaration: ts.InterfaceDeclaration;
  readonly visitedTypeNames: ReadonlySet<string>;
}): RequiredStringLiteralPropertyMap | undefined {
  const properties: Map<string, string> = new Map();

  for (const heritageClause of input.interfaceDeclaration.heritageClauses ?? []) {
    for (const heritageType of heritageClause.types) {
      if (!ts.isIdentifier(heritageType.expression)) {
        return undefined;
      }

      const inheritedProperties: RequiredStringLiteralPropertyMap | undefined =
        collectRequiredStringLiteralProperties({
          declarationIndex: input.declarationIndex,
          typeNode: ts.factory.createTypeReferenceNode(
            heritageType.expression.text,
          ),
          visitedTypeNames: input.visitedTypeNames,
        });

      if (inheritedProperties === undefined) {
        return undefined;
      }

      for (const [propertyName, literalValue] of inheritedProperties) {
        properties.set(propertyName, literalValue);
      }
    }
  }

  for (const [propertyName, literalValue] of collectPropertiesFromMembers(
    input.interfaceDeclaration.members,
  )) {
    properties.set(propertyName, literalValue);
  }

  return properties;
}

function collectPropertiesFromMembers(
  members: ts.NodeArray<ts.TypeElement>,
): RequiredStringLiteralPropertyMap {
  const properties: Map<string, string> = new Map();

  for (const member of members) {
    if (
      ts.isPropertySignature(member) &&
      member.questionToken === undefined &&
      member.type !== undefined
    ) {
      const propertyName: string | undefined = getPropertyNameText(member.name);
      const literalValue: string | undefined = getStringLiteralTypeValue(
        member.type,
      );

      if (propertyName !== undefined && literalValue !== undefined) {
        properties.set(propertyName, literalValue);
      }
    }
  }

  return properties;
}

function getPropertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }

  return undefined;
}

function getStringLiteralTypeValue(typeNode: ts.TypeNode): string | undefined {
  if (
    ts.isLiteralTypeNode(typeNode) &&
    ts.isStringLiteral(typeNode.literal)
  ) {
    return typeNode.literal.text;
  }

  return undefined;
}

interface DiscriminatorAnalysis {
  readonly candidateFailures: readonly DiscriminatorCandidateFailure[];
  readonly validDiscriminator?: string | undefined;
}

interface DiscriminatorCandidateFailure {
  readonly duplicateValues: ReadonlyMap<string, number>;
  readonly fieldName: string;
}

function analyzeDiscriminatorCandidates(
  variants: readonly RequiredStringLiteralPropertyMap[],
): DiscriminatorAnalysis {
  const candidateFieldNames: string[] = [...variants[0]?.keys() ?? []].filter(
    (fieldName: string): boolean =>
      variants.every((variant: RequiredStringLiteralPropertyMap): boolean =>
        variant.has(fieldName),
      ),
  );
  const candidateFailures: DiscriminatorCandidateFailure[] = [];

  for (const fieldName of candidateFieldNames) {
    const valueCounts: Map<string, number> = new Map();

    for (const variant of variants) {
      const literalValue: string | undefined = variant.get(fieldName);

      if (literalValue !== undefined) {
        valueCounts.set(literalValue, (valueCounts.get(literalValue) ?? 0) + 1);
      }
    }

    const duplicateValues: Map<string, number> = new Map(
      [...valueCounts].filter((entry: readonly [string, number]): boolean => {
        const duplicateCount: number = entry[1];

        return duplicateCount > 1;
      }),
    );

    if (duplicateValues.size === 0 && valueCounts.size === variants.length) {
      return {
        candidateFailures,
        validDiscriminator: fieldName,
      };
    }

    candidateFailures.push({
      duplicateValues,
      fieldName,
    });
  }

  return { candidateFailures };
}

function formatDiscriminatorFailureMessage(input: {
  readonly analysis: DiscriminatorAnalysis;
  readonly unionName: string;
}): string {
  if (input.analysis.candidateFailures.length === 0) {
    return `Public union ${input.unionName} must have one required discriminator field with unique literal values across all variants. No required string-literal field is present in every variant.`;
  }

  const candidateSummaries: string = input.analysis.candidateFailures
    .map((failure: DiscriminatorCandidateFailure): string => {
      if (failure.duplicateValues.size === 0) {
        return `"${failure.fieldName}" is present in every variant but does not uniquely identify all variants`;
      }

      const duplicateSummary: string = [...failure.duplicateValues]
        .map((entry: readonly [string, number]): string => {
          const literalValue: string = entry[0];
          const occurrenceCount: number = entry[1];

          return `"${literalValue}" appears in ${occurrenceCount} variants`;
        })
        .join(', ');

      return `"${failure.fieldName}" reuses ${duplicateSummary}`;
    })
    .join('; ');

  return `Public union ${input.unionName} must have one required discriminator field with unique literal values across all variants. Candidate ${candidateSummaries}.`;
}

function isExportedDeclaration(node: ts.Node): boolean {
  const modifiers: readonly ts.ModifierLike[] | undefined =
    ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;

  return (
    modifiers?.some(
      (modifier: ts.ModifierLike): boolean =>
        modifier.kind === ts.SyntaxKind.ExportKeyword,
    ) ?? false
  );
}

function toTstsDiagnostic(diagnostic: ts.Diagnostic): TstsDiagnostic {
  const sourceFile: ts.SourceFile | undefined = diagnostic.file;
  const start: number | undefined = diagnostic.start;
  const location: ts.LineAndCharacter | undefined =
    sourceFile !== undefined && start !== undefined
      ? sourceFile.getLineAndCharacterOfPosition(start)
      : undefined;

  return {
    column: location === undefined ? undefined : location.character + 1,
    filePath: sourceFile?.fileName,
    line: location === undefined ? undefined : location.line + 1,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
    ruleId: 'typescript-config',
    severity: 'error',
  };
}
