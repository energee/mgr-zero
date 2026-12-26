# Dreaming: design decisions

Status: shipped 2026-08-31. The workflow is `.github/workflows/dreaming.yml`.
The prompt, including the list of files it may edit, is
`.agents/agents/dreaming.md`. This file keeps the reasons and the GitHub App setup.

A scheduled CI job reads merged work and curates the living agent docs, so each
session starts from accurate context. The idea is Anthropic's "dreaming"
(Managed Agents memory consolidation). That version reads session transcripts.
CI has none, so the inputs are the commits and PRs since the last accepted dream
read `dev` (the parent of its commit, so PRs merged while it was open count), plus
any committed `.remember/today-*.md` digests. The remember plugin retires those
digests locally, so they are often absent.

## Decisions

| Decision | Reason |
| --- | --- |
| Run daily or by manual dispatch, not once per merge | One run covers a batch of merges, so the cost is not paid per merge. `refs/dreaming/last-checked` skips a quiet day |
| The model job is read-only on GitHub. A separate publish job writes | The model never holds a token that can push |
| Publish rebuilds one clean commit from the recorded `dev` head and the final file tree | The model job's commit history is not trusted: a middle commit could hold a secret that a later one deleted |
| The model job hands over a `git bundle`, not a patch | A `--3way` patch needs the original blobs, and a blob made by a merge exists in no pushed ref |
| Publish never merges `dev` again | The two jobs could disagree about whether `dreaming/main` still merges. Work that lands during a run leaves the PR one merge behind, and the next dream absorbs it |
| A `dreaming/main` that no longer merges is rebuilt from `dev` | Otherwise every scheduled run would fail. The run logs a warning, the PR body says so, and unmerged dream edits are dropped |
| The push uses `--force-with-lease` on the head the model job read | A commit a reviewer pushes mid-run rejects the push instead of being overwritten |
| A failed or refused publish does not advance `last-checked` | The next run retries the same window. Publish also refuses if the PR changed during the run |
| `dreaming.md` may edit itself | The workflow enforces the file list, not the prompt |

## MGR GitHub App setup

Dream PRs come from the MGR GitHub App (`mgr[bot]`). The documentation and HTTP
API workflows publish with the same app. None of the three can publish until
both values in step 5 exist.

Create the app once (GitHub → Settings → Developer settings → GitHub Apps →
New GitHub App):

1. Name **MGR** (slug `mgr`; PRs then show as `mgr[bot]`). Homepage
   `https://github.com/energee/mgr-zero`. Uncheck webhooks.
2. Repository permissions: **Contents** Read and write, **Pull requests**
   Read and write, **Issues** Read-only, **Metadata** Read-only.
3. Install on this account, only on `mgr-zero`.
4. Upload `docs/brand/mgr-github-app-icon.png` as the app logo (GitHub
   circle-crops it). That PNG is a 1024px raster of the canonical mark in
   `app/icon.svg` / `lib/mgr-icon.ts`; do not draw a second logo.
5. Generate a private key. Then:
   `gh variable set MGR_APP_ID --body '<app id>'`
   `gh secret set MGR_APP_PRIVATE_KEY < /path/to/mgr-private-key.pem`

## Scope

Dreaming never edits specs or plans. It links them and reports drift. A local
`/dream` skill is not built; add one only if needed.
