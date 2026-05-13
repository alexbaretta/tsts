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

export async function checkProject(
  input: TstsCheckProjectInput,
): Promise<TstsCheckResult> {
  void input;

  return {
    checkedFileCount: 0,
    diagnostics: [],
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
