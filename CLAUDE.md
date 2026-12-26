# For Claude

- Read [docs/architecture.md](docs/architecture.md) first. It tells what each file does, how they talk to each other and what must stay true.
  Then read only the code that is to be changed.
- A change of how the extension works, of a message, of what is stored or of a limit also changes that file, in the same commit.
  It describes the present state, not the history: replace what is no longer true.
- Rules for single sites: `docs/architecture.md`, "Sites". What was found out about a site belongs there.
- Tests first: `node --test test/*.test.mjs` (about 12 seconds).
- There is no build step. The browser may load `extension/` straight from this folder, so every edit there is live after a reload.
- Comments, README and docs are in simple English. Every text that is shown is in English and Vietnamese, in `extension/_locales`.
- Never log links, tokens or the sync code, and never put a secret into the extension.
