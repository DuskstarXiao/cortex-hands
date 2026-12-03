import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { MergeStrategy } from '../types.js';

export const PROJECT_CONFIG_FILENAME = '.cortex-hands.json';

export const ProjectConfigSchema = z
  .object({
    defaultWorker: z.string().min(1).optional(),
    defaultModel: z.string().min(1).optional(),
    maxRounds: z.number().int().min(1).max(10).optional(),
    maxTurnsPerRound: z.number().int().min(1).max(50).optional(),
    timeoutMs: z.number().int().min(5_000).max(1_800_000).optional(),
    allowedPaths: z.array(z.string()).optional(),
    forbiddenPaths: z.array(z.string()).optional(),
    gateCommands: z.array(z.string()).optional(),
    autoDetectGates: z.boolean().optional(),
    mergeStrategy: z.enum(['squash', 'merge', 'patch-only']).optional(),
  })
  .strict();

export type ProjectConfig = z.infer<typeof ProjectConfigSchema> & {
  mergeStrategy?: MergeStrategy;
};

/**
 * Loads optional repository-level `.cortex-hands.json` defaults.
 * Returns empty object when not present; throws a descriptive error on malformed config.
 */
export function loadProjectConfig(repoRoot: string): ProjectConfig {
  const filePath = path.join(repoRoot, PROJECT_CONFIG_FILENAME);
  if (!fs.existsSync(filePath)) {
    return {};
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err: unknown) {
    throw new Error(
      `Invalid JSON in ${PROJECT_CONFIG_FILENAME}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const parsed = ProjectConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid ${PROJECT_CONFIG_FILENAME}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return parsed.data;
}
