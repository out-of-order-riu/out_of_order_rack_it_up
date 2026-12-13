#!/usr/bin/env bash
set -euo pipefail
: "${VERSION:?}" "${CHANNEL:?}" "${GITHUB_SHA:?}" "${IMAGE:?}"
echo "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
expected=$(docker image inspect -f '{{.Id}}' outoforder:test)
for tag in "$VERSION" "sha-$GITHUB_SHA" "$CHANNEL"; do
  ref="$IMAGE:$tag"
  if [[ "$tag" != "$CHANNEL" ]]; then
    if docker buildx imagetools inspect "$ref" 2>lookup.err; then
      docker pull --platform linux/amd64 "$ref"
      test "$(docker image inspect -f '{{.Id}}' "$ref")" = "$expected"
      continue
    fi
    grep -Fxq "ERROR: $ref: not found" lookup.err || { cat lookup.err; exit 1; }
  fi
  docker tag outoforder:test "$ref"
  docker push "$ref"
  docker pull --platform linux/amd64 "$ref"
  test "$(docker image inspect -f '{{.Id}}' "$ref")" = "$expected"
done
