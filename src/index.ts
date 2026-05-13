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

interface RequiredProperty {
  readonly literalValue?: string | undefined;
}

type RequiredPropertyMap = ReadonlyMap<string, RequiredProperty>;

interface PublicUnionDescriptor {
  readonly discriminatorFieldName: string;
  readonly discriminatorValues: readonly string[];
  readonly unionName: string;
}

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
  const publicUnionAnalysis: PublicUnionAnalysis = analyzePublicUnions({
    declarationIndex,
    sourceFiles,
  });
  diagnostics.push(...publicUnionAnalysis.diagnostics);

  for (const sourceFile of sourceFiles) {
    diagnostics.push(
      ...checkSourceFilePublicUnionDispatch({
        checker: program.getTypeChecker(),
        publicUnionDescriptors: publicUnionAnalysis.publicUnionDescriptors,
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

interface PublicUnionAnalysis {
  readonly diagnostics: readonly TstsDiagnostic[];
  readonly publicUnionDescriptors: ReadonlyMap<string, PublicUnionDescriptor>;
}

function analyzePublicUnions(input: {
  readonly declarationIndex: DeclarationIndex;
  readonly sourceFiles: readonly ts.SourceFile[];
}): PublicUnionAnalysis {
  const diagnostics: TstsDiagnostic[] = [];
  const publicUnionDescriptors: Map<string, PublicUnionDescriptor> = new Map();

  for (const sourceFile of input.sourceFiles) {
    for (const statement of sourceFile.statements) {
      if (
        ts.isTypeAliasDeclaration(statement) &&
        isExportedDeclaration(statement) &&
        ts.isUnionTypeNode(statement.type)
      ) {
        const analysisResult: PublicUnionDiscriminatorAnalysisResult =
          analyzePublicUnionDiscriminator({
            declarationIndex: input.declarationIndex,
            sourceFile,
            typeAlias: statement,
            unionTypeNode: statement.type,
          });

        if (analysisResult.diagnostic !== undefined) {
          diagnostics.push(analysisResult.diagnostic);
        }

        if (analysisResult.publicUnionDescriptor !== undefined) {
          publicUnionDescriptors.set(
            analysisResult.publicUnionDescriptor.unionName,
            analysisResult.publicUnionDescriptor,
          );
        }
      }
    }
  }

  return { diagnostics, publicUnionDescriptors };
}

interface PublicUnionDiscriminatorAnalysisResult {
  readonly diagnostic?: TstsDiagnostic | undefined;
  readonly publicUnionDescriptor?: PublicUnionDescriptor | undefined;
}

function analyzePublicUnionDiscriminator(input: {
  readonly declarationIndex: DeclarationIndex;
  readonly sourceFile: ts.SourceFile;
  readonly typeAlias: ts.TypeAliasDeclaration;
  readonly unionTypeNode: ts.UnionTypeNode;
}): PublicUnionDiscriminatorAnalysisResult {
  const variants: RequiredPropertyMap[] = [];

  for (const typeNode of input.unionTypeNode.types) {
    const variant: RequiredPropertyMap | undefined =
      collectRequiredProperties({
        declarationIndex: input.declarationIndex,
        typeNode,
        visitedTypeNames: new Set(),
      });

    if (variant === undefined) {
      return {};
    }

    variants.push(variant);
  }

  if (variants.length < 2) {
    return {};
  }

  const discriminatorAnalysis: DiscriminatorAnalysis =
    analyzeDiscriminatorCandidates(variants);

  if (discriminatorAnalysis.validDiscriminator !== undefined) {
    return {
      publicUnionDescriptor: {
        discriminatorFieldName: discriminatorAnalysis.validDiscriminator
          .fieldName,
        discriminatorValues: discriminatorAnalysis.validDiscriminator
          .literalValues,
        unionName: input.typeAlias.name.text,
      },
    };
  }

  const location: ts.LineAndCharacter =
    input.sourceFile.getLineAndCharacterOfPosition(
      input.typeAlias.name.getStart(input.sourceFile),
    );

  return {
    diagnostic: {
      column: location.character + 1,
      filePath: input.sourceFile.fileName,
      line: location.line + 1,
      message: formatDiscriminatorFailureMessage({
        analysis: discriminatorAnalysis,
        unionName: input.typeAlias.name.text,
      }),
      ruleId: 'public-union-discriminator',
      severity: 'error',
    },
  };
}

interface CollectRequiredStringLiteralPropertiesInput {
  readonly declarationIndex: DeclarationIndex;
  readonly typeNode: ts.TypeNode;
  readonly visitedTypeNames: ReadonlySet<string>;
}

function collectRequiredProperties(
  input: CollectRequiredStringLiteralPropertiesInput,
): RequiredPropertyMap | undefined {
  if (ts.isParenthesizedTypeNode(input.typeNode)) {
    return collectRequiredProperties({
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
): RequiredPropertyMap | undefined {
  if (!ts.isIntersectionTypeNode(input.typeNode)) {
    return undefined;
  }

  const intersectionTypeNode: ts.IntersectionTypeNode = input.typeNode;
  const properties: Map<string, RequiredProperty> = new Map();

  for (const typeNode of intersectionTypeNode.types) {
    const memberProperties: RequiredPropertyMap | undefined =
      collectRequiredProperties({
        ...input,
        typeNode,
      });

    if (memberProperties === undefined) {
      return undefined;
    }

    for (const [propertyName, property] of memberProperties) {
      properties.set(propertyName, property);
    }
  }

  return properties;
}

function collectPropertiesFromTypeReference(
  input: CollectRequiredStringLiteralPropertiesInput,
): RequiredPropertyMap | undefined {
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
    return collectRequiredProperties({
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
}): RequiredPropertyMap | undefined {
  const properties: Map<string, RequiredProperty> = new Map();

  for (const heritageClause of input.interfaceDeclaration.heritageClauses ?? []) {
    for (const heritageType of heritageClause.types) {
      if (!ts.isIdentifier(heritageType.expression)) {
        return undefined;
      }

      const inheritedProperties: RequiredPropertyMap | undefined =
        collectRequiredProperties({
          declarationIndex: input.declarationIndex,
          typeNode: ts.factory.createTypeReferenceNode(
            heritageType.expression.text,
          ),
          visitedTypeNames: input.visitedTypeNames,
        });

      if (inheritedProperties === undefined) {
        return undefined;
      }

      for (const [propertyName, property] of inheritedProperties) {
        properties.set(propertyName, property);
      }
    }
  }

  for (const [propertyName, property] of collectPropertiesFromMembers(
    input.interfaceDeclaration.members,
  )) {
    properties.set(propertyName, property);
  }

  return properties;
}

function collectPropertiesFromMembers(
  members: ts.NodeArray<ts.TypeElement>,
): RequiredPropertyMap {
  const properties: Map<string, RequiredProperty> = new Map();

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

      if (propertyName !== undefined) {
        properties.set(propertyName, { literalValue });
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
  readonly validDiscriminator?: ValidDiscriminator | undefined;
}

interface DiscriminatorCandidateFailure {
  readonly duplicateValues: ReadonlyMap<string, number>;
  readonly fieldName: string;
  readonly nonLiteralVariantCount: number;
}

interface ValidDiscriminator {
  readonly fieldName: string;
  readonly literalValues: readonly string[];
}

function analyzeDiscriminatorCandidates(
  variants: readonly RequiredPropertyMap[],
): DiscriminatorAnalysis {
  const candidateFieldNames: string[] = [...variants[0]?.keys() ?? []].filter(
    (fieldName: string): boolean =>
      variants.every((variant: RequiredPropertyMap): boolean =>
        variant.has(fieldName),
      ),
  );
  const candidateFailures: DiscriminatorCandidateFailure[] = [];

  for (const fieldName of candidateFieldNames) {
    const valueCounts: Map<string, number> = new Map();
    let nonLiteralVariantCount: number = 0;

    for (const variant of variants) {
      const property: RequiredProperty | undefined = variant.get(fieldName);
      const literalValue: string | undefined = property?.literalValue;

      if (literalValue !== undefined) {
        valueCounts.set(literalValue, (valueCounts.get(literalValue) ?? 0) + 1);
      } else {
        nonLiteralVariantCount += 1;
      }
    }

    const duplicateValues: Map<string, number> = new Map(
      [...valueCounts].filter((entry: readonly [string, number]): boolean => {
        const duplicateCount: number = entry[1];

        return duplicateCount > 1;
      }),
    );

    if (
      nonLiteralVariantCount === 0 &&
      duplicateValues.size === 0 &&
      valueCounts.size === variants.length
    ) {
      return {
        candidateFailures,
        validDiscriminator: {
          fieldName,
          literalValues: [...valueCounts.keys()],
        },
      };
    }

    if (valueCounts.size > 0) {
      candidateFailures.push({
        duplicateValues,
        fieldName,
        nonLiteralVariantCount,
      });
    }
  }

  return { candidateFailures };
}

function checkSourceFilePublicUnionDispatch(input: {
  readonly checker: ts.TypeChecker;
  readonly publicUnionDescriptors: ReadonlyMap<string, PublicUnionDescriptor>;
  readonly sourceFile: ts.SourceFile;
}): readonly TstsDiagnostic[] {
  const diagnostics: TstsDiagnostic[] = [];

  function visit(node: ts.Node): void {
    if (ts.isSwitchStatement(node)) {
      const diagnostic: TstsDiagnostic | undefined =
        checkPublicUnionSwitchStatement({
          checker: input.checker,
          publicUnionDescriptors: input.publicUnionDescriptors,
          sourceFile: input.sourceFile,
          switchStatement: node,
        });

      if (diagnostic !== undefined) {
        diagnostics.push(diagnostic);
      }
    }

    if (ts.isIfStatement(node)) {
      const diagnostic: TstsDiagnostic | undefined =
        checkPublicUnionIfStatement({
          checker: input.checker,
          ifStatement: node,
          publicUnionDescriptors: input.publicUnionDescriptors,
          sourceFile: input.sourceFile,
        });

      if (diagnostic !== undefined) {
        diagnostics.push(diagnostic);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(input.sourceFile);

  return diagnostics;
}

function checkPublicUnionSwitchStatement(input: {
  readonly checker: ts.TypeChecker;
  readonly publicUnionDescriptors: ReadonlyMap<string, PublicUnionDescriptor>;
  readonly sourceFile: ts.SourceFile;
  readonly switchStatement: ts.SwitchStatement;
}): TstsDiagnostic | undefined {
  if (!ts.isPropertyAccessExpression(input.switchStatement.expression)) {
    return undefined;
  }

  const descriptor: PublicUnionDescriptor | undefined =
    getPublicUnionDescriptorForPropertyAccess({
      checker: input.checker,
      propertyAccessExpression: input.switchStatement.expression,
      publicUnionDescriptors: input.publicUnionDescriptors,
    });

  if (descriptor === undefined) {
    return undefined;
  }

  const handledValues: Set<string> = new Set();

  for (const clause of input.switchStatement.caseBlock.clauses) {
    if (
      ts.isCaseClause(clause) &&
      ts.isStringLiteral(clause.expression)
    ) {
      handledValues.add(clause.expression.text);
    }
  }

  const missingValues: readonly string[] = descriptor.discriminatorValues.filter(
    (literalValue: string): boolean => !handledValues.has(literalValue),
  );

  if (missingValues.length === 0) {
    return undefined;
  }

  const location: ts.LineAndCharacter =
    input.sourceFile.getLineAndCharacterOfPosition(
      input.switchStatement.expression.getStart(input.sourceFile),
    );

  return {
    column: location.character + 1,
    filePath: input.sourceFile.fileName,
    line: location.line + 1,
    message: `Switch over public union ${descriptor.unionName}.${descriptor.discriminatorFieldName} must handle every variant. Missing cases: ${missingValues.join(', ')}.`,
    ruleId: 'public-union-exhaustive-dispatch',
    severity: 'error',
  };
}

function checkPublicUnionIfStatement(input: {
  readonly checker: ts.TypeChecker;
  readonly ifStatement: ts.IfStatement;
  readonly publicUnionDescriptors: ReadonlyMap<string, PublicUnionDescriptor>;
  readonly sourceFile: ts.SourceFile;
}): TstsDiagnostic | undefined {
  const propertyAccessExpression: ts.PropertyAccessExpression | undefined =
    getComparedPropertyAccessExpression(input.ifStatement.expression);

  if (propertyAccessExpression === undefined) {
    return undefined;
  }

  const descriptor: PublicUnionDescriptor | undefined =
    getPublicUnionDescriptorForPropertyAccess({
      checker: input.checker,
      propertyAccessExpression,
      publicUnionDescriptors: input.publicUnionDescriptors,
    });

  if (descriptor === undefined) {
    return undefined;
  }

  const location: ts.LineAndCharacter =
    input.sourceFile.getLineAndCharacterOfPosition(
      input.ifStatement.expression.getStart(input.sourceFile),
    );

  return {
    column: location.character + 1,
    filePath: input.sourceFile.fileName,
    line: location.line + 1,
    message: `Dispatch over public union ${descriptor.unionName}.${descriptor.discriminatorFieldName} must use an exhaustive switch, not an if statement.`,
    ruleId: 'public-union-exhaustive-dispatch',
    severity: 'error',
  };
}

function getComparedPropertyAccessExpression(
  expression: ts.Expression,
): ts.PropertyAccessExpression | undefined {
  if (!ts.isBinaryExpression(expression)) {
    return undefined;
  }

  if (
    expression.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    expression.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    return undefined;
  }

  if (
    ts.isPropertyAccessExpression(expression.left) &&
    ts.isStringLiteral(expression.right)
  ) {
    return expression.left;
  }

  if (
    ts.isPropertyAccessExpression(expression.right) &&
    ts.isStringLiteral(expression.left)
  ) {
    return expression.right;
  }

  return undefined;
}

function getPublicUnionDescriptorForPropertyAccess(input: {
  readonly checker: ts.TypeChecker;
  readonly propertyAccessExpression: ts.PropertyAccessExpression;
  readonly publicUnionDescriptors: ReadonlyMap<string, PublicUnionDescriptor>;
}): PublicUnionDescriptor | undefined {
  const receiverType: ts.Type = input.checker.getTypeAtLocation(
    input.propertyAccessExpression.expression,
  );
  const unionName: string | undefined =
    receiverType.aliasSymbol?.getName() ??
    input.checker.typeToString(receiverType);
  const descriptor: PublicUnionDescriptor | undefined =
    input.publicUnionDescriptors.get(unionName);

  if (descriptor === undefined) {
    return undefined;
  }

  if (
    input.propertyAccessExpression.name.text !==
    descriptor.discriminatorFieldName
  ) {
    return undefined;
  }

  return descriptor;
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
      const failureReasons: string[] = [];

      if (failure.nonLiteralVariantCount > 0) {
        const variantWord: string =
          failure.nonLiteralVariantCount === 1 ? 'variant' : 'variants';
        failureReasons.push(
          `is not a string literal in ${failure.nonLiteralVariantCount} ${variantWord}`,
        );
      }

      if (failure.duplicateValues.size > 0) {
        const duplicateSummary: string = [...failure.duplicateValues]
          .map((entry: readonly [string, number]): string => {
            const literalValue: string = entry[0];
            const occurrenceCount: number = entry[1];

            return `"${literalValue}" appears in ${occurrenceCount} variants`;
          })
          .join(', ');

        failureReasons.push(`reuses ${duplicateSummary}`);
      }

      if (failureReasons.length === 0) {
        return `"${failure.fieldName}" is present in every variant but does not uniquely identify all variants`;
      }

      return `"${failure.fieldName}" ${failureReasons.join(' and ')}`;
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
