export interface CommandCheckResult {
  allowed: boolean;
  reason?: string;
}

const DANGEROUS_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:\/|~|\$HOME|%USERPROFILE%|[A-Za-z]:\\)/i,
    reason: 'Destructive recursive deletion targeting root/home/drive path',
  },
  {
    pattern: /\b(?:Remove-Item|del|rmdir|rd)\b.*(?:-Recurse|\/s).*(?:C:\\|D:\\|\\\*|~)/i,
    reason: 'Destructive Windows recursive deletion targeting drive/root path',
  },
  {
    pattern: /\b(?:curl|wget)\b[^|]*\|\s*(?:sh|bash|zsh|pwsh|powershell)\b/i,
    reason: 'Piping remote script directly into shell is blocked',
  },
  {
    pattern: /\b(?:irm|Invoke-RestMethod|iwr|Invoke-WebRequest)\b[^|]*\|\s*(?:iex|Invoke-Expression)\b/i,
    reason: 'Remote PowerShell download-and-execute (irm | iex) is blocked',
  },
  {
    pattern: /\bgit\s+push\b[^\n]*(?:--force|-f\b|--force-with-lease)/i,
    reason: 'Force-pushing Git history is blocked inside worker sandbox',
  },
  {
    pattern: /\bgit\s+push\b/i,
    reason: 'Pushing to remote Git repositories is blocked inside worker sandbox',
  },
  {
    pattern: /\b(?:mkfs|fdisk|diskpart|format\s+[A-Za-z]:|shutdown|reboot)\b/i,
    reason: 'System disk/power administration commands are blocked',
  },
  {
    pattern: /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/,
    reason: 'Fork bomb pattern detected',
  },
];

/**
 * Evaluates a worker shell command against a high-risk safety denylist before execution.
 */
export function checkCommandSafety(command: string): CommandCheckResult {
  const trimmed = command.trim();
  if (!trimmed) {
    return { allowed: false, reason: 'Empty command' };
  }

  for (const rule of DANGEROUS_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { allowed: false, reason: rule.reason };
    }
  }
  return { allowed: true };
}
