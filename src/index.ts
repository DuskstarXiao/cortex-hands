import { runCli } from './cli/commands.js';

runCli(process.argv.slice(2))
  .then((code) => {
    // Keep process alive in `serve` mode (stdio server holds event loop open)
    if (code !== 0) {
      process.exit(code);
    }
  })
  .catch((err: unknown) => {
    process.stderr.write(
      `[cortex-hands][FATAL] ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
