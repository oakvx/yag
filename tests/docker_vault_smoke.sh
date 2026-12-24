#!/usr/bin/env bash
# Synthetic credential only. Exercise the same entrypoint as the LAN vault overlay.
set -euo pipefail
docker build --target vault -t yag:vault-ci .
vault="$(mktemp -d)"
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null || true; fi
  sudo rm -f -- "$vault/identity.txt" "$vault/providers.age"
  sudo rmdir -- "$vault"
}
trap cleanup EXIT
sudo chown 10001:10001 "$vault"
docker run --rm -v "$vault:/private" --entrypoint sh yag:vault-ci -ec '
  umask 077
  age-keygen -o /private/identity.txt 2>/dev/null
  recipient=$(age-keygen -y /private/identity.txt)
  printf "%s" "$1" | age -r "$recipient" -o /private/providers.age
' sh '{"schema_version":1,"keys":{"YAG_POOL_KEY_1":"fixture-only-alias"}}'
args=(--read-only --cap-drop ALL --security-opt no-new-privileges
      -v "$vault:/run/yag-vault:ro" -e YAG_API_KEY=fixture-gateway-key)
pool='[{"url":"http://127.0.0.1:19000/v1","key_env":"YAG_POOL_KEY_1"}]'
container=$(docker run -d "${args[@]}" -e YAG_UPSTREAM_POOL="$pool" yag:vault-ci)
for ((i=0; i<30; i++)); do
  if docker exec "$container" curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" curl -fsS http://127.0.0.1:8080/health >/dev/null
if docker inspect --format '{{json .Config.Env}}' "$container" | grep -q 'fixture-only-alias'; then
  echo 'Fixture provider credential present in Docker configuration' >&2
  exit 1
fi
# A referenced alias absent from the decrypted vault must prevent startup.
if timeout 10 docker run --rm "${args[@]}" -e YAG_UPSTREAM_POOL="${pool/KEY_1/KEY_2}" yag:vault-ci; then
  echo 'Missing alias unexpectedly accepted' >&2
  exit 1
else
  status=$?
  test "$status" -ne 124
  test "$status" -lt 125
fi
