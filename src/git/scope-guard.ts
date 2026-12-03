import type { FileChange, ScopeViolation } from '../types.js';

export const DEFAULT_FORBIDDEN_PATHS = [
  '.env',
  '.env.*',
  '**/.env',
  '**/.env.*',
  '**/*.pem',
  '**/*.key',
  '**/*.p12',
  '.git/**',
];

/**
 * Normalize paths to POSIX forward-slash relative paths without leading "./".
 */
export function normalizeRelativePath(inputPath: string): string {
  return inputPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

/**
 * Lightweight zero-dependency glob matcher supporting *, **, ?, and directory prefixes.
 */
export function matchGlob(filePath: string, rawPattern: string): boolean {
  const normalizedFile = normalizeRelativePath(filePath);
  const pattern = normalizeRelativePath(rawPattern);
  if (!pattern) return false;

  // Treat bare directory prefix like "src/auth" as matching "src/auth/**"
  const effectivePattern =
    !pattern.includes('*') && !pattern.includes('?') && normalizedFile.startsWith(pattern + '/')
      ? `${pattern}/**`
      : pattern;

  const regexStr = globToRegexString(effectivePattern);
  const regex = new RegExp(`^${regexStr}$`, process.platform === 'win32' ? 'i' : '');
  return regex.test(normalizedFile);
}

function globToRegexString(pattern: string): string {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // Consume optional trailing slash after **
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      out += '[^/]';
      i += 1;
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      out += '\\' + ch;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/**
 * Evaluates changed files against allowedPaths and forbiddenPaths.
 * Negated patterns inside allowedPaths (starting with "!") act as exclusions.
 */
export function evaluateScope(
  changedFiles: FileChange[],
  allowedPaths: string[] = [],
  forbiddenPaths: string[] = DEFAULT_FORBIDDEN_PATHS,
): ScopeViolation[] {
  const violations: ScopeViolation[] = [];

  const positiveAllowed = allowedPaths.filter((p) => !p.startsWith('!'));
  const negatedAllowed = allowedPaths
    .filter((p) => p.startsWith('!'))
    .map((p) => p.slice(1));

  for (const change of changedFiles) {
    const relPath = normalizeRelativePath(change.path);

    // 1. Forbidden path check (unless explicitly whitelisted by exact/positive allowed path)
    const explicitlyAllowed =
      positiveAllowed.length > 0 && positiveAllowed.some((pat) => matchGlob(relPath, pat));

    const matchedForbidden = forbiddenPaths.find((pat) => matchGlob(relPath, pat));
    if (matchedForbidden && !explicitlyAllowed) {
      violations.push({
        file: relPath,
        reason: `Matches forbidden sensitive path pattern "${matchedForbidden}"`,
      });
      continue;
    }

    // 2. Explicit exclusion inside allowedPaths
    const matchedNegated = negatedAllowed.find((pat) => matchGlob(relPath, pat));
    if (matchedNegated) {
      violations.push({
        file: relPath,
        reason: `Excluded by scope rule "!${matchedNegated}"`,
      });
      continue;
    }

    // 3. Whitelist check when allowedPaths is specified
    if (positiveAllowed.length > 0 && !explicitlyAllowed) {
      violations.push({
        file: relPath,
        reason: `Outside allowed scope (${positiveAllowed.join(', ')})`,
      });
    }
  }

  return violations;
}
