#!/usr/bin/env bash

set -euo pipefail

REPOSITORY_ROOT="${1:?repository root is required}"
ARCHITECTURE="$(uname -m)"
HOST_OS="$(uname -s)"
case "$HOST_OS:$ARCHITECTURE" in
    Linux:x86_64|Linux:amd64)
        DEFAULT_TARGET_ROOT="$REPOSITORY_ROOT/app/build/native/linux-x64/static/files/linux/x64"
        CLASH_NAME="clash-linux"
        MIHOMO_NAME="mihomo-linux-amd64"
        ;;
    Linux:aarch64|Linux:arm64)
        DEFAULT_TARGET_ROOT="$REPOSITORY_ROOT/app/build/native/linux-arm64/static/files/linux/arm64"
        CLASH_NAME="clash-linux"
        MIHOMO_NAME="mihomo-linux-arm64"
        ;;
    Darwin:x86_64|Darwin:amd64)
        DEFAULT_TARGET_ROOT="$REPOSITORY_ROOT/app/build/native/darwin-x64/static/files/darwin/x64"
        CLASH_NAME="clash-darwin"
        MIHOMO_NAME="mihomo-darwin-amd64"
        ;;
    Darwin:aarch64|Darwin:arm64)
        DEFAULT_TARGET_ROOT="$REPOSITORY_ROOT/app/build/native/darwin-arm64/static/files/darwin/arm64"
        CLASH_NAME="clash-darwin"
        MIHOMO_NAME="mihomo-darwin-arm64"
        ;;
    *)
        printf 'SKIP: unsupported Service Mode host %s/%s\n' "$HOST_OS" "$ARCHITECTURE"
        exit 0
        ;;
esac
TARGET_ROOT="${2:-$DEFAULT_TARGET_ROOT}"

# macOS mktemp can return a /var alias. The service requires the physical
# directory both in the installation policy and in the core command line.
WORK_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/cfw-service.XXXXXXXX")"
WORK_ROOT="$(cd "$WORK_ROOT" && pwd -P)"
HELPER_PID=""
cleanup() {
    if [[ -n "${SERVICE_BASE_URL:-}" ]]; then
        curl --silent --max-time 1 --request POST --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/stop" >/dev/null 2>&1 || true
    fi
    if [[ -n "$HELPER_PID" ]]; then kill "$HELPER_PID" >/dev/null 2>&1 || true; fi
    rm -rf -- "$WORK_ROOT"
}
report_and_cleanup() {
    local result=$?
    if [[ "$result" != "0" ]]; then
        printf 'Service smoke failed during %s (exit %s)\n' "${STAGE:-setup}" "$result" >&2
    fi
    if [[ "$result" != "0" && "${CFW_TEST_TUN:-0}" == "1" ]]; then
        printf 'Isolated TUN smoke failed during %s\n' "${STAGE:-setup}" >&2
        python3 - "$WORK_ROOT" "${SERVICE_TOKEN:-}" <<'PY'
import glob,sys
for file in glob.glob(sys.argv[1]+"/profile/logs/*.log")+[sys.argv[1]+"/helper.log"]:
    try:
        for line in open(file):
            if "error" in line.lower() or "tun" in line.lower():
                print(line.rstrip().replace(sys.argv[2],"<redacted>").replace("smoke-test","<redacted>"),file=sys.stderr)
    except OSError: pass
PY
    fi
    cleanup
}
trap report_and_cleanup EXIT

mkdir -p "$WORK_ROOT/service" "$WORK_ROOT/service/cores" "$WORK_ROOT/profile/logs"
cp "$TARGET_ROOT/../../default/Country.mmdb" "$WORK_ROOT/profile/"
cp "$TARGET_ROOT/service/clash-core-service" "$WORK_ROOT/service/"
cp "$TARGET_ROOT/service/core-hashes.json" "$WORK_ROOT/service/"
cp "$TARGET_ROOT/$CLASH_NAME" "$WORK_ROOT/service/cores/"
cp "$TARGET_ROOT/$MIHOMO_NAME" "$WORK_ROOT/service/cores/"
chmod 755 "$WORK_ROOT/service/clash-core-service" "$WORK_ROOT/service/cores/$CLASH_NAME" "$WORK_ROOT/service/cores/$MIHOMO_NAME"

