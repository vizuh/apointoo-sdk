// Consumer contract: which external packages each published entry point loads.
//
// Downstream applications import a few light subpaths of this SDK (auth and
// the in-memory adapters) and rely on those subpaths NOT loading the heavier
// optional stacks (`zod`, `mongodb`, `hono`). That is a property of the import
// graph, so it is pinned here: a new external import on one of these paths
// fails with the file, line and specifier that introduced it.
//
// To change a pinned set on purpose, edit CONTRACTS below in the same change
// and call it out in the changelog, because consumers audit against it.

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  describeExternal,
  externalPackages,
  packageNameOf,
  parseImports,
  walkImportGraph,
  type EdgeKind,
  type ImportGraph,
} from "../helpers/import-graph.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface Contract {
  /** Source file of the entry point, relative to the repo root. */
  readonly entry: string;
  /** External packages loaded as soon as the entry point is imported. */
  readonly eager: readonly string[];
  /** External packages loaded only by `import()` / `require()` at call time. */
  readonly lazy: readonly string[];
}

const CONTRACTS: readonly Contract[] = [
  {
    entry: "src/auth/index.ts",
    eager: ["@node-rs/argon2", "jose", "node:crypto"],
    lazy: [],
  },
  { entry: "src/adapters/dedup/memory.ts", eager: [], lazy: [] },
  { entry: "src/adapters/state/memory.ts", eager: [], lazy: [] },
  // The Mongo ledger must stay free of eager externals: the driver is an
  // optional dependency and is loaded on first use only.
  { entry: "src/adapters/ledger/mongodb.ts", eager: [], lazy: ["mongodb"] },
];

/** Packages the light entry points must never reach, eagerly or lazily. */
const HEAVY_PACKAGES = ["zod", "mongodb", "hono"] as const;
const LIGHT_ENTRIES = [
  "src/auth/index.ts",
  "src/adapters/dedup/memory.ts",
  "src/adapters/state/memory.ts",
];

function violations(
  graph: ImportGraph,
  kind: EdgeKind,
  allowed: readonly string[],
): string[] {
  const found = externalPackages(graph, kind);
  const messages = graph.externals
    .filter(
      (external) =>
        external.kind === kind && !allowed.includes(external.packageName),
    )
    .map(
      (external) =>
        `unexpected ${kind} external: ${describeExternal(external)}`,
    );
  for (const name of allowed) {
    if (!found.includes(name)) {
      messages.push(
        `'${name}' is pinned as ${kind} for ${graph.entry} but is no longer imported that way; update the contract`,
      );
    }
  }
  return messages;
}

describe("import-graph walker", () => {
  const parse = (code: string) => parseImports("fixture.ts", code);

  it("drops type-only declarations", () => {
    const { edges } = parse(
      [
        "import type { A } from 'a'",
        "import type B from 'b'",
        "import type * as C from 'c'",
        "export type { D } from 'd'",
        "export type * from 'e'",
        "let x: typeof import('f')",
        "type G = import('g').G",
      ].join("\n"),
    );
    expect(edges).toEqual([]);
  });

  it("keeps imports whose bindings are all inline type modifiers", () => {
    const code =
      "import { type A } from 'a'\nexport { type B } from 'b'\nexport type X = A\n";
    expect(parse(code).edges).toEqual([
      { specifier: "a", kind: "eager", line: 1 },
      { specifier: "b", kind: "eager", line: 2 },
    ]);
    // Cross-check against the compiler: under this repo's build settings the
    // emitted JavaScript still contains both module loads.
    const emitted = ts.transpileModule(code, {
      compilerOptions: {
        module: ts.ModuleKind.NodeNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true,
      },
      fileName: "fixture.mts",
    }).outputText;
    expect(emitted).toMatch(/from 'a'/);
    expect(emitted).toMatch(/from 'b'/);
  });

  it("collects value, side-effect, re-export, dynamic and require edges", () => {
    const { edges, nonLiteral } = parse(
      [
        "import a, { b } from 'a'",
        "import 'side-effect'",
        "export * from './star.js'",
        "export { c } from './named.js'",
        "async function load(name: string) {",
        "  const moduleName = 'indirect'",
        "  await import('direct')",
        "  await import(/* hint */ moduleName)",
        "  await import(name)",
        "  require('legacy')",
        "}",
      ].join("\n"),
    );
    expect(edges).toEqual([
      { specifier: "a", kind: "eager", line: 1 },
      { specifier: "side-effect", kind: "eager", line: 2 },
      { specifier: "./star.js", kind: "eager", line: 3 },
      { specifier: "./named.js", kind: "eager", line: 4 },
      { specifier: "direct", kind: "lazy", line: 7 },
      { specifier: "indirect", kind: "lazy", line: 8 },
      { specifier: "legacy", kind: "lazy", line: 10 },
    ]);
    expect(nonLiteral).toEqual([{ text: "name", line: 9 }]);
  });

  it("normalises specifiers to package names", () => {
    expect(packageNameOf("@scope/pkg/sub/path")).toBe("@scope/pkg");
    expect(packageNameOf("pkg/sub")).toBe("pkg");
    expect(packageNameOf("node:fs/promises")).toBe("node:fs");
    expect(packageNameOf("crypto")).toBe("node:crypto");
  });

  it("maps .js specifiers to .ts sources and follows them transitively", () => {
    const graph = walkImportGraph(ROOT, "src/auth/index.ts");
    expect(graph.files).toContain("src/auth/jwt.ts");
    expect(graph.files).toContain("src/auth/types.ts");
    // stores.ts is only ever imported with `import type`, so it never loads.
    expect(graph.files).not.toContain("src/auth/stores.ts");
  });
});

