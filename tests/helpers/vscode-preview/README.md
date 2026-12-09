# Rundo Local Preview for VS Code

Developer preview. Open this folder in desktop VS Code and press F5 to start its Extension Development Host. It is not published or installed automatically.

This historical fixture is exercised by the editor-host proof, which starts its own loopback test service. Do not use it as a checkout development entry point; use `pnpm dev` for current browser development. In the Extension Development Host on a supported Unix desktop, **Rundo: Import Local Preview Token** lets you explicitly select your private `.rundo-local/local.token` without putting it on the clipboard. To enter it manually, use **Rundo: Set Local Preview Token** and paste only into the masked prompt, never into workspace settings. The extension uses VS Code SecretStorage. Run **Rundo: Open Task Tree** with a task UUID, then use **Rundo Sessions** in Explorer. **Refresh Task Tree** refreshes it, and **Forget Local Preview Token** clears the connection authorization.

This preview connects only over HTTP loopback. Task-tree and trace views display bounded metadata, not editor selections, workspace files, prompts or execution logs. Separate confirmed commands can act on Mock tasks only; they never execute real tools or connect to remote hosts. VS Code UI-host behavior still requires manual acceptance; the test suite checks the controller and loopback data contract without installing VS Code.

See the official [extension manifest](https://code.visualstudio.com/api/references/extension-manifest) and [tree view guide](https://code.visualstudio.com/api/extension-guides/tree-view).

Use **Rundo: Show Local Task Trace** for the open task, or right-click a node in **Rundo Sessions** to inspect that node. The output panel shows up to 50 state/approval events, never prompts or execution logs. Switching tasks or forgetting the token clears visible output. The trace command is read-only.

**Rundo: Preview Local Editor Selection** explicitly opens a separate on-device panel for a short selection in a trusted local workspace file. It shows selected text and the severity/line of overlapping diagnostics, not diagnostic messages. It rejects sensitive files, symlinks, and out-of-workspace paths. The panel is script-free; it does not transmit or persist the selection.

**Rundo: Review Local Diff Artifact** lists only local `.diff` artifacts for the open task or selected task-tree node. Review is read-only and script-free. Long previews are marked as truncated. Opening a preview never applies changes or approves the task.

**Follow Local Task State** opens a bounded, read-only state stream for a selected tree node. It reconnects from the last validated sequence and stops on terminal state, a bounded window, **Stop Following Local Task**, task switch, or token forget. Only state metadata is shown; no prompts, task logs, or diagnostics are streamed.

**Submit Local Mock Task** asks for an explicit text prompt in a trusted workspace and submits only that typed text to the local Mock service. It does not read editor selection, attach files or diagnostics, or start a live Agent. If the service requires approval, review it in the task tree, the Web Channel, or the CLI.

The **Rundo Mock Chat** view in Explorer also accepts a typed message, shows its local task ID, and selects that task in the session tree. Its isolated page has no network access or token; the extension host makes the authorized loopback request.

**Submit Local Mock Task with Selection** is separate from the chat composer. It requires a trusted local file, an explicitly selected range, a typed task and confirmation before saving the exact selection and diagnostic locations to the local Mock ledger. It never attaches an entire file or reads a diagnostic message.

**Review Local Mock Start Approval** appears in the task tree. It shows an explicit modal and submits only the matching task approval; it does not approve file changes, shell commands or real Agent execution.

**Record Local Mock Diff Review** first opens the private preview, then asks for an explicit decision about that exact artifact. This is a local SQLite Mock review only; nothing is applied to files and no real Agent is started.

**Request Local Mock Task Cancellation** is available on a node in the open task tree. After confirmation, it asks the local Mock service to cancel that task; active descendants may also stop. The extension distinguishes a cancellation request from a confirmed stop and does not retry an unconfirmed request automatically.

For an isolated desktop-runner check and the separate manual SecretStorage/UI steps, see [staging validation](../../docs/staging-validation.md). The automatic entry does not install VS Code or treat Mock evidence as live editor acceptance.