if [[ "$HOST_OS" == "Darwin" ]]; then
    mkdir -p "$WORK_ROOT/service/cores"
    printf '%s\n' '#!/usr/bin/env bash' 'printf "%s\\n" "$@"' > "$WORK_ROOT/service/cores/sysproxy"
    chmod 755 "$WORK_ROOT/service/cores/sysproxy"
    python3 -c 'import hashlib,json,sys; manifest_path,helper_path=sys.argv[1:]; data=json.load(open(manifest_path)); data["helpers"]=[{"name":"sysproxy","sha256":hashlib.sha256(open(helper_path,"rb").read()).hexdigest()}]; open(manifest_path,"w").write(json.dumps(data))' \
        "$WORK_ROOT/service/core-hashes.json" "$WORK_ROOT/service/cores/sysproxy"
fi

free_port() {
    python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()'
}
MIXED_PORT="$(free_port)"
CONTROLLER_PORT="$(free_port)"
SERVICE_PORT="$(free_port)"
SERVICE_BASE_URL="http://127.0.0.1:$SERVICE_PORT"
SERVICE_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
python3 -c 'import json,sys; folder,home,token=sys.argv[1:]; open(folder+"/service-config.json","w").write(json.dumps({"dataDirectory":home,"token":token}))' "$WORK_ROOT/service" "$WORK_ROOT/profile" "$SERVICE_TOKEN"
printf '%s\n' \
    "mixed-port: $MIXED_PORT" \
    "external-controller: 127.0.0.1:$CONTROLLER_PORT" \
    'secret: smoke-test' \
    'mode: rule' \
    'log-level: info' \
    'proxies: []' \
    'proxy-groups: []' \
    'rules:' \
    '  - MATCH,DIRECT' > "$WORK_ROOT/profile/config.yaml"

if [[ "${CFW_TEST_TUN:-0}" == "1" ]]; then
    # Native TUN tests must run in a separate network namespace, never the host.
    [[ "$HOST_OS" == "Linux" && "$EUID" == "0" ]]
    [[ "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)" ]]
    printf '%s\n' 'interface-name: lo' 'tun:' '  enable: true' '  stack: gvisor' \
        '  auto-route: false' '  auto-detect-interface: false' >> "$WORK_ROOT/profile/config.yaml"
fi

verify_tun() {
    if [[ "${CFW_TEST_TUN:-0}" != "1" ]]; then return; fi
    for _ in $(seq 1 100); do
        if ip -j -d link show | python3 -c 'import json,sys; assert any(v.get("linkinfo",{}).get("info_kind")=="tun" for v in json.load(sys.stdin))' 2>/dev/null; then
            printf 'Verified native TUN interface for %s in isolated network namespace\n' "$1"
            return
        fi
        sleep 0.1
    done
    printf 'Native TUN interface was not created for %s\n' "$1" >&2
    exit 1
}

STAGE=helper-start
CFW_SERVICE_TEST_MODE=1 CFW_SERVICE_TEST_LISTEN_ADDRESS="127.0.0.1:$SERVICE_PORT" \
    "$WORK_ROOT/service/clash-core-service" >"$WORK_ROOT/helper.log" 2>&1 &
HELPER_PID="$!"
for _ in $(seq 1 50); do
    if ! kill -0 "$HELPER_PID" 2>/dev/null; then
        # Only known policy diagnostics may leave the fixture.
        grep -Eo 'service data directory is redirected|packaged executable hash mismatch|unsupported service installation|service data directory is absent|address already in use' "$WORK_ROOT/helper.log" >&2 || true
        exit 1
    fi
    if curl --silent --fail --max-time 1 --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/ping" >/dev/null; then break; fi
    sleep 0.1