describe("consumer contract: external packages per entry point", () => {
  for (const contract of CONTRACTS) {
    describe(contract.entry, () => {
      const graph = walkImportGraph(ROOT, contract.entry);

      it("resolves every import statically", () => {
        const unresolved = graph.unresolved.map(
          (item) => `${item.file}:${item.line} ${item.reason}: ${item.text}`,
        );
        expect(unresolved, unresolved.join("\n")).toEqual([]);
      });

      it(`loads exactly [${contract.eager.join(", ")}] at import time`, () => {
        const problems = violations(graph, "eager", contract.eager);
        expect(problems, problems.join("\n")).toEqual([]);
        expect(externalPackages(graph, "eager")).toEqual(
          [...contract.eager].sort(),
        );
      });

      it(`loads exactly [${contract.lazy.join(", ")}] lazily`, () => {
        const problems = violations(graph, "lazy", contract.lazy);
        expect(problems, problems.join("\n")).toEqual([]);
        expect(externalPackages(graph, "lazy")).toEqual(
          [...contract.lazy].sort(),
        );
      });
    });
  }

  it.each(LIGHT_ENTRIES)("%s never reaches zod, mongodb or hono", (entry) => {
    const graph = walkImportGraph(ROOT, entry);
    const heavy: readonly string[] = HEAVY_PACKAGES;
    const problems = graph.externals
      .filter((external) => heavy.includes(external.packageName))
      .map(
        (external) =>
          `heavy package on a light path: ${describeExternal(external)}`,
      );
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("reports the offending file and specifier when a contract is broken", () => {
    // The auth graph checked against an allow-list that omits jose must name
    // the import site, so a real regression is actionable from the message.
    const graph = walkImportGraph(ROOT, "src/auth/index.ts");
    const problems = violations(graph, "eager", [
      "@node-rs/argon2",
      "node:crypto",
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("src/auth/jwt.ts:");
    expect(problems[0]).toContain("imports 'jose'");
    expect(problems[0]).toContain("src/auth/index.ts -> src/auth/jwt.ts");
  });
});

describe("package.json exports map", () => {
  const manifest = JSON.parse(
    readFileSync(resolve(ROOT, "package.json"), "utf8"),
  ) as {
    exports: Record<string, unknown>;
  };
  const subpaths = Object.entries(manifest.exports);

  it("declares at least one subpath", () => {
    expect(subpaths.length).toBeGreaterThan(0);
  });

  it.each(subpaths)(
    "%s points at an existing source file",
    (subpath, target) => {
      expect(typeof target, `exports['${subpath}'] must be a string path`).toBe(
        "string",
      );
      const distPath = target as string;
      expect(
        distPath,
        `exports['${subpath}'] must look like ./dist/<path>.js`,
      ).toMatch(/^\.\/dist\/.+\.js$/);
      const sourcePath = distPath
        .replace(/^\.\/dist\//, "src/")
        .replace(/\.js$/, ".ts");
      expect(
        existsSync(resolve(ROOT, sourcePath)),
        `exports['${subpath}'] -> ${distPath} has no source file ${sourcePath}`,
      ).toBe(true);
    },
  );
});
