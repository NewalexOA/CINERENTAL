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
 * Scope: by default every production TypeScript source under src/ is
 * analyzed. Test infrastructure is excluded:
 *   - directories __tests__ and test (vitest suites and setup files)
 *   - files matching .test. / .spec. (co-located tests)
 *   - .d.ts files (type declarations carry no runtime code)
 * `--scope=categories` restricts the analysis to the legacy category scope
 * (src/features/categories + src/utils/category-utils.ts); any other value
 * is treated as a path. Results of different scopes cover different file
 * sets and are not directly comparable.
 *
 * Usage:
 *   npm run coverage && npm run crap [--strict] [--threshold=10] [--scope=categories]
 *
 * Exit codes: 0 success; 1 with --strict when the analysis is incomplete
 * (parse errors, empty file set) or any function exceeds the threshold
 * (including N/A-coverage functions scored at 0%); 2 on invalid arguments
 * or a missing scope path.
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseForESLint } from '@typescript-eslint/parser';

export const THRESHOLD_DEFAULT = 10;
export const LINE_TOLERANCE = 3;

/** Default scope: every production source under src/. */
export const DEFAULT_SCOPE = ['src'];

/** Legacy scope mirroring the stryker.config.json mutate set. */
export const CATEGORY_SCOPE = ['src/features/categories', 'src/utils/category-utils.ts'];

export const SCOPE_PRESETS = { categories: CATEGORY_SCOPE };

/**
 * Excluded from the default scope. __tests__/test hold vitest suites and the
 * setup file (src/test/setup.ts) — test infrastructure, not production code;
 * .test./.spec. files are co-located tests; .d.ts declarations have no
 * runtime code to cover.
 */
const EXCLUDED_DIRS = new Set(['__tests__', 'test']);
const EXCLUDED_FILE_PATTERNS = [/\.test\./, /\.spec\./, /\.d\.ts$/];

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
 * One-to-one matching of AST functions to istanbul fnMap entries, ranked by
 * position and name and consumed greedily, so one coverage entry can never
 * be assigned to two functions.
 *
 * Candidate rules:
 *   - anonymous functions: positional match within LINE_TOLERANCE lines;
 *   - named functions: exact name match at any distance (istanbul may report
 *     the body start of a memo/useCallback-wrapped function instead of the
 *     declaration line);
 *   - fallback for named functions: a coverage entry whose name is
 *     "<fn.name>_<n>" (ast-v8-to-istanbul disambiguates duplicate names in
 *     one file with numeric suffixes, e.g. a second `same` becomes `same_2`).
 *     Suffix candidates rank below exact matches, so a real `same_2`
 *     function still wins its own entry over a suffixed duplicate.
 */
