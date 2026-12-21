#!/usr/bin/env node
/**
 * CRAP(m) = C(m)^2 * (1 - coverage(m))^3 + C(m)
 *
 * Primary sources:
 *   https://github.com/unclebob/crap4java/blob/main/spec.md  (section 10)
 *   https://www.artima.com/weblogs/viewpost.jsp?thread=210575
 *
 * Cyclomatic complexity per function is computed from the TypeScript AST
 * (@typescript-eslint/parser, no extra deps). Per-function coverage comes
 * from istanbul's coverage-final.json: every instrumented statement is
 * assigned to the innermost function whose (line, column) range contains
 * it, so nested functions do not inflate their parent's coverage and a
 * function's score reflects the share of ITS OWN instructions executed —
 * never a call counter or file-wide coverage.
 *
 * Functions that cannot be matched to a coverage entry (or files with no
 * coverage data at all) are reported with coverage N/A and scored assuming
 * 0% coverage, so untested complex code cannot pass the gate silently.
 *
 * Usage:
 *   npm run coverage && node scripts/crap.mjs [--strict] [--threshold=10]
 *
 * Exit code: 0 normally, 1 with --strict when any function exceeds the
 * threshold (including N/A-coverage functions scored at 0%).
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseForESLint } from '@typescript-eslint/parser';

export const THRESHOLD_DEFAULT = 10;
export const LINE_TOLERANCE = 3;

/** Directories/files analyzed; mirrors the stryker.config.json mutate scope. */
export const SOURCE_SCOPES = ['src/features/categories', 'src/utils/category-utils.ts'];

export const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ClassMethod',
]);

export const DECISION_TYPES = new Set([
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
export function walk(node, visit, stop = null) {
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

/** Collect functions with their cyclomatic complexity (nested functions are counted separately). */
export function analyzeFunctions(ast) {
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

    const name = fn.id?.name ?? '(anonymous)';
    functions.push({
      name,
      line: fn.loc?.start?.line ?? 0,
      complexity,
      isAnon: name.startsWith('(anonymous'),
    });
  }

  return functions;
}

/** Position comparison of two {line, column} points; missing column counts as 0. */
function pos(a, b) {
  if (a.line !== b.line) return a.line - b.line;
  return (a.column ?? 0) - (b.column ?? 0);
}

/**
 * Assign every instrumented statement to the innermost function of the file
 * whose (line, column) range contains it, then compute the covered share of
 * each function's own instructions. Statements outside any function (module
 * level) are ignored. Functions with zero own instructions are fully covered
 * once called, since there is nothing left to execute.
 */
export function computeStatementCoverage(entry) {
  const metas = Object.entries(entry.fnMap ?? {}).map(([id, meta]) => ({
    id,
    name: meta.name,
    line: meta.line ?? meta.loc?.start?.line ?? 0,
    start: meta.loc?.start ?? { line: meta.line ?? 0, column: 0 },
    end: {
      line: meta.loc?.end?.line ?? meta.line ?? 0,
      // A null end column means "any column on the end line"
      column: meta.loc?.end?.column ?? null,
    },
  }));

  const stats = new Map(metas.map((m) => [m.id, { total: 0, covered: 0 }]));

  for (const [sid, stmt] of Object.entries(entry.statementMap ?? {})) {
    const start = stmt.start ?? { line: stmt.line ?? 0, column: 0 };
    let owner = null;
    for (const m of metas) {
      if (pos(start, m.start) < 0) continue;
      const endPos = m.end.column === null ? { line: m.end.line, column: Infinity } : m.end;
      if (pos(start, endPos) > 0) continue;
      // Innermost function starts latest
      if (owner === null || pos(m.start, owner.start) > 0) owner = m;
    }
    if (!owner) continue;
    const s = stats.get(owner.id);
    s.total++;
    if ((entry.s?.[sid] ?? 0) > 0) s.covered++;
  }

  return { metas, stats, calls: entry.f ?? {} };
}

/**
 * One-to-one matching of AST functions to istanbul fnMap entries: candidates
 * are ranked by line distance and consumed greedily, so two different
 * functions can never receive the same coverage entry's metrics. Named
 * functions match by name at any distance (istanbul may report the body
 * start of a memo/useCallback-wrapped function instead of the declaration
 * line); anonymous functions rely on line proximity alone.
 */
export function matchFunctions(functions, metas) {
  const pairs = [];
  functions.forEach((fn, fi) => {
    for (const m of metas) {
      const nameOk = fn.isAnon ? m.name.startsWith('(anonymous') : m.name === fn.name;
      if (!nameOk) continue;
      const dist = Math.abs(fn.line - m.line);
      if (fn.isAnon && dist > LINE_TOLERANCE) continue;
      pairs.push({ fi, mi: m.id, dist });
    }
  });
  pairs.sort((a, b) => a.dist - b.dist);

  const result = new Array(functions.length).fill(null);
  const usedMetas = new Set();
  for (const p of pairs) {
    if (result[p.fi] !== null || usedMetas.has(p.mi)) continue;
    result[p.fi] = p.mi;
    usedMetas.add(p.mi);
  }
  return result;
}

export const crap = (complexity, coverageRatio) =>
  complexity ** 2 * (1 - coverageRatio) ** 3 + complexity;

/** Analyze one parsed source against its coverage entry (entry may be null). */
export function analyzeSource(source, entry, filePath) {
  let ast;
  try {
    ({ ast } = parseForESLint(source, { filePath }));
  } catch {
    return null; // unparsable file
  }
  const functions = analyzeFunctions(ast);
  if (!entry) {
    return functions.map((fn) => ({
      name: fn.name,
      line: fn.line,
      complexity: fn.complexity,
      coverage: null,
      matched: false,
      crap: crap(fn.complexity, 0),
    }));
  }

  const { metas, stats, calls } = computeStatementCoverage(entry);
  const matched = matchFunctions(functions, metas);

  return functions.map((fn, i) => {
    const metaId = matched[i];
    let coverage = null;
    if (metaId !== null) {
      const s = stats.get(metaId);
      coverage = s.total > 0 ? s.covered / s.total : (calls[metaId] ?? 0) > 0 ? 1 : 0;
    }
    return {
      name: fn.name,
      line: fn.line,
      complexity: fn.complexity,
      coverage,
      matched: metaId !== null,
      // Unmeasured coverage is scored conservatively as 0%
      crap: crap(fn.complexity, coverage ?? 0),
    };
  });
}

/** Recursively collect analyzed source files (tests excluded). */
export function collectSourceFiles(root) {
  const files = [];
  const visitDir = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const child = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === '__tests__') continue;
        visitDir(child);
      } else if (/\.(ts|tsx)$/.test(child) && !child.includes('.test.')) {
        files.push(child);
      }
    }
  };
  for (const scope of SOURCE_SCOPES) {
    const abs = resolve(root, scope);
    if (!existsSync(abs)) continue;
    if (statSync(abs).isDirectory()) visitDir(abs);
    else files.push(abs);
  }
  return [...new Set(files)].sort();
}

