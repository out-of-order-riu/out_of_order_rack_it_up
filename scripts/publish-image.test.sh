#!/usr/bin/env bash
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/publish-image.sh"
work=$(mktemp -d)
cd "$work"
trap 'rm -f pushes lookup.err; cd /; rmdir "$work"' EXIT
export GH_TOKEN=fixture GITHUB_ACTOR=fixture IMAGE=example.invalid/demo
export GITHUB_SHA=abc VERSION=1.0.1 CHANNEL=latest

# Run in a child shell so errexit remains effective even for negative tests.
docker() {
  case "$1" in
    login) cat >/dev/null ;;
    image)
      if [[ "$SCENARIO" == conflict && "$5" == "$IMAGE:$VERSION" ]]; then
        echo different
      else
        echo tested
      fi ;;
    buildx)
      case "$SCENARIO" in
        denied) echo 'ERROR: access denied' >&2; return 1 ;;
        retry|conflict) return 0 ;;
        partial) if [[ "$4" == "$IMAGE:$VERSION" ]]; then return 0; fi ;;
      esac
      echo "ERROR: $4: not found" >&2
      return 1 ;;
    push) echo "$2" >> pushes ;;
    pull|tag) return 0 ;;
    *) return 2 ;;
  esac
}
export -f docker
for scenario in fresh partial retry conflict denied; do
  : > pushes
  result=0
  SCENARIO=$scenario bash "$script" || result=$?
  case "$scenario" in
    fresh) expected=$'example.invalid/demo:1.0.1\nexample.invalid/demo:sha-abc\nexample.invalid/demo:latest' ;;
    partial) expected=$'example.invalid/demo:sha-abc\nexample.invalid/demo:latest' ;;
    retry) expected=example.invalid/demo:latest ;;
    conflict|denied) test "$result" != 0; test ! -s pushes; continue ;;
  esac
  test "$result" = 0
  test "$(cat pushes)" = "$expected"
done
echo 'Image publication simulations passed'
