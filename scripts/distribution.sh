#!/usr/bin/env bash
set -euo pipefail
version=$(node -p 'require("./package.json").version')
npm pack --ignore-scripts --json > "$RUNNER_TEMP/pack.json"
mv "outoforder-$version.tgz" release.tgz
tar tzf release.tgz
if tar tzf release.tgz | grep -E '(^|/)(node_modules|runs|\.env[^/]*|\.outoforder|traces|sessions)(/|$)'; then exit 1; fi
work=$(mktemp -d "$RUNNER_TEMP/installed app.XXXXXX")
cp release.tgz scripts/smoke.mjs "$work/"
(
  cd "$work"
  npm install --no-audit --no-fund ./release.tgz
  bin=node_modules/.bin/outoforder
  "$bin" --help
  test "$("$bin" --version)" = "$version"
  "$bin" setup
  node smoke.mjs
)
docker build --platform linux/amd64 --build-arg VERSION="$version" --build-arg REVISION="$GITHUB_SHA" -t outoforder:test .
docker image inspect outoforder:test --format '{{.Size}}'
volume=$(docker volume create)
trap 'docker logs smoke || true; docker rm -f smoke || true; docker volume rm "$volume"' EXIT
docker run --init -d --name smoke -p 127.0.0.1:5174:5174 -v "$volume:/data" outoforder:test
for i in {1..40}; do
  if [ "$(docker inspect -f '{{.State.Health.Status}}' smoke)" = healthy ]; then break; fi
  sleep 1
done
test "$(docker inspect -f '{{.State.Health.Status}}' smoke)" = healthy
node scripts/smoke.mjs --container
docker stop smoke
test "$(docker inspect -f '{{.State.ExitCode}}' smoke)" = 0
docker run --rm --entrypoint sh -v "$volume:/data" outoforder:test -c 'test "$(id -u)" != 0 && test -f /data/runs/guided-*/detection-report.json'
if [[ "$GITHUB_REF" == refs/tags/v* ]]; then
  docker save outoforder:test | gzip -1 > image.tar.gz
  sha256sum image.tar.gz release.tgz > SHA256SUMS
fi
