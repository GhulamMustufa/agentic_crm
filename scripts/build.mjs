// Production build: transpile-only, one file at a time.
//
// Why: `tsc -p tsconfig.build.json` type-checks the whole program
// (including the generated Prisma client types) and runs out of heap
// on Render's free 512 MB instance (exit 134, heap OOM, repeatedly).
// Type safety is still enforced separately: CI runs
// `npm run typecheck` (tsc --noEmit) before this build, and
// `npm run build:tsc` keeps the old full build available locally.
// Transpiling each file alone keeps memory flat as the code grows,
// and `typescript` is already a production dependency, so this
// works even when dev dependencies are not installed.
//
// NestJS needs decorator metadata for dependency injection, so
// experimentalDecorators + emitDecoratorMetadata stay on; the
// transpiler emits design:paramtypes for constructor injection.
import ts from 'typescript';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src');
// Keep the historical output layout: dist/src/main.js (start:prod).
const outDir = join(root, 'dist', 'src');

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.e2e-spec.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      yield full;
    }
  }
}

rmSync(join(root, 'dist'), { recursive: true, force: true });

let count = 0;
for (const file of walk(srcDir)) {
  const source = readFileSync(file, 'utf8');
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      esModuleInterop: true,
      resolveJsonModule: true,
      sourceMap: false,
    },
  });
  const errors = (diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length > 0) {
    const message = ts.formatDiagnostics(errors, {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => root,
      getNewLine: () => '\n',
    });
    throw new Error(`Build failed for ${relative(root, file)}:\n${message}`);
  }
  const outFile = join(outDir, relative(srcDir, file).replace(/\.ts$/, '.js'));
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, outputText);
  count += 1;
}

console.log(`Build done: ${count} files -> dist/src`);
