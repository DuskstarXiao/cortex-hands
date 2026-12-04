export type TaskStatus =
  | 'QUEUED'
  | 'ISOLATING'
  | 'RUNNING'
  | 'GATING'
  | 'AWAITING_REVIEW'
  | 'REWORK'
  | 'MERGING'
  | 'COMPLETED'
  | 'ABORTED'
  | 'FAILED';

export type MergeStrategy = 'squash' | 'merge' | 'patch-only';

export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export interface FileChange {
  path: string;
  kind: ChangeKind;
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface ScopeViolation {
  file: string;
  reason: string;
}

export interface GateCommandResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  summary: string;
  rawOutputChars: number;
}

export interface GateReport {
  passed: boolean;
  scopePassed: boolean;
  commandsPassed: boolean;
  scopeViolations: ScopeViolation[];
  commandResults: GateCommandResult[];
  changedFiles: FileChange[];
  diffStat: string;
  diffExcerpt: string;
  diffTruncated: boolean;
  totalDiffLines: number;
  rawOutputChars: number;
  compressedPacketChars: number;
}

export interface WorkerUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  totalCostUsd?: number;
  numTurns?: number;
  durationMs?: number;
  model?: string;
}

export interface TaskEvent {
  timestamp: string;
  type: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface RoundRecord {
  round: number;
  prompt: string;
  startedAt: string;
  finishedAt?: string;
  sessionId?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  cancelled?: boolean;
  rawOutputChars: number;
  assistantSummary: string;
  errors: string[];
  usage?: WorkerUsage;
  gateReport?: GateReport;
}

export interface TaskRecord {
  id: string;
  title: string;
  repoRoot: string;
  baseBranch: string;
  baseCommit: string;
  branch: string;
  worktreePath: string;
  worker: string;
  model?: string;
  status: TaskStatus;
  acceptanceCriteria: string[];
  allowedPaths: string[];
  forbiddenPaths: string[];
  gateCommands: string[];
  maxRounds: number;
  maxTurnsPerRound: number;
  timeoutMs: number;
  currentRound: number;
  sessionId?: string;
  rounds: RoundRecord[];
  events: TaskEvent[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  mergedCommit?: string;
  patchFilePath?: string;
  abortReason?: string;
  circuitBreakerTriggered: boolean;
  circuitBreakerReason?: string;
}

export interface DispatchTaskInput {
  repoPath: string;
  title: string;
  prompt: string;
  acceptanceCriteria: string[];
  allowedPaths?: string[];
  forbiddenPaths?: string[];
  gateCommands?: string[];
  autoDetectGates?: boolean;
  worker?: string;
  model?: string;
  maxRounds?: number;
  maxTurnsPerRound?: number;
  timeoutMs?: number;
  async?: boolean;
}

export interface BatchSubtaskInput {
  title: string;
  prompt: string;
  acceptanceCriteria: string[];
  allowedPaths?: string[];
  gateCommands?: string[];
  autoDetectGates?: boolean;
  worker?: string;
  model?: string;
  maxRounds?: number;
  maxTurnsPerRound?: number;
  timeoutMs?: number;
}

export interface DispatchBatchInput {
  repoPath: string;
  tasks: BatchSubtaskInput[];
  maxConcurrency?: number;
  defaultWorker?: string;
  defaultModel?: string;
}

export interface BatchTaskOutcome {
  title: string;
  ok: boolean;
  taskId?: string;
  status?: TaskStatus;
  reviewPacket?: ReviewPacket;
  error?: string;
}

export interface BatchDispatchResult {
  repoRoot: string;
  totalTasks: number;
  succeeded: number;
  failed: number;
  scopeOverlapWarnings: string[];
  results: BatchTaskOutcome[];
}

export interface ReworkTaskInput {
  taskId: string;
  reviewComments: string;
  focusFiles?: string[];
  additionalGateCommands?: string[];
  async?: boolean;
}

export interface ApproveTaskInput {
  taskId: string;
  mergeStrategy?: MergeStrategy;
  commitMessage?: string;
  forceWithoutGatePass?: boolean;
  autoStash?: boolean;
}

export interface ReviewPacket {
  taskId: string;
  title: string;
  status: TaskStatus;
  worker: string;
  currentRound: number;
  maxRounds: number;
  sessionId?: string;
  branch: string;
  worktreePath: string;
  acceptanceCriteria: string[];
  circuitBreakerTriggered: boolean;
  circuitBreakerReason?: string;
  latestAssistantSummary: string;
  latestErrors: string[];
  gateReport?: GateReport;
  recommendation: string;
}

export interface WorkerDetectionResult {
  name: string;
  available: boolean;
  version?: string;
  executablePath?: string;
  authenticated?: boolean;
  details: string;
  remediation?: string;
}

export interface TelemetrySummary {
  range: 'today' | '7d' | 'all';
  generatedAt: string;
  totalTasks: number;
  completedTasks: number;
  abortedTasks: number;
  failedTasks: number;
  activeTasks: number;
  firstPassApprovalRate: number;
  averageRoundsPerCompletedTask: number;
  totalWorkerDurationMs: number;
  totalWorkerRawChars: number;
  totalReviewPacketChars: number;
  contextCompressionPercent: number;
  totalWorkerUncachedInputTokens: number;
  totalWorkerCacheReadTokens: number;
  totalWorkerOutputTokens: number;
  totalWorkerCostUsd: number;
  estimatedPlannerTokensSaved: number;
  scopeViolationsCaught: number;
  gateFailuresCaught: number;
  circuitBreakersTriggered: number;
  byWorker: Record<
    string,
    {
      tasks: number;
      completed: number;
      totalRounds: number;
      totalDurationMs: number;
      totalCostUsd: number;
      models: string[];
    }
  >;
}
