# Rundo for VS Code

Start the Rundo server on this machine. From the Command Palette, select **Rundo: Open Local Chat** and enter the server port. The extension opens the production `/chat` page on `127.0.0.1`; you authenticate in the browser as usual. It never reads files or forwards editor contents or credentials.

This workspace is private. To run the isolated historical editor preview proof, use `node scripts/vscode-host-proof.ts --help` from the repository root.