/** Run the report; returns the process exit code. */
export function run(argv = [], cwd = process.cwd()) {
  const strict = argv.includes('--strict');
  const thresholdArg = argv.find((a) => a.startsWith('--threshold='));
  const threshold = thresholdArg ? Number(thresholdArg.split('=')[1]) : THRESHOLD_DEFAULT;

  const coveragePath = resolve(cwd, 'coverage/coverage-final.json');
  if (!existsSync(coveragePath)) {
    console.error('coverage/coverage-final.json not found. Run: npm run coverage');
    return 1;
  }

  const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'));
  const rows = [];

  for (const absPath of collectSourceFiles(cwd)) {
    const entry = coverage[absPath] ?? null;
    const source = readFileSync(absPath, 'utf8');
    const fileRows = analyzeSource(source, entry, absPath);
    if (!fileRows) continue; // unparsable file
    const relPath = relative(cwd, absPath);
    for (const r of fileRows) rows.push({ ...r, file: relPath });
  }

  rows.sort((a, b) => b.crap - a.crap);

  const fmt = (n, w) => String(n).padStart(w);
  console.log('CRAP report (threshold ' + threshold + ')\n');
  console.log(
    `${fmt('CRAP', 7)}  ${fmt('C', 3)}  ${fmt('Cov%', 5)}  ${'Function'.padEnd(28)}  Location`,
  );
  for (const r of rows) {
    const flag = r.crap > threshold ? ' ⚠' : '';
    const covText = r.coverage === null ? '  n/a' : fmt((r.coverage * 100).toFixed(0), 5);
    const note = r.coverage === null ? ' (coverage N/A, scored 0%)' : '';
    console.log(
      `${fmt(r.crap.toFixed(1), 7)}  ${fmt(r.complexity, 3)}  ${covText}  ${r.name.padEnd(28)}  ${r.file}:${r.line}${flag}${note}`,
    );
  }

  const unmeasured = rows.filter((r) => r.coverage === null).length;
  const over = rows.filter((r) => r.crap > threshold);
  console.log(
    `\n${rows.length} functions analyzed, ${over.length} above CRAP ${threshold}, ${unmeasured} without measured coverage.`,
  );
  console.log('Functions with coverage N/A are scored assuming 0% coverage.');

  if (strict && over.length > 0) return 1;
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exit(run(process.argv.slice(2)));
}
