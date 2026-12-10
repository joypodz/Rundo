# Web intake: what the local latency proof measures

`node tests/proofs/web-receipt-latency.ts --samples 100 --warmup 10` (Node 24.4+ on Linux/macOS, after installing the workspace dependencies). No model account, live IM, browser download, PostgreSQL or Redis is required. Temporary private files and the loopback listener are removed after the run.

The benchmark sends sequential authenticated POSTs to the **real Hono listener** on 127.0.0.1. It times each complete HTTP response, including the file-backed SQLite commit and JSON body read, not just the first byte. It reports the sample count, nearest-rank p50/p95, maximum and number at or above each target; warm-ups are excluded.

- **Busy Worker, <150 ms target:** a synthetic ACP process has already received one approved prompt and emitted a real stdio update. The benchmark records new, pending-approval receipts while that foreground turn is held behind a release signal.
- **Unavailable local executor, <200 ms target:** after that same Worker finishes, its registered workspace identity is replaced. The benchmark records receipts marked `no_executor` while an independent readiness request is held open. The last successful binding must not be reused as a fallback. Cloud/shared-mode node discovery is not inferred from this local result.

The default integration test (`tests/integration/web-main-receipt.test.ts`) checks causal order, durable task identity on retry, and that an approved task remains queued while its executor is unavailable. It does **not** fail CI based on the workstation's wall-clock speed. For an optional actual UI check, set `RUNDO_BROWSER_TOOL` to a local directory containing playwright-core and `RUNDO_BROWSER_EXECUTABLE` to a sandbox-capable Chromium executable, then run `node tests/proofs/web-receipt-browser.ts`. It checks that the shipped `/chat` page visibly shows the approval receipt and the connection guidance while the corresponding barriers are still closed.

These numbers do not measure WAN latency, browser paint, remote IM delivery, cold startup, or ACP execution/completion speed. They are not an end-user or cluster SLA.
