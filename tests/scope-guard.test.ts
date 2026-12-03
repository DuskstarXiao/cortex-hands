import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FORBIDDEN_PATHS,
  evaluateScope,
  matchGlob,
  normalizeRelativePath,
} from '../src/git/scope-guard.js';
import type { FileChange } from '../src/types.js';

function change(p: string): FileChange {
  return { path: p, kind: 'modified', additions: 5, deletions: 1 };
}

describe('ScopeGuard', () => {
  it('normalizes Windows backslashes and leading dots', () => {
    expect(normalizeRelativePath('.\\src\\auth\\login.ts')).toBe('src/auth/login.ts');
    expect(normalizeRelativePath('/src/index.ts/')).toBe('src/index.ts');
  });

  it('matches globs including **, *, ?, and directory prefixes', () => {
    expect(matchGlob('src/auth/jwt/verify.ts', 'src/auth/**')).toBe(true);
    expect(matchGlob('src/auth/login.ts', 'src/auth')).toBe(true);
    expect(matchGlob('src/billing/pay.ts', 'src/auth/**')).toBe(false);
    expect(matchGlob('tests/a.test.ts', 'tests/*.test.ts')).toBe(true);
    expect(matchGlob('tests/nested/a.test.ts', 'tests/*.test.ts')).toBe(false);
    expect(matchGlob('src/v1.ts', 'src/v?.ts')).toBe(true);
  });

  it('flags out-of-scope edits and negated exclusions', () => {
    const violations = evaluateScope(
      [change('src/auth/login.ts'), change('src/auth/secret.ts'), change('src/payments/card.ts')],
      ['src/auth/**', '!src/auth/secret.ts'],
      DEFAULT_FORBIDDEN_PATHS,
    );

    expect(violations).toHaveLength(2);
    expect(violations.map((v) => v.file)).toEqual(['src/auth/secret.ts', 'src/payments/card.ts']);
  });

  it('blocks sensitive files like .env and *.key by default', () => {
    const violations = evaluateScope([change('src/app.ts'), change('.env'), change('certs/prod.key')]);
    expect(violations).toHaveLength(2);
    expect(violations.map((v) => v.file)).toEqual(['.env', 'certs/prod.key']);
  });

  it('allows explicitly whitelisted sensitive path when planner intentionally permits it', () => {
    const violations = evaluateScope([change('.env.example')], ['.env.example']);
    expect(violations).toHaveLength(0);
  });
});
