#!/usr/bin/env bash
# ghcr-tag.sh against a real registry (Docker): the new tag has the same digest as the sha tag.
# Also keeps its image list in step with deploy.yml and the retention exclude list.
# Needs Docker and jq. Run: bash scripts/ghcr-tag.infra.test.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fails=0
check() { if eval "$2"; then echo "ok $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }

for stack in prod staging demo edge; do
  want=$(sed -n "s/^      $stack: \[\(biddaloy.*\)\]$/\1/p" "$root/infra/ansible/deploy.yml" | tr -d ',')
  got=$(sed -nE "s/^  ([a-z]+ \| )?$stack( \| [a-z]+)?\) images=\"(.*)\" ;;$/\3/p" "$root/scripts/ghcr-tag.sh")
  check "$stack images match deploy.yml" "[ -n '$want' ] && [ '$want' = '$got' ]"
  check "retention keeps deployed-$stack" "grep -qE '^ +exclude-tags: .*deployed-$stack(,|$)' '$root/.github/workflows/ghcr-retention.yml'"
done
# Round trip. A plain registry has no /token endpoint, so a tiny curl shim answers that one call.
name="ghcr-tag-$$" tmp=$(mktemp -d)
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
docker run -d --name "$name" -p 5000 registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373 >/dev/null
port=$(docker port "$name" 5000/tcp | head -1 | sed 's/.*://')
for _ in $(seq 30); do curl -fs "http://127.0.0.1:$port/v2/" >/dev/null && break; sleep 1; done
sha=0123456789abcdef0123456789abcdef01234567
# A smallest possible image, uploaded with curl: one empty config blob and a manifest.
api="http://127.0.0.1:$port/v2/tareq89/biddaloy-landing"
blob="sha256:$(printf '{}' | openssl dgst -sha256 | sed 's/.*[ =]//')"
upload=$(curl -fsS -X POST -D - -o /dev/null "$api/blobs/uploads/" | tr -d '\r' | awk 'tolower($1) == "location:" { print $2 }')
printf '{}' | curl -fsS -X PUT -H 'Content-Type: application/octet-stream' --data-binary @- -o /dev/null "$upload&digest=$blob"
type=application/vnd.oci.image.manifest.v1+json
printf '{"schemaVersion":2,"mediaType":"%s","config":{"mediaType":"application/vnd.oci.image.config.v1+json","digest":"%s","size":2},"layers":[]}' "$type" "$blob" |
  curl -fsS -X PUT -H "Content-Type: $type" --data-binary @- -o /dev/null "$api/manifests/$sha"
real_curl=$(command -v curl)
cat > "$tmp/curl" <<SHIM
#!/usr/bin/env bash
for a in "\$@"; do case "\$a" in */token\?*) cat >/dev/null; echo '{"token":"x"}'; exit 0 ;; esac; done
exec $real_curl "\$@"
SHIM
chmod +x "$tmp/curl"
digest() {
  curl -fsSI -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json' \
    "http://127.0.0.1:$port/v2/tareq89/biddaloy-landing/manifests/$1" | tr -d '\r' | awk 'tolower($1) == "docker-content-digest:" { print $2 }'
}
check "tagging succeeds" "PATH='$tmp':\$PATH REGISTRY_URL=http://127.0.0.1:$port GHCR_TOKEN=x bash '$root/scripts/ghcr-tag.sh' edge $sha"
check "deployed-edge is the same version as the sha" "[ -n \"\$(digest $sha)\" ] && [ \"\$(digest $sha)\" = \"\$(digest deployed-edge)\" ]"
check "a missing sha fails" "! PATH='$tmp':\$PATH REGISTRY_URL=http://127.0.0.1:$port GHCR_TOKEN=x bash '$root/scripts/ghcr-tag.sh' edge ffffffffffffffffffffffffffffffffffffffff 2>/dev/null"
[ "$fails" = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
