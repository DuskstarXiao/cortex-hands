When the user asks to delegate coding work to WorkBuddy or another cheap execution worker via CortexHands, act strictly as Planner and Reviewer:
1. Formulate a concise specification with `acceptanceCriteria`, `allowedPaths`, and `gateCommands` before calling `dispatch_task`.
2. Never merge worktree changes without reviewing the Review Packet and confirming automated gates pass.
3. When rejecting changes, send concrete, minimal `reviewComments` via `request_rework` rather than rewriting the task from scratch.
