# Publish checklist — Day 22-28

The MCP server code is ready (`dist/` builds, all 8 tools verified via stdio). The remaining steps require credentials that this environment doesn't have:

## 1. GitHub repo

The mcp-server currently lives as a subdirectory of `localgov-jp/`. To extract to a standalone repo for npm + registry submission:

```bash
cd /root/localgov-jp
git subtree split --prefix=mcp-server -b mcp-only
# create the repo (locally or via the GitHub UI), then push:
git push git@github.com:localgov-jp/localgov-mcp-server.git mcp-only:main
```

Or copy the directory if you prefer a fresh history:

```bash
cp -r /root/localgov-jp/mcp-server /tmp/localgov-mcp-server
cd /tmp/localgov-mcp-server
git init && git add . && git commit -m "Initial public release of @localgov-jp/mcp-server"
gh repo create localgov-jp/localgov-mcp-server --public --push --source=.
```

## 2. npm publish

Pre-built tarball ready: **`/tmp/localgov-jp-mcp-server-0.1.0.tgz`** (11 KB, 7 files).

After `npm login` (and confirming you own the `@localgov-jp` org):

```bash
npm publish /tmp/localgov-jp-mcp-server-0.1.0.tgz --access=public
```

Or rebuild before publishing:

```bash
cd /root/localgov-jp/mcp-server
npm run build
npm publish --access=public
```

## 3. Smithery registry

`smithery.yaml` is checked in. Submit via the Smithery web UI at https://smithery.ai/new (paste GitHub repo URL).

## 4. Anthropic MCP registry

Submit at https://registry.modelcontextprotocol.io/ (PR against `modelcontextprotocol/servers` or use their submission form, depending on current process).

## 5. Press / outreach

Drafts already in:
- `/root/localgov-jp/docs/outreach/mcp-press-release-draft.md`
- `/root/localgov-jp/docs/outreach/mcp-partner-emails.md`

## 6. Cross-post to Jグランツ MCP repo

Send the partner email in `mcp-partner-emails.md` §2 to the Jグランツ MCP maintainers, optionally with a PR adding LocalGov.jp to their README "Related projects" section.

---

After publish, deferred items:
- Provision `CITATION_ED25519_SECRET` / `CITATION_ED25519_PUBLIC` Worker secrets so `/api/cite/:id` returns signed receipts (currently returns 503 after paywall).
- Wire the cron worker that reads `webhook_subscriptions` and POSTs HMAC-signed delivery events.
