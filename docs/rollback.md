# Worker rollback runbook

Every `providers-dev` deploy uploads the Worker script, its embedded index bundle, and static `dist/` assets together
as one atomic Cloudflare Worker version (`wrangler.jsonc`), tagged by `.github/workflows/publish.yml` with
`--message "commit <sha>"`.

Required environment variables (keep them in the shell environment, never in a committed file):

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

## 1. List recent deployments

Inspect the 10 most recent deployments to identify the last good version ID and its `commit <sha>` message:

```sh
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npx wrangler deployments list
```

## 2. Roll back immediately

Roll back straight to the previous deployed version (omit `<version-id>`), or pin a specific older `<version-id>` from
step 1:

```sh
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npx wrangler rollback --message "rollback: <short reason>"
# Or target a specific version:
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npx wrangler rollback <version-id> --message "rollback to <sha>: <short reason>"
```

Pass `--yes` to skip the interactive confirmation prompt in non-interactive shells.

## 3. Verify live edge responses

Confirm HTTP `200` on the apex HTML page, the v2 metadata endpoint, and Markdown twins:

```sh
for path in "/" "/api/v2/meta" "/index.html.md" "/providers/openrouter/index.html.md"; do
  printf '%s -> ' "$path"
  curl -sS -o /dev/null -w '%{http_code}\n' "https://providers.dev${path}"
done
```

Also spot-check an affected entry twin (`/entries/<provider>/<model>.md`) when rolling back a page or twin change.
Remember that downstream caches may honor the advertised `300s` TTL (`stale-while-revalidate` up to an hour).

## 4. Revert `main` so `Publish` does not re-deploy the bad commit

A Wrangler rollback changes only what is live at the edge. On the next scheduled `Publish` run,
`scripts/deploy-gate.ts` compares the live Worker's `commit <sha>` message against `main` `HEAD` and will re-deploy the
bad commit if it is still at the tip of `main`:

1. Revert the bad commit on GitHub `main` (`git revert <bad-sha>` and push to `upstream main`).
2. Wait for the triggered `Publish` run on GitHub Actions to finish green (or deploy a clean fix forward).
3. Sync the NAS `origin` mirror (either confirm `.forgejo/workflows/follow-github.yml` fast-forwarded it, or push the
   reverted `main` branch with `git push --no-follow-tags origin main`).
