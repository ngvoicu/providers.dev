# Publishing providers-dev-reading

Not shipped in the package. Read on 2026-12-02.

## How a version is published

1. In one commit on `main`: the new `version` in `package.json`, the same in `examples.json` (`reader`), a row in the
   README's version table (the package version and the API version it reads, the `API` export), and a
   `## [X.Y.Z] - date` entry in `CHANGELOG.md`. `npm run check` at the repository's root runs the package's tests.
2. Push `main` to GitHub, then the NAS.
3. Tag that commit `reading-vX.Y.Z` and push the tag to GitHub: `git tag reading-vX.Y.Z <commit>`,
   `git push upstream reading-vX.Y.Z`.

The tag starts `.github/workflows/publish-reading.yml`:

| Job | What it does | Permissions |
|---|---|---|
| `test` | The tag is `reading-vX.Y.Z` at a commit of `main`. `package.json` names `X.Y.Z`, as do `examples.json` (`reader`), the README's table and the changelog. The name, `repository.url` exactly `git+https://github.com/ngvoicu/providers.dev.git` (trusted publishing requires it), not private, no runtime dependency, no lifecycle script, no `.npmrc`. If npm already has `X.Y.Z` it stops, green, and publishes nothing. Else `npm ci` (TypeScript only), the build of `dist/`, the tests on the source, `npm pack`, the same tests on the unpacked archive (`test/packed.ts`, which also checks the archive's exact file list), and the archive's sha512 recorded and uploaded. | `contents: read` |
| `publish` | Downloads that archive, checks its sha512 and version, and runs `npm publish --provenance --ignore-scripts --access public` on it through npm's trusted publisher (OIDC). No checkout, no install, no script. | `id-token: write`, `contents: read`, `actions: read`; environment `npm` |

Only github.com runs it. There is no npm token anywhere. A version on npm is never published again; a bad version is
fixed by a greater one, and `npm deprecate providers-dev-reading@<bad> "…"` marks it.

## What npm requires for a package that does not exist yet

- **A trusted publisher can only be set on a package that already exists.** `npm trust` lists among its
  prerequisites: "Package must exist: The package you're configuring must already exist on the npm registry"
  ([npm-trust](https://docs.npmjs.com/cli/v11/commands/npm-trust)). On the website it is set in the package's
  Settings ([Trusted publishing](https://docs.npmjs.com/trusted-publishers)), which a name not yet taken does not
  have. npm has no "pending" publisher for a new name, as PyPI and NuGet have; npm's documentation issue asking how a
  first publish should be done is still open with no answer from npm
  ([npm/documentation#1926](https://github.com/npm/documentation/issues/1926)), and its reporters published the first
  version by hand.
- **So the first version, 1.0.0, is published by hand** by the owner, signed in with `npm login` and two-factor
  authentication. It has no provenance. Every version the workflow publishes has it: "When you publish using trusted
  publishing from GitHub Actions or GitLab CI/CD, npm automatically generates and publishes provenance attestations"
  for a public package from a public repository.
- **Staged publishing does not avoid it:** staging a package that does not exist "publishes a placeholder version of
  the package with the version `0.0.0-stage`. This placeholder version is publicly available"
  ([Staged publishing](https://docs.npmjs.com/staged-publishing)), and staging still needs the owner's login.
- **A new trusted publisher must publish within 2 days**, or it expires and must be deleted and made again. So it is
  set on the day the next version (1.1.0) is ready, not on the day of 1.0.0.
- **It names** the user `ngvoicu`, the repository `providers.dev`, the workflow file `publish-reading.yml` (the name
  only) and the environment `npm`, all case-sensitive; npm does not check them when they are saved. Publishers made
  after 2026-09-03 allow only `npm stage publish` unless `npm publish` is ticked under allowed actions.
- **The run needs** npm 11.5.1 or later (Node 24 has it; the workflow checks), `id-token: write`, a GitHub-hosted
  runner, and `repository.url` matching the repository.

## The owner's one-time steps

**On GitHub, before the first tag:**

1. github.com/ngvoicu/providers.dev → Settings → Environments → New environment → name `npm` → Configure environment.
2. Under "Deployment branches and tags": choose "Selected branches and tags" → Add deployment branch or tag rule →
   Ref type "Tag", name pattern `reading-v*` → Add rule. No secret, no reviewer. Only a tag `reading-v*` can then
   run the `publish` job.

**The first version, 1.0.0, by hand, on the Mac:**

3. `npm login` with the account that publishes pi-cache-keeper and pi-provimux (two-factor authentication on);
   `npm whoami` shows it.
4. From a fresh clone of the commit the chief names:
   ```sh
   git clone https://github.com/ngvoicu/providers.dev.git /tmp/providers-dev-reading-first
   cd /tmp/providers-dev-reading-first && git checkout <the commit>
   cd packages/reading
   npm ci && npm run check
   npm pack --ignore-scripts
   npm publish --ignore-scripts --access public providers-dev-reading-1.0.0.tgz
   npm view providers-dev-reading version
   ```
   `npm run check` builds `dist/`, runs the tests on the source and on the packed archive; npm asks for the second
   factor at `npm publish`.
5. The tag: `git tag reading-v1.0.0 <the commit> && git push https://github.com/ngvoicu/providers.dev.git
   reading-v1.0.0`. The workflow finds 1.0.0 on npm and publishes nothing; its run shows the version check passed.

**The trusted publisher, on the day 1.1.0 is ready (it expires unused after 2 days):**

6. npmjs.com → sign in → avatar → Packages → providers-dev-reading → Settings → Trusted Publisher → GitHub Actions.
7. Organization or user `ngvoicu`; Repository `providers.dev`; Workflow filename `publish-reading.yml`; Environment
   name `npm`; Allowed actions: tick `npm publish`. Save, and confirm with the second factor. Or on the Mac (npm 11.15
   or later):
   ```sh
   npm trust github providers-dev-reading --file publish-reading.yml --repo ngvoicu/providers.dev --env npm --allow-publish
   npm trust list providers-dev-reading
   ```
8. Within the 2 days: 1.1.0 on `main`, then the tag `reading-v1.1.0` pushed to GitHub. The workflow publishes it;
   its page on npmjs.com shows "Provenance" with the commit.
9. Then no more tokens: providers-dev-reading → Settings → Publishing access → "Require two-factor authentication and
   disallow tokens" → Update Package Settings. Trusted publishing keeps working.
