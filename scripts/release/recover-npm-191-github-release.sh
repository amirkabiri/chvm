#!/usr/bin/env bash
# Reconcile only the GitHub side of the already-published chvm 1.9.1 release.
# This script has no npm publishing, credential, or tag mutation operation.
set -euo pipefail

repo=amirkabiri/chvm
version=1.9.1
tag=v1.9.1
placeholder=untagged-93af93bfe3525863f97f
draft_id=470871963
tag_commit=cc9935a4182510d3dab399ef38048238bf94d37b
sri='sha512-EQqZp732OpN/rHOlCsmM2GoQcOKemze90Rl+HD1GuBKgO+qgGPt0HxrJrzU9mtaRi+xQL/GOpmctbkF/98UA0Q=='
registry=https://registry.npmjs.org
github=https://api.github.com
asset_paths=(dist/cli.cjs CHANGELOG.md package.json README.md)

die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# = 2 ]] || die 'Usage: recover-npm-191-github-release.sh verify|publish staging-directory'
mode=$1
stage=$2
download() {
  curl -fsS --proto '=https' --max-time 30 -H 'Cache-Control: no-cache' \
    "$1?verification=recovery-${GITHUB_RUN_ID:-local}-$$-$RANDOM" -o "$2"
}
check_local_tag() {
  [[ $(git rev-parse --verify "refs/tags/$tag") = "$tag_commit" ]] || die 'Unexpected local release tag.'
}
github_get() {
  local path=$1 dst=$2
  [[ -n ${GH_TOKEN:-} ]] || die 'GitHub verification requires the workflow-scoped token.'
  printf 'header = "Authorization: Bearer %s"\n' "$GH_TOKEN" | \
    curl --config - -sS --proto '=https' --max-time 25 \
      -H 'Accept: application/vnd.github+json' \
      "$github/repos/$repo/$path" -o "$dst" -w '%{http_code}'
}
check_remote_tag() {
  local status
  status=$(github_get "git/ref/tags/$tag" "$stage/tag.json")
  [[ "$status" = 200 ]] || die "GitHub tag lookup failed with HTTP $status."
  jq -e --arg tag "$tag" --arg sha "$tag_commit" \
    '.ref == ("refs/tags/" + $tag) and .object.type == "commit" and .object.sha == $sha' \
    "$stage/tag.json" >/dev/null || die 'Unexpected public tag or commit.'
}
verified_archive() {
  jq -e --arg v "$version" --arg sri "$sri" --arg tar "$registry/chvm/-/chvm-$version.tgz" \
    '.name == "chvm" and .version == $v and .dist.integrity == $sri and .dist.tarball == $tar' \
    "$stage/npm.json" >/dev/null || die 'Unexpected published npm metadata.'
  [[ "sha512-$(openssl dgst -sha512 -binary "$stage/release.tgz" | openssl base64 -A)" = "$sri" ]] \
    || die 'Published tarball does not match the sealed candidate.'
}
expected_notes() {
  git show -s --format=%B "$tag_commit" | sed '1,2d'
}
validate_assets() {
  local path file
  for path in "${asset_paths[@]}"; do
    file="$stage/assets/${path##*/}"
    tar -xOzf "$stage/release.tgz" "package/$path" | cmp -s - "$file" \
      || die "Broken or changed asset: $path"
    if [[ "$path" != "dist/cli.cjs" ]]; then
      git show "$tag_commit:$path" | cmp -s - "$file" || die "Tag bytes do not match npm: $path"
    fi
  done
  expected_notes | cmp -s - "$stage/notes.md" || die 'Prepared notes differ from the existing tag.'
  grep -Fq 'reject damaged local Chromium catalogs' "$stage/notes.md" || die 'Expected release notes missing.'
}
ensure_remote_absence() {
  local response
  response=$(github_get "releases/tags/$tag" "$stage/release-state.json")
  case "$response" in
    404) ;;
    200) jq -e --argjson id "$draft_id" '.draft == true and .id == $id' \
      "$stage/release-state.json" >/dev/null || die 'A public or different GitHub release already exists.' ;;
    *) die "GitHub release state check failed with HTTP $response." ;;
  esac
}

