# WorkBuddy Setup & Troubleshooting Guide (Windows & macOS)

CortexHands automatically discovers official **Tencent WorkBuddy Desktop** (`codebuddy` CLI) across Windows and macOS with zero manual path hunting in most cases.

---

## 1. Quick Health Check

Run:

```bash
node dist/index.js doctor
```

You should see:
- `[OK] Node.js: v20+`
- `[OK] Git: ...`
- `[OK] workbuddy (2.x.x)` with the discovered path (e.g. `D:\workbuddy\resources\app.asar.unpacked\cli\bin\codebuddy`)

---

## 2. WorkBuddy 5.11.3+ on Windows (Important Details)

CortexHands handles two Windows-specific quirks automatically:

1. **Custom Install Drives**: Many Windows users install WorkBuddy on `D:\` or `E:\` rather than `C:\Program Files`. CortexHands checks environment overrides, the Windows Uninstall Registry, and common install directories automatically.
2. **`codebuddy-lite-wb.mjs` Bundle Mode**: WorkBuddy `5.11.3+` ships `dist/codebuddy-lite-wb.mjs` instead of `dist/codebuddy`. CortexHands detects this layout and automatically sets:
   - `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1`
   - `CODEBUDDY_CONFIG_DIR=%USERPROFILE%\.workbuddy`

---

## 3. Signing In for Headless CLI Execution

WorkBuddy Desktop `5.11.3+` bundles the stripped headless-only `codebuddy-lite-wb.mjs` (interactive TUI removed), so if headless calls report `Authentication required`, install Tencent's official full CLI once (shares the same Tencent Cloud / WorkBuddy account & quota):

```bash
npm install -g @tencent-ai/codebuddy-code
```

Then launch interactive login once:

```bash
codebuddy
# or: node dist/index.js login-workbuddy
```

Select your region (Chinese Site / International Site), complete browser sign-in, and type `/exit`. CortexHands automatically detects and prioritizes the full standalone CLI on PATH, unwrapping Windows `.cmd` shims cleanly.

---

## 4. Manual Environment Overrides (Optional)

| Environment Variable | Purpose |
| :--- | :--- |
| `CORTEX_HANDS_WORKBUDDY_CLI` | Override exact path to WorkBuddy/CodeBuddy CLI script or binary |
| `CORTEX_HANDS_WORKBUDDY_CONFIG_DIR` | Override config directory (defaults to `~/.workbuddy` if present) |
| `CORTEX_HANDS_DEFAULT_WORKER` | Force default worker (`workbuddy`, `generic-cli`, or `mock`) |
| `CORTEX_HANDS_GENERIC_CLI_CMD` | Enable another local CLI agent, e.g. `opencode run {prompt}` |
| `CORTEX_HANDS_STATE_DIR` | Override task persistence & audit log directory (defaults to `~/.cortex-hands`) |
| `CORTEX_HANDS_LOG_LEVEL` | `debug` / `info` / `warn` / `error` / `silent` (always written to `stderr`) |
