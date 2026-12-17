#!/usr/bin/env bash
# Usage: file-doc-findings.sh <findings.jsonl> <agent name>
# Model output contributes only allowlisted enums. Report jobs serialize all
# callers with the documentation-findings concurrency group (queue: max).
set -euo pipefail
file=$1 agent=$2

findings=$(jq -c -s '
  def member($values): type == "string" and (. as $value | $values | index($value) != null);
  if all(.[];
    type == "object" and
    (.category | member(["missing", "outdated", "contradiction", "duplicate", "link", "customer", "api"])) and
    (.area | member(["staff", "portal", "chooser", "integrations", "api", "operations", "readme", "agents"])) and
    (.severity | member(["P0", "P1", "P2", "P3", "P4"]))
  ) then
    group_by([.category, .area]) | map({
      category: .[0].category, area: .[0].area, severity: (map(.severity) | min)
    })
  else error("Invalid findings") end
' "$file" 2>/dev/null) || {
  echo 'Malformed findings file: expected category, area and severity enums.' >&2
  exit 1
}
[ "$findings" != '[]' ] || { echo 'No documentation findings.'; exit 0; }

case "$agent" in
  'documentation agent'|'dreaming agent'|'http api agent') ;;
  *) echo 'Unknown documentation agent.' >&2; exit 1 ;;
esac
# These values come from Actions, never from the model or artifact. Fix the
# origin and validate the path components before constructing the evidence URL.
[[ ${GITHUB_REPOSITORY:-} =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && ${GITHUB_RUN_ID:-} =~ ^[0-9]+$ ]] || {
  echo 'Missing trusted GitHub run context.' >&2
  exit 1
}
evidence="https://github.com/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
artifact=${FINDINGS_ARTIFACT_URL:-}
if [ -n "$artifact" ]; then
  artifact_id=${artifact#"$evidence/artifacts/"}
  [[ "$artifact" = "$evidence/artifacts/$artifact_id" && "$artifact_id" =~ ^[0-9]+$ ]] || {
    echo 'Invalid trusted findings artifact URL.' >&2
    exit 1
  }
fi

# Paginate both states without GitHub search's result cap. Do not depend on a
# label: removing it or editing severity must not create a second identity.
issues=$(gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/issues?state=all&per_page=100" \
  | jq --arg owner "${GITHUB_REPOSITORY%/*}" '[.[][] | select(has("pull_request") | not)
    | select(.user.login == "github-actions[bot]" or .user.login == $owner)
    | select(.title | startswith("Docs gap: ")) | {number,title,state}]')

while IFS=$'\t' read -r category area severity; do
  prefix="Docs gap: $category / $area"
  existing=$(jq -c --arg prefix "$prefix" '
    [.[] | select(.title | startswith($prefix + " ["))
      | select(.title | test(" \\[P[0-4]\\]$"))
      | select(.title | length == ($prefix | length) + 5)]
    | sort_by([(.state != "open"), .number]) | .[0] // empty
  ' <<< "$issues")
  body=$(printf 'Documentation gap: **%s / %s**.\n\nReported by the %s. [Audit run](%s).\n\nReview this area against the current application and documentation. Close this issue only when the gap is resolved. Later audits omitting this gap do not resolve it. Severity can be edited in the title; automated reports only escalate it.' "$category" "$area" "$agent" "$evidence")
  if [ -n "$artifact" ]; then
    body=$(printf '%s\n\n[Findings artifact (repository access required)](%s).' "$body" "$artifact")
  fi
  if [ -z "$existing" ]; then
    gh issue create --title "$prefix [$severity]" --label documentation --body "$body"
    continue
  fi
  number=$(jq -r '.number' <<< "$existing")
  current=$(jq -r '.title | capture("\\[(?<severity>P[0-4])\\]$").severity' <<< "$existing")
  if [[ "$severity" < "$current" ]]; then
    gh issue edit "$number" --title "$prefix [$severity]"
  fi
  if [ "$(jq -r '.state' <<< "$existing")" = closed ]; then
    gh issue reopen "$number"
  fi
  # Link new evidence once without opening another thread or notifying subscribers on every run.
  link="[Audit $GITHUB_RUN_ID]($evidence)"
  if [ -n "$artifact" ]; then link="$link · [Artifact]($artifact)"; fi
  gh issue view "$number" --json body | jq -r --arg link "$link" --arg url "${artifact:-$evidence}" '
    if (.body // "" | contains($url)) then empty else (.body // "") + "\n\n" + $link end
  ' > "$file.links"
  if [ -s "$file.links" ]; then gh issue edit "$number" --body-file "$file.links"; fi
done < <(jq -r '.[] | [.category, .area, .severity] | @tsv' <<< "$findings")