case "$mode" in
  verify)
    mkdir -- "$stage"
    chmod 700 "$stage"
    mkdir -- "$stage/assets"
    check_local_tag
    check_remote_tag
    download "$registry/chvm/$version" "$stage/npm.json"
    download "$registry/chvm/-/chvm-$version.tgz" "$stage/release.tgz"
    verified_archive
    for path in "${asset_paths[@]}"; do
      tar -xOzf "$stage/release.tgz" "package/$path" >"$stage/assets/${path##*/}"
    done
    expected_notes >"$stage/notes.md"
    validate_assets
    printf 'Verified published npm archive, four assets, and existing %s tag.\n' "$tag"
    ;;
  publish)
    [[ ${GITHUB_EVENT_NAME:-} = push && ${GITHUB_REF:-} = refs/heads/main && ${GITHUB_REPOSITORY:-} = "$repo" && -n ${GH_TOKEN:-} ]] \
      || die 'Publishing is allowed only in the approved main push job.'
    check_local_tag
    check_remote_tag
    verified_archive
    validate_assets
    ensure_remote_absence
    download "$registry/-/package/chvm/dist-tags" "$stage/dist-tags.json"
    jq -e --arg v "$version" '.latest == $v' "$stage/dist-tags.json" >/dev/null \
      || die 'Only reconcile when the fixed version is still the latest on npm.'
    # This draft has been independently resolved by its observed GitHub URL.
    # Never list candidates, choose a different draft, or create another release.
    draft_html="https://github.com/$repo/releases/tag/$placeholder"
    draft_url="repos/$repo/releases/$draft_id"
    upload_url="https://uploads.github.com/repos/$repo/releases/$draft_id/assets"

    check_draft() {
      gh api "$draft_url" >"$stage/draft.json"
      jq -e --arg tag "$tag" --arg pending "$placeholder" --arg url "$draft_html" \
        --arg upload "$upload_url{?name,label}" --argjson id "$draft_id" --arg commit "$tag_commit" --rawfile notes "$stage/notes.md" '
        .draft == true and .prerelease == false and .name == $tag and .id == $id and
        (.tag_name == $tag or .tag_name == $pending) and .html_url == $url and
        .target_commitish == $commit and .author.login == "github-actions[bot]" and
        .upload_url == $upload and
        ((.body // "" | sub("\\n+$"; "")) == ($notes | sub("\\n+$"; ""))) and
        (.assets | type == "array" and length <= 4)
      ' "$stage/draft.json" >/dev/null || die 'Unexpected GitHub draft identity, notes, or upload destination.'
    }

    check_draft
    verified_count=0
    missing=()
    for path in "${asset_paths[@]}"; do
      name=${path##*/}
      expected="sha256:$(sha256sum "$stage/assets/$name" | cut -d' ' -f1)"
      count=$(jq --arg name "$name" '[.assets[] | select(.name == $name)] | length' "$stage/draft.json")
      if [[ "$count" = 0 ]]; then
        missing+=("$stage/assets/$name")
      else
        jq -e --arg name "$name" --arg digest "$expected" \
          '[.assets[] | select(.name == $name and .digest == $digest and .state == "uploaded")] | length == 1' \
          "$stage/draft.json" >/dev/null && [[ "$count" = 1 ]] || die "Refusing unexpected existing asset: $name."
        verified_count=$((verified_count + 1))
      fi
    done
    [[ "$(jq '.assets | length' "$stage/draft.json")" = "$verified_count" ]] || die 'Draft contains an unknown asset.'
    for file in "${missing[@]}"; do
      name=${file##*/}
      expected="sha256:$(sha256sum "$file" | cut -d' ' -f1)"
      status=$(printf 'header = "Authorization: Bearer %s"\n' "$GH_TOKEN" | \
        curl --config - -sS --proto '=https' --max-time 45 --request POST \
          -H 'Accept: application/vnd.github+json' -H 'Content-Type: application/octet-stream' \
          --data-binary "@$file" "$upload_url?name=$name" \
          -w '%{http_code}' -o "$stage/asset-response.json")
      [[ "$status" = 201 ]] || die "GitHub returned HTTP $status uploading $name."
      jq -e --arg name "$name" --arg digest "$expected" \
        '.name == $name and .digest == $digest and .state == "uploaded"' \
        "$stage/asset-response.json" >/dev/null || die "GitHub upload response did not match $name."
    done

    check_draft
    [[ "$(jq '.assets | length' "$stage/draft.json")" = 4 ]] || die 'Expected all four verified assets.'
    for path in "${asset_paths[@]}"; do
      name=${path##*/}
      expected="sha256:$(sha256sum "$stage/assets/$name" | cut -d' ' -f1)"
      jq -e --arg name "$name" --arg digest "$expected" \
        '[.assets[] | select(.name == $name and .digest == $digest and .state == "uploaded")] | length == 1' \
        "$stage/draft.json" >/dev/null || die "GitHub did not confirm expected uploaded bytes for $name."
    done
    check_remote_tag
    gh api --method PATCH "$draft_url" -f tag_name="$tag" -F draft=false -f make_latest=true | \
      jq -e --arg tag "$tag" --argjson id "$draft_id" \
        '.draft == false and .tag_name == $tag and .name == $tag and .id == $id' >/dev/null
    printf 'Published verified GitHub page for existing %s; npm was not written.\n' "$tag"
    ;;
  *) die 'Unknown recovery mode.' ;;
esac
