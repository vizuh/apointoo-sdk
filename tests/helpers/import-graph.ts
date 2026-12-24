// Static import-graph walker for the SDK sources (test helper).
//
// Parses TypeScript with the compiler API (syntax only, no type checker),
// follows relative specifiers transitively and collects every bare specifier
// that the emitted JavaScript would still contain.
//
// What counts as a runtime edge (this repo builds with `verbatimModuleSyntax`):
//   - `import type ... from 'x'`, `export type ... from 'x'` and
//     `import type X = require('x')` are erased by the compiler: NOT edges.
//   - `import { type A } from 'x'` (every binding carries an inline `type`
//     modifier) is emitted as `import {} from 'x'`, which still loads `x`:
//     it IS an edge. Same for `export { type A } from 'x'`.
//   - `import 'x'`, `export * from 'x'` and everything else: edges.
//   - `import('x')` and `require('x')` are "lazy" edges: they load `x` only
//     when the surrounding code runs. They are tracked separately from the
//     "eager" edges that load at module evaluation.
//   - `import(name)` where `name` is a `const` bound to a string literal in an
//     enclosing scope of the same file is resolved to that literal. Any other
//     non-literal specifier is reported in `unresolved`, never ignored.
//   - `import('x')` used as a type (`typeof import('x')`) is not an edge.

import { existsSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";

import ts from "typescript";

export type EdgeKind = "eager" | "lazy";

/** One runtime import statement or expression found in a source file. */
export interface ImportEdge {
  /** Specifier exactly as written in the source. */
  readonly specifier: string;
  readonly kind: EdgeKind;
  /** 1-based line of the import in its file. */
  readonly line: number;
}

/** A bare (non-relative) specifier reached from the entry point. */
export interface ExternalImport {
  /** Package name (`@scope/name` or `name`) or `node:<builtin>`. */
  readonly packageName: string;
  readonly specifier: string;
  /**
   * `eager` when the package loads as soon as the entry point is imported;
   * `lazy` when at least one `import()` / `require()` sits on the path.
   */
  readonly kind: EdgeKind;
  /** File that contains the import, relative to the walk root. */
  readonly file: string;
  readonly line: number;
  /** Files from the entry point to `file`, both included. */
  readonly chain: readonly string[];
}

export interface UnresolvedImport {
  readonly file: string;
  readonly line: number;
  /** Source text of the specifier expression, or the relative specifier. */
  readonly text: string;
  readonly reason: "non-literal-specifier" | "file-not-found";
  readonly chain: readonly string[];
}

export interface ImportGraph {
  readonly entry: string;
  /** Every source file reached, relative to the walk root, sorted. */
  readonly files: readonly string[];
  /** Every external import site, sorted by package, file and line. */
  readonly externals: readonly ExternalImport[];
  readonly unresolved: readonly UnresolvedImport[];
}

const BUILTINS = new Set(
  builtinModules.filter((name) => !name.startsWith("_")),
);

/** Normalise a bare specifier to the package (or `node:` builtin) it loads. */
export function packageNameOf(specifier: string): string {
  if (specifier.startsWith("node:"))
    return specifier.split("/")[0] ?? specifier;
  const parts = specifier.split("/");
  const first = parts[0] ?? specifier;
  if (first.startsWith("@")) return parts.slice(0, 2).join("/");
  return BUILTINS.has(first) ? `node:${first}` : first;
}

function isRelative(specifier: string): boolean {
  return specifier === "." || specifier === ".." || /^\.\.?\//.test(specifier);
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * Resolve a relative specifier the way NodeNext + tsc do for this repo:
 * `./x.js` is written in source and means `./x.ts` on disk.
 */
export function resolveRelative(
  fromFile: string,
  specifier: string,
): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  const candidates: string[] = [];
  const swaps: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
    [/\.js$/, [".ts", ".tsx"]],
    [/\.mjs$/, [".mts"]],
    [/\.cjs$/, [".cts"]],
  ];
  for (const [pattern, replacements] of swaps) {
    if (pattern.test(base)) {
      for (const replacement of replacements)
        candidates.push(base.replace(pattern, replacement));
    }
  }
  candidates.push(base, `${base}.ts`, `${base}.tsx`, resolve(base, "index.ts"));
  return candidates.find(isFile);
}

function stringLiteralText(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return node.text;
  return undefined;
}

/** Find `const <name> = '<literal>'` in a scope that encloses `from`. */
function resolveConstString(identifier: ts.Identifier): string | undefined {
  for (
    let scope: ts.Node | undefined = identifier.parent;
    scope;
    scope = scope.parent
  ) {
    if (
      !ts.isBlock(scope) &&
      !ts.isSourceFile(scope) &&
      !ts.isModuleBlock(scope)
    )
      continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0)
        continue;
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === identifier.text
        ) {
          return stringLiteralText(declaration.initializer);
        }
      }
    }
  }
  return undefined;
}

export interface FileImports {
  readonly edges: readonly ImportEdge[];
  /** Dynamic specifiers that could not be reduced to a string literal. */
  readonly nonLiteral: ReadonlyArray<{
    readonly text: string;
    readonly line: number;
  }>;
}

