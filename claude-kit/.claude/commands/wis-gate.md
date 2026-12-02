Run the fail-closed WIS anti-AI copy and design-tells gate on modified files or the entire site.

Steps:
1. Invoke `wis_gate` via MCP (or run `npx --no-install wis gate --staged --json` to check git-staged files under the current directory before committing). The gate covers Markdown, HTML, JSX/TSX, Astro, Svelte, mdsvex, Vue, CSS, and SVG files.
2. If any copy or design findings fire, list exact file paths, line numbers, rule codes, and fixes.
3. For Markdown or text prose files (`.md`, `.mdx`, `.txt`), you may optionally run `npx --no-install wis gate --fix` to scrub plain prose copy tells safely (`--fix` never rewrites `.tsx`, `.jsx`, `.html`, `.css`, code blocks, YAML frontmatter, URLs, or HTML attributes).
4. Rewrite any remaining flagged copy into plain, active human prose and replace flagged visual patterns in markup/CSS with clean semantic elements and solid styling.
5. Re-run `wis_gate` until it reports `pass: true` with zero findings.