done
curl --silent --fail --max-time 1 --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/ping" >/dev/null

payload() {
    python3 -c 'import json,sys; print(json.dumps({"core":sys.argv[1].rsplit("/",1)[-1],"silent":sys.argv[2]!="1"}))' "$1" "${CFW_TEST_TUN:-0}"
}
STAGE=unknown-core-rejection
UNTRUSTED_STATUS="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 2 \
    --request POST --header 'Content-Type: application/json' --data "$(payload /bin/true)" \
    --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/start")"
[[ "$UNTRUSTED_STATUS" == "403" ]]

if [[ "$HOST_OS" == "Darwin" ]]; then
    STAGE=proxy-argument-check
    proxy_payload() {
        python3 -c 'import json,sys; print(json.dumps({"args":sys.argv[2:]}))' "$@"
    }
    INVALID_PROXY_STATUS="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 2 \
        --request POST --header 'Content-Type: application/json' \
        --data "$(proxy_payload "$WORK_ROOT/service/cores/sysproxy" -http 127.0.0.1:7890)" \
        --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/system-proxy")"
    [[ "$INVALID_PROXY_STATUS" == "400" ]]
    STAGE=proxy-query
    PROXY_OUTPUT="$(curl --silent --fail --max-time 3 --request POST --header 'Content-Type: application/json' \
        --data "$(proxy_payload "$WORK_ROOT/service/cores/sysproxy" -show)" \
        --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/system-proxy")"
    [[ "$PROXY_OUTPUT" == *-show* ]]
    STAGE=legacy-command-rejection
    LEGACY_COMMAND_STATUS="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 2 \
        --request POST --header 'Content-Type: application/json' --data '{}' \
        --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/command")"
    [[ "$LEGACY_COMMAND_STATUS" == "404" ]]
fi

STAGE=clash-start
curl --silent --fail --max-time 3 --request POST --header 'Content-Type: application/json' \
    --data "$(payload "$WORK_ROOT/service/cores/$CLASH_NAME")" --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/start" >/dev/null
STAGE=clash-controller
for _ in $(seq 1 100); do
    if curl --silent --fail --max-time 1 --header 'Authorization: Bearer smoke-test' \
        "http://127.0.0.1:$CONTROLLER_PORT/version" >/dev/null; then break; fi
    sleep 0.1
done
pgrep -f "$WORK_ROOT/service/cores/$CLASH_NAME -d $WORK_ROOT/profile" >/dev/null
verify_tun "$CLASH_NAME"

STAGE=mihomo-start
curl --silent --fail --max-time 3 --request POST --header 'Content-Type: application/json' \
    --data "$(payload "$WORK_ROOT/service/cores/$MIHOMO_NAME")" --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/start" >/dev/null
for _ in $(seq 1 100); do
    if pgrep -f "$WORK_ROOT/service/cores/$MIHOMO_NAME -d $WORK_ROOT/profile" >/dev/null; then break; fi
    sleep 0.1
done
if pgrep -f "$WORK_ROOT/service/cores/$CLASH_NAME -d $WORK_ROOT/profile" >/dev/null; then
    printf 'legacy core remained alive after switching to Mihomo\n' >&2
    exit 1
fi
pgrep -f "$WORK_ROOT/service/cores/$MIHOMO_NAME -d $WORK_ROOT/profile" >/dev/null
verify_tun "$MIHOMO_NAME"
STAGE=mihomo-stop
curl --silent --fail --max-time 2 --request POST --header "Authorization: Bearer $SERVICE_TOKEN" "$SERVICE_BASE_URL/stop" >/dev/null

printf '%s Service Mode switched from Clash to Mihomo through the allow-listed helper\n' "$HOST_OS"
