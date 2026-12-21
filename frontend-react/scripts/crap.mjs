#!/usr/bin/env node
/**
 * CRAP(m) = C^3 - C^2 + C * (1 - coverage)^2
 *
 * Cyclomatic complexity per function is computed from the TypeScript AST
 * (@typescript-eslint/parser, no extra deps). Per-function coverage comes
 * from istanbul's coverage-final.json (vitest --coverage --coverage.reporter=json),
 * matched by function name + start line. When a function cannot be matched,
 * the file-level statement coverage is used as a fallback.
 *
 * Usage:
 *   npm run coverage && node scripts/crap.mjs [--strict] [--threshold=10]
 *
 * Exit code: 0 normally, 1 with --strict when any function exceeds the threshold.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { parseForESLint } from '@typescript-eslint/parser';

const THRESHOLD_DEFAULT = 10;
const LINE_TOLERANCE = 3;

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const thresholdArg = args.find((a) => a.startsWith('--threshold='));
const threshold = thresholdArg ? Number(thresholdArg.split('=')[1]) : THRESHOLD_DEFAULT;

const coveragePath = resolve('coverage/coverage-final.json');
if (!existsSync(coveragePath)) {
  console.error('coverage/coverage-final.json not found. Run: npm run coverage');
  process.exit(1);
}

const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'));

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

const DECISION_TYPES = new Set([
  'IfStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'ConditionalExpression',
  'CatchClause',
]);

/** Generic tree walk: visits every node that has a string `type`; prunes nodes in `stop`. */
function walk(node, visit, stop = null) {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') return;
  if (stop && stop.has(node)) return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'parent') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit, stop);
    } else {
      walk(value, visit, stop);
    }
  }
}

/** Collect functions with their cyclomatic complexity (nested functions excluded from the parent count). */
function analyzeFunctions(ast) {
  const functions = [];

  const fnNodes = [];
  walk(ast, (n) => {
    if (FUNCTION_TYPES.has(n.type)) fnNodes.push(n);
  });

  for (const fn of fnNodes) {
    const nested = new Set();
    walk(fn, (n) => {
      if (n !== fn && FUNCTION_TYPES.has(n.type)) nested.add(n);
    });

    let complexity = 1;
    walk(
      fn,
      (n) => {
        if (DECISION_TYPES.has(n.type)) complexity++;
        else if (n.type === 'SwitchCase' && n.test) complexity++;
        else if (n.type === 'LogicalExpression' && (n.operator === '&&' || n.operator === '||' || n.operator === '??')) complexity++;
      },
      nested,
    );

    functions.push({
      name: fn.id?.name ?? '(anonymous)',
      line: fn.loc?.start.line ?? 0,
      complexity,
    });
  }

  return functions;
}

function fileStatementCoverage(entry) {
  const values = Object.values(entry.s);
  if (values.length === 0) return 1;
  return values.filter((v) => v > 0).length / values.length;
}

function findFunctionCoverage(entry, fn) {
  // Istanbul's line for a named function can differ from the AST (e.g. a
  // function wrapped in memo() reports the body start), so names are the
  // primary key and the line only breaks ties. Anonymous functions are
  // matched by line within LINE_TOLERANCE (istanbul numbers them anonymous_N).
  const isAnon = (name) => name === '(anonymous)' || name.startsWith('(anonymous_');
  // fnMap is an object keyed by function id; the id is the key, not a field
  const metas = Object.entries(entry.fnMap ?? {}).map(([id, meta]) => ({ id, ...meta }));
  const lineOf = (meta) => meta.loc?.start?.line ?? meta.line ?? 0;

  let best = null;
  for (const meta of metas) {
    const nameMatch = meta.name === fn.name || (isAnon(fn.name) && isAnon(meta.name));
    if (!nameMatch) continue;
    const dist = Math.abs(lineOf(meta) - fn.line);
    if (best === null || dist < best.dist) best = { meta, dist };
  }

  if (best && (best.meta.name === fn.name || best.dist <= LINE_TOLERANCE)) {
    return { coverage: (entry.f[best.meta.id] ?? 0) > 0 ? 1 : 0, matched: true };
  }
  return { coverage: fileStatementCoverage(entry), matched: false };
}

const crap = (complexity, coverageRatio) =>
  complexity ** 3 - complexity ** 2 + complexity * (1 - coverageRatio) ** 2;

const rows = [];

for (const [absPath, entry] of Object.entries(coverage)) {
  if (!/\.(ts|tsx)$/.test(absPath) || absPath.includes('__tests__') || absPath.includes('.test.')) continue;
  const relPath = relative(process.cwd(), absPath);
  if (!existsSync(absPath)) continue;

  const source = readFileSync(absPath, 'utf8');
  let ast;
  try {
    ({ ast } = parseForESLint(source, { filePath: absPath }));
  } catch {
    continue; // unparsable file: skip
  }

  for (const fn of analyzeFunctions(ast)) {
    const { coverage: cov, matched } = findFunctionCoverage(entry, fn);
    const score = crap(fn.complexity, cov);
    rows.push({
      file: relPath,
      name: fn.name,
      line: fn.line,
      complexity: fn.complexity,
      coverage: cov,
      matched,
      crap: score,
    });
  }
}

rows.sort((a, b) => b.crap - a.crap);

const fmt = (n, w) => String(n).padStart(w);
console.log('CRAP report (threshold ' + threshold + ')\n');
console.log(
  `${fmt('CRAP', 7)}  ${fmt('C', 3)}  ${fmt('Cov%', 5)}  ${'Function'.padEnd(28)}  Location`,
);
for (const r of rows) {
  const flag = r.crap > threshold ? ' ⚠' : '';
  console.log(
    `${fmt(r.crap.toFixed(1), 7)}  ${fmt(r.complexity, 3)}  ${fmt((r.coverage * 100).toFixed(0), 5)}  ${r.name.padEnd(28)}  ${r.file}:${r.line}${flag}${r.matched ? '' : ' (file cov.)'}`,
  );
}

const over = rows.filter((r) => r.crap > threshold);
console.log(`\n${rows.length} functions analyzed, ${over.length} above CRAP ${threshold}.`);

if (strict && over.length > 0) process.exit(1);
