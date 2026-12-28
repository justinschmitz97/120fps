import type tsc from "typescript";
import type { Rollup } from "vite";

/** What is used of the project's Angular compiler and its tools, which are no dependencies of 120fps. */
export interface AngularCompiler {
  readConfiguration(tsconfig?: string): { options: Settings; rootNames: string[] };
  NgtscProgram: new (
    rootNames: string[],
    options: tsc.CompilerOptions,
    host: Host,
  ) => { compiler: Analysis; getTsProgram(): tsc.Program };
}

/** A tsconfig as TypeScript reads it, with what TypeScript adds for itself. */
export type Settings = tsc.CompilerOptions & { paths?: Record<string, string[]>; pathsBasePath?: string };

export interface Analysis {
  analyzeAsync(): Promise<void>;
  prepareEmit(): { transformers: tsc.CustomTransformers };
  /** With 1, of this file alone. */
  getDiagnosticsForFile(file: tsc.SourceFile | undefined, optimizeFor: 1): readonly tsc.Diagnostic[];
  getResourceDependencies(file: tsc.SourceFile): string[];
}

export interface Host extends tsc.CompilerHost {
  resourceNameToFileName?(name: string, from: string): string | null;
  readResource?(file: string): string;
  transformResource?(
    text: string,
    context: { type: string; containingFile: string; resourceFile?: string },
  ): Promise<{ content: string } | null>;
}

export interface Transformed {
  code: string;
  map: Rollup.ExistingRawSourceMap;
}

export interface Babel {
  transformAsync(code: string, options: object): Promise<Transformed>;
}

export interface Esbuild {
  transform(code: string, options: object): Promise<{ code: string; map: string }>;
}

export interface EsbuildFailure {
  errors: [{ text: string; location?: { line: number } }];
}