export function matchFunctions(functions, metas) {
  const pairs = [];
  functions.forEach((fn, fi) => {
    for (const m of metas) {
      const dist = Math.abs(fn.line - m.line);
      if (fn.isAnon) {
        if (!m.name.startsWith('(anonymous')) continue;
        if (dist > LINE_TOLERANCE) continue;
        pairs.push({ fi, mi: m.id, dist, exact: true });
        continue;
      }
      if (m.name === fn.name) {
        pairs.push({ fi, mi: m.id, dist, exact: true });
        continue;
      }
      const suffixed = /^(.*)_(\d+)$/.exec(m.name);
      if (suffixed && suffixed[1] === fn.name) {
        pairs.push({ fi, mi: m.id, dist, exact: false });
      }
    }
  });
  pairs.sort((a, b) => Number(b.exact) - Number(a.exact) || a.dist - b.dist);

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

/** Analyze one parsed source against its coverage entry (entry may be null).
 *  Throws when the source cannot be parsed. */
export function analyzeSource(source, entry, filePath) {
  let ast;
  try {
    ({ ast } = parseForESLint(source, { filePath }));
  } catch (e) {
    throw new Error(`Failed to parse source: ${e.message}`);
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

/** Recursively collect production source files of the given scope (tests excluded). */
export function collectSourceFiles(root, scopePaths = DEFAULT_SCOPE) {
  const files = [];
  const visitDir = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const child = join(dir, e.name);
      if (e.isDirectory()) {
        if (EXCLUDED_DIRS.has(e.name)) continue;
        visitDir(child);
      } else if (/\.(ts|tsx)$/.test(child) && !EXCLUDED_FILE_PATTERNS.some((p) => p.test(e.name))) {
        files.push(child);
      }
    }
  };
  for (const scope of scopePaths) {
    const abs = resolve(root, scope);
    if (!existsSync(abs)) continue;
    if (statSync(abs).isDirectory()) visitDir(abs);
    else files.push(abs);
  }
  return [...new Set(files)].sort();
}

/** Parse --threshold; missing -> default. Invalid values return an error message. */
export function parseThreshold(argv) {
  const arg = argv.find((a) => a.startsWith('--threshold='));
  if (arg === undefined) return { threshold: THRESHOLD_DEFAULT };
  const raw = arg.slice('--threshold='.length).trim();
  if (raw === '') {
    return { error: '--threshold requires a numeric value, e.g. --threshold=10' };
  }
  const value = Number(raw);
  if (Number.isNaN(value) || !Number.isFinite(value) || value < 0) {
    return { error: `invalid --threshold value "${raw}": expected a non-negative finite number` };
  }
  return { threshold: value };
}

/** Parse --scope; missing -> default src scope. Presets expand; anything else is a path. */
export function parseScope(argv) {
  const arg = argv.find((a) => a.startsWith('--scope='));
  if (arg === undefined) return { label: 'src', paths: DEFAULT_SCOPE };
  const raw = arg.slice('--scope='.length).trim();
  if (raw === '') {
    return { error: '--scope requires a value: "categories" or a path' };
  }
  if (SCOPE_PRESETS[raw]) return { label: raw, paths: SCOPE_PRESETS[raw] };
  return { label: raw, paths: [raw] };
}

/** Locate a coverage entry for an absolute source path (absolute or relative keys). */
export function findCoverageEntry(coverage, absPath, cwd) {
  if (coverage[absPath]) return coverage[absPath];
  const rel = relative(cwd, absPath);
  if (coverage[rel]) return coverage[rel];
  for (const key of Object.keys(coverage)) {
    if (resolve(cwd, key) === absPath) return coverage[key];
  }
  return null;
}

/** Run the report; returns the process exit code (0 ok, 1 strict gate, 2 usage error). */
export function run(argv = [], cwd = process.cwd()) {
  const strict = argv.includes('--strict');

  const coveragePath = resolve(cwd, 'coverage/coverage-final.json');
  if (!existsSync(coveragePath)) {
    console.error('coverage/coverage-final.json not found. Run: npm run coverage');
    return 1;
  }

  const thresholdResult = parseThreshold(argv);
  if (thresholdResult.error) {
    console.error(thresholdResult.error);
    return 2;
  }
  const threshold = thresholdResult.threshold;

  const scope = parseScope(argv);
  if (scope.error) {
    console.error(scope.error);
    return 2;
  }
  const missingScopePaths = scope.paths
    .map((p) => resolve(cwd, p))
    .filter((p) => !existsSync(p));
  if (missingScopePaths.length > 0) {
    console.error(`--scope path not found: ${missingScopePaths.join(', ')}`);
    return 2;
  }

  const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'));
  const files = collectSourceFiles(cwd, scope.paths);
  const rows = [];
  const parseErrors = [];

  for (const absPath of files) {
    const entry = findCoverageEntry(coverage, absPath, cwd);
    const source = readFileSync(absPath, 'utf8');
    let fileRows;
    try {
      fileRows = analyzeSource(source, entry, absPath);
    } catch (e) {
      const relPath = relative(cwd, absPath);
      parseErrors.push({ file: relPath, reason: e.message });
      console.error(`SKIPPED (parse error): ${relPath}: ${e.message}`);
      continue;
    }
    const relPath = relative(cwd, absPath);
    for (const r of fileRows) rows.push({ ...r, file: relPath });
  }

  rows.sort((a, b) => b.crap - a.crap);

  const fmt = (n, w) => String(n).padStart(w);
  console.log(`CRAP report (scope: ${scope.label}, threshold ${threshold})\n`);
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
  const measured = rows.length - unmeasured;
  const over = rows.filter((r) => r.crap > threshold);
  const filesWithoutCoverage = files.filter((f) => findCoverageEntry(coverage, f, cwd) === null).length;

  console.log(
    `\nScope "${scope.label}": ${files.length} source files (${filesWithoutCoverage} without coverage entries), ` +
      `${rows.length} functions: ${measured} with measured coverage, ${unmeasured} coverage N/A, ` +
      `${over.length} above CRAP ${threshold}.`,
  );
  console.log('Functions with coverage N/A are scored assuming 0% coverage.');
  console.log('Different scopes analyze different file sets and are not directly comparable.');

  if (strict && (over.length > 0 || parseErrors.length > 0 || files.length === 0)) return 1;
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exit(run(process.argv.slice(2)));
}