/** Extract the runtime import edges of one source text. */
export function parseImports(
  fileName: string,
  sourceText: string,
): FileImports {
  const source = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  const edges: ImportEdge[] = [];
  const nonLiteral: Array<{ text: string; line: number }> = [];
  const lineOf = (node: ts.Node): number =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  const addDynamic = (
    argument: ts.Expression | undefined,
    at: ts.Node,
  ): void => {
    if (!argument) return;
    const literal =
      stringLiteralText(argument) ??
      (ts.isIdentifier(argument) ? resolveConstString(argument) : undefined);
    if (literal === undefined) {
      nonLiteral.push({ text: argument.getText(source), line: lineOf(at) });
    } else {
      edges.push({ specifier: literal, kind: "lazy", line: lineOf(at) });
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const specifier = stringLiteralText(node.moduleSpecifier);
      // `import type ...` is erased; `import { type A }` is not (see header).
      if (specifier !== undefined && !node.importClause?.isTypeOnly) {
        edges.push({ specifier, kind: "eager", line: lineOf(node) });
      }
      return;
    }
    if (ts.isExportDeclaration(node)) {
      const specifier = stringLiteralText(node.moduleSpecifier);
      if (specifier !== undefined && !node.isTypeOnly) {
        edges.push({ specifier, kind: "eager", line: lineOf(node) });
      }
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      if (
        !node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference)
      ) {
        const specifier = stringLiteralText(node.moduleReference.expression);
        if (specifier !== undefined)
          edges.push({ specifier, kind: "eager", line: lineOf(node) });
      }
      return;
    }
    // Type positions (`typeof import('x')`, annotations) never emit code.
    if (ts.isTypeNode(node)) return;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === "require")
      ) {
        addDynamic(node.arguments[0], node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { edges, nonLiteral };
}

function compareExternals(a: ExternalImport, b: ExternalImport): number {
  return (
    a.packageName.localeCompare(b.packageName) ||
    a.file.localeCompare(b.file) ||
    a.line - b.line
  );
}

/**
 * Walk the runtime import graph that starts at `entry` (path relative to
 * `rootDir`). Breadth-first, eager edges first, so each file is reached by a
 * shortest chain and is `eager` whenever any all-eager path to it exists.
 */
export function walkImportGraph(rootDir: string, entry: string): ImportGraph {
  const toRel = (absolute: string): string =>
    relative(rootDir, absolute).split(sep).join("/");
  const entryAbs = resolve(rootDir, entry);
  if (!isFile(entryAbs))
    throw new Error(`import-graph: entry point not found: ${entry}`);

  interface Visit {
    readonly kind: EdgeKind;
    readonly chain: readonly string[];
  }
  const visits = new Map<string, Visit>();
  const externals: ExternalImport[] = [];
  const unresolved: UnresolvedImport[] = [];
  const parsed = new Map<string, FileImports>();
  const parse = (absolute: string): FileImports => {
    let result = parsed.get(absolute);
    if (!result) {
      result = parseImports(absolute, readFileSync(absolute, "utf8"));
      parsed.set(absolute, result);
    }
    return result;
  };

  // Two passes: everything reachable through eager edges only, then the rest.
  for (const pass of ["eager", "lazy"] as const) {
    const queue: string[] = pass === "eager" ? [entryAbs] : [...visits.keys()];
    if (pass === "eager")
      visits.set(entryAbs, { kind: "eager", chain: [toRel(entryAbs)] });
    for (let head = 0; head < queue.length; head++) {
      const file = queue[head]!;
      const visit = visits.get(file)!;
      for (const edge of parse(file).edges) {
        if (!isRelative(edge.specifier)) continue;
        if (pass === "eager" && edge.kind === "lazy") continue;
        const target = resolveRelative(file, edge.specifier);
        if (!target || visits.has(target)) continue;
        const kind: EdgeKind =
          visit.kind === "eager" && edge.kind === "eager" ? "eager" : "lazy";
        visits.set(target, { kind, chain: [...visit.chain, toRel(target)] });
        queue.push(target);
      }
    }
  }

  for (const [file, visit] of visits) {
    const { edges, nonLiteral } = parse(file);
    for (const edge of edges) {
      if (isRelative(edge.specifier)) {
        if (!resolveRelative(file, edge.specifier)) {
          unresolved.push({
            file: toRel(file),
            line: edge.line,
            text: edge.specifier,
            reason: "file-not-found",
            chain: visit.chain,
          });
        }
        continue;
      }
      externals.push({
        packageName: packageNameOf(edge.specifier),
        specifier: edge.specifier,
        kind:
          visit.kind === "eager" && edge.kind === "eager" ? "eager" : "lazy",
        file: toRel(file),
        line: edge.line,
        chain: visit.chain,
      });
    }
    for (const item of nonLiteral) {
      unresolved.push({
        file: toRel(file),
        line: item.line,
        text: item.text,
        reason: "non-literal-specifier",
        chain: visit.chain,
      });
    }
  }

  return {
    entry: toRel(entryAbs),
    files: [...visits.keys()].map(toRel).sort(),
    externals: externals.sort(compareExternals),
    unresolved,
  };
}

/** Sorted, de-duplicated package names of the given kind (default: all). */
export function externalPackages(
  graph: ImportGraph,
  kind?: EdgeKind,
): string[] {
  const names = new Set<string>();
  for (const external of graph.externals) {
    if (kind === undefined || external.kind === kind)
      names.add(external.packageName);
  }
  // A package reached both ways is eager: drop it from the lazy-only view.
  if (kind === "lazy") {
    for (const external of graph.externals) {
      if (external.kind === "eager") names.delete(external.packageName);
    }
  }
  return [...names].sort();
}

/** Human-readable import site, used in assertion messages. */
export function describeExternal(external: ExternalImport): string {
  return `${external.file}:${external.line} imports '${external.specifier}' (${external.kind}; chain: ${external.chain.join(" -> ")})`;
}
