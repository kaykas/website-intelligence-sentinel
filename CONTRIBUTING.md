# Contributing to WIS

Contributions are welcome across protocols, connectors, framework extractors, quality-gate rules, and documentation.

## Development Setup

Requirements: Node.js 20+ and npm.

```bash
npm install
npm run typecheck
npm run build
npm test
npm run hygiene
npm run dogfood
```

## Contribution Rules

1. **Zero runtime dependencies.** Keep `package.json` free of runtime npm packages unless a clear architectural proposal is accepted first. Prefer Node.js built-ins.
2. **Zero-key local defaults.** Any new connector must implement the SPI in `src/connectors/types.ts`, configure credentials strictly via environment variables, and preserve local fallback behavior when keys are unset.
3. **Pass all gates before opening a PR.** Every pull request must pass:
   - `npm run typecheck`
   - `npm run build`
   - `npm test`
   - `npm run hygiene` (zero secrets, personal data, or hardcoded machine paths)
   - `npm run dogfood` (`wis gate` on docs and example sites)
4. **Keep changes focused.** Pair every new rule or protocol behavior with automated tests in `test/`.
5. **No private data.** Never commit personal identities, client domains, `.env` files, or local home-directory paths.

## Reporting Issues

Open a GitHub issue with:

- Node.js version (`node -v`)
- Exact CLI command or MCP payload run
- Expected output vs. observed output
- Minimal sanitized reproduction snippet
