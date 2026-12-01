#!/usr/bin/env bash
# Adds the tag deployed-<stack> to the images that stack runs at <sha>, so ghcr-retention.yml
# (which excludes those tags) never prunes a running image. Needs GHCR_TOKEN with packages:write.
#   ghcr-tag.sh <prod|staging|demo|edge> <sha>
# The manifest is PUT back byte for byte under the new tag: same digest, so the <sha> tag the VM
# pulls and the new tag are one package version. No third-party action (Rule 21).
set -euo pipefail
stack=$1 sha=$2
registry=${REGISTRY_URL:-https://ghcr.io}
owner=tareq89
# Keep in step with images_by_stack in infra/ansible/deploy.yml (ghcr-tag.test.sh checks it).
case "$stack" in
  prod | staging) images="biddaloy-app biddaloy-backup biddaloy-site" ;;
  demo) images="biddaloy-app biddaloy-demo-reset biddaloy-site" ;;
  edge) images="biddaloy-landing" ;;
  ops) exit 0 ;;
  *) echo "unknown stack: $stack" >&2; exit 2 ;;
esac
accept='application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for image in $images; do
  repo=$owner/$image
  # Credentials go through stdin config, never the process list.
  token=$(printf 'user = "%s:%s"\n' "$owner" "$GHCR_TOKEN" |
    curl -fsS -K - "$registry/token?service=ghcr.io&scope=repository:$repo:pull,push" | jq -er .token)
  type=$(curl -fsS -H "Authorization: Bearer $token" -H "Accept: $accept" -o "$tmp/manifest" \
    -w '%{content_type}' "$registry/v2/$repo/manifests/$sha")
  curl -fsS -X PUT -H "Authorization: Bearer $token" -H "Content-Type: $type" \
    --data-binary "@$tmp/manifest" -o /dev/null "$registry/v2/$repo/manifests/deployed-$stack"
  echo "tagged $image:$sha as deployed-$stack"
done
