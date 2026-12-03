import fs from 'node:fs';
import path from 'node:path';

export interface DetectedGates {
  stack: string;
  commands: string[];
}

/**
 * Inspects standard project manifests to propose fast, non-destructive verification gate commands.
 */
export function detectProjectGateCommands(repoRoot: string): DetectedGates {
  // 1. Node.js / TypeScript
  const pkgPath = path.join(repoRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};
      const commands: string[] = [];

      if (scripts.typecheck) {
        commands.push('npm run typecheck');
      }
      if (scripts.lint) {
        commands.push('npm run lint');
      }
      if (scripts.test && !/no test specified/i.test(scripts.test)) {
        commands.push('npm test');
      }

      if (commands.length > 0) {
        return { stack: 'node', commands };
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // 2. Go
  if (fs.existsSync(path.join(repoRoot, 'go.mod'))) {
    return { stack: 'go', commands: ['go test ./...'] };
  }

  // 3. Rust
  if (fs.existsSync(path.join(repoRoot, 'Cargo.toml'))) {
    return { stack: 'rust', commands: ['cargo test'] };
  }

  // 4. Python (pytest)
  const pyProject = path.join(repoRoot, 'pyproject.toml');
  const pytestIni = path.join(repoRoot, 'pytest.ini');
  if (fs.existsSync(pytestIni)) {
    return { stack: 'python', commands: ['pytest -q'] };
  }
  if (fs.existsSync(pyProject)) {
    try {
      const content = fs.readFileSync(pyProject, 'utf8');
      if (/pytest/i.test(content)) {
        return { stack: 'python', commands: ['pytest -q'] };
      }
    } catch {
      // ignore
    }
  }

  return { stack: 'unknown', commands: [] };
}
