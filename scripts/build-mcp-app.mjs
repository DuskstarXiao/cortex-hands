import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const result = await build({
  entryPoints: [path.join(rootDir, 'src', 'mcp-app', 'client.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: ['es2022'],
  minify: true,
  platform: 'browser',
});

const jsBundle = result.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>CortexHands</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 14px;
    background: var(--color-background-primary, #0f172a);
    color: var(--color-text-primary, #e2e8f0);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    font-size: 13px;
    line-height: 1.5;
  }
  .topbar {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .title { font-size: 15px; font-weight: 700; }
  .muted { color: var(--color-text-secondary, #94a3b8); }
  .small { font-size: 12px; }
  .actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  button, select {
    background: var(--color-background-secondary, #1e293b);
    color: var(--color-text-primary, #e2e8f0);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 7px;
    padding: 5px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-ok { border-color: var(--color-border-success, #22c55e); color: var(--color-text-success, #4ade80); font-weight: 600; }
  .btn-warn { border-color: var(--color-border-warning, #f59e0b); color: var(--color-text-warning, #fbbf24); font-weight: 600; }
  .btn-bad { border-color: var(--color-border-danger, #ef4444); color: var(--color-text-danger, #f87171); }
  .lang-btn { border-color: var(--color-border-info, #38bdf8); color: var(--color-text-info, #38bdf8); font-weight: 600; }
  .pill {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
  }
  .pill-ok { background: rgba(34,197,94,0.16); color: var(--color-text-success, #4ade80); }
  .pill-warn { background: rgba(245,158,11,0.16); color: var(--color-text-warning, #fbbf24); }
  .pill-bad { background: rgba(239,68,68,0.16); color: var(--color-text-danger, #f87171); }
  .pill-info { background: rgba(56,189,248,0.16); color: var(--color-text-info, #38bdf8); }
  .workers-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .worker-chip {
    background: var(--color-background-secondary, #1e293b);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 7px;
    padding: 4px 10px;
    font-size: 12px;
  }
  .dot-on { color: #22c55e; }
  .dot-off { color: #64748b; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .kpi {
    background: var(--color-background-secondary, #1e293b);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 10px;
    padding: 12px;
  }
  .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--color-text-secondary, #94a3b8); }
  .kpi-value { font-size: 20px; font-weight: 700; margin: 4px 0 2px; }
  .card {
    background: var(--color-background-secondary, #1e293b);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 10px;
    overflow: hidden;
  }
  .card-hd {
    padding: 10px 12px;
    border-bottom: 1px solid var(--color-border-primary, #334155);
    display: flex;
    justify-content: space-between;
    font-weight: 600;
  }
  .task-row {
    padding: 10px 12px;
    border-bottom: 1px solid var(--color-border-primary, #334155);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    cursor: pointer;
  }
  .task-row:last-child { border-bottom: none; }
  .task-row:hover { background: rgba(56, 189, 248, 0.08); }
  .task-title { font-weight: 600; }
  .gate-strip { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; }
  .rec-banner {
    background: var(--color-background-secondary, #1e293b);
    border-left: 3px solid var(--color-border-info, #38bdf8);
    padding: 8px 12px;
    border-radius: 6px;
    margin-bottom: 10px;
    font-size: 12px;
  }
  .alert-bad {
    background: rgba(239,68,68,0.12);
    border: 1px solid rgba(239,68,68,0.35);
    color: var(--color-text-danger, #fca5a5);
    border-radius: 8px;
    padding: 8px 12px;
    margin-bottom: 10px;
  }
  .alert-bad ul { margin: 4px 0 0; padding-left: 18px; }
  .action-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .rework-box {
    background: var(--color-background-secondary, #1e293b);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 8px;
    padding: 10px;
    margin-bottom: 12px;
  }
  textarea {
    width: 100%;
    background: var(--color-background-primary, #0f172a);
    color: var(--color-text-primary, #e2e8f0);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 6px;
    padding: 8px;
    font-family: inherit;
    font-size: 12px;
  }
  .section { margin-top: 12px; }
  .sec-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; color: var(--color-text-secondary, #94a3b8); margin-bottom: 6px; }
  .summary-box {
    background: var(--color-background-secondary, #1e293b);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 8px;
    padding: 10px;
    white-space: pre-wrap;
    font-size: 12px;
  }
  .gate-cmd { margin-bottom: 6px; }
  pre.code-box {
    background: rgba(2, 6, 23, 0.72);
    border: 1px solid var(--color-border-primary, #334155);
    border-radius: 8px;
    padding: 10px;
    overflow-x: auto;
    max-height: 300px;
    font-size: 11.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    margin: 6px 0 0;
  }
  .diff-add { color: #4ade80; }
  .diff-del { color: #f87171; }
  .diff-hunk { color: #38bdf8; }
  .busy-bar, .toast-bar {
    padding: 8px 12px;
    border-radius: 8px;
    margin-bottom: 10px;
    font-size: 12px;
    font-weight: 500;
  }
  .busy-bar { background: rgba(56,189,248,0.14); color: var(--color-text-info, #38bdf8); }
  .toast-bar { background: rgba(34,197,94,0.14); color: var(--color-text-success, #4ade80); }
  .empty { padding: 24px; text-align: center; color: var(--color-text-secondary, #94a3b8); }
</style>
</head>
<body>
<div id="app"></div>
<script>${jsBundle}</script>
</body>
</html>`;

const outFile = path.join(rootDir, 'src', 'mcp-app', 'generated-html.ts');
fs.writeFileSync(
  outFile,
  `// Auto-generated by scripts/build-mcp-app.mjs — do not edit manually.\nexport const MCP_APP_HTML = ${JSON.stringify(html)};\n`,
  'utf8',
);
console.log(`Built MCP App HTML bundle (${Buffer.byteLength(html, 'utf8')} bytes) -> ${path.relative(rootDir, outFile)}`);
