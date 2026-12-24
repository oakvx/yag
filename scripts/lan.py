#!/usr/bin/env python3
"""Manage a YAG LAN AI hub on Windows, Linux or macOS (Python 3.9+).

Requires Docker Compose v2 for runtime commands. Never prints API keys or
Docker Compose's resolved environment; never changes host firewall settings.
"""
import argparse
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import shutil
import ssl
import subprocess
import sys

from lan_bootstrap import main as bootstrap_main, private_lan_ipv4
from lan_ops import configure_provider, encrypted_backup, provider_key
from lan_recovery import inspect_backup
from production_preflight import evaluate as security_preflight, require_live_tls
from provider_budget import estimate as estimate_provider_budget

ROOT = Path(__file__).resolve().parents[1]
ENV_PATH = ROOT / ".env.lan"
CA_PATH = ROOT / "lan-root-ca.crt"
MODEL_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$")
MANAGED_UPSTREAM = "http://ollama:11434/v1"


class SetupError(Exception):
    """An actionable deployment configuration or verification failure."""


def read_config():
    if not ENV_PATH.is_file():
        raise SetupError("Missing .env.lan: run 'python scripts/lan.py init --lan-ip PRIVATE_IP' first")
    settings = {}
    for line in ENV_PATH.read_text(encoding="utf-8").splitlines():
        if line and not line.lstrip().startswith("#") and "=" in line:
            name, value = line.split("=", 1)
            settings[name.strip()] = value.strip()
    for key in ("YAG_LAN_IP", "YAG_API_KEY", "YAG_EXTRA_API_KEYS",
                "YAG_EXTRA_KEY_SCOPES", "YAG_UPSTREAM_URL"):
        if not settings.get(key):
            raise SetupError("Invalid .env.lan: missing " + key)
    try:
        private_lan_ipv4(settings["YAG_LAN_IP"])
    except argparse.ArgumentTypeError as exc:
        raise SetupError("Invalid YAG_LAN_IP: " + str(exc)) from exc
    if len(settings["YAG_EXTRA_API_KEYS"].split(",")) != len(
            settings["YAG_EXTRA_KEY_SCOPES"].split(",")):
        raise SetupError("Mismatched client keys and scopes in .env.lan")
    return settings


def managed(config):
    return config["YAG_UPSTREAM_URL"] == MANAGED_UPSTREAM


def docker_environment():
    # An exported host variable overrides Compose --env-file. Ensure that the
    # generated credentials and LAN address cannot be shadowed by the shell.
    environment = os.environ.copy()
    for name in list(environment):
        if name.startswith("YAG_") or name in (
                "COMPOSE_FILE", "COMPOSE_ENV_FILES", "COMPOSE_PROFILES"):
            del environment[name]
    return environment


def compose_command(config, *arguments):
    command = ["docker", "compose", "--env-file", str(ENV_PATH),
               "-f", str(ROOT / "compose.yaml"),
               "-f", str(ROOT / "compose.lan.yaml")]
    if managed(config):
        command.extend(["-f", str(ROOT / "compose.lan.ollama.yaml")])
    if config.get("YAG_VAULT_DIR"):
        if not Path(config["YAG_VAULT_DIR"]).is_absolute():
            raise SetupError("YAG_VAULT_DIR requires an absolute private directory")
        if any(config.get(f"YAG_POOL_KEY_{i}") for i in range(1, 9)):
            raise SetupError("Remove plaintext pool aliases before enabling the Docker vault")
        command.extend(["-f", str(ROOT / "compose.lan.vault.yaml")])
    return command + list(arguments)


def invoke(command, *, capture=False):
    try:
        return subprocess.run(command, cwd=ROOT, env=docker_environment(),
                              capture_output=capture, text=True, check=False)
    except OSError as exc:
        raise SetupError("Unable to execute Docker: " + str(exc)) from exc


def require_docker(config):
    if not shutil.which("docker"):
        raise SetupError("Docker CLI not found. Install Docker Desktop or Docker Engine + Compose v2")
    for command, description in (
        (["docker", "compose", "version", "--short"], "Docker Compose v2"),
        (["docker", "info", "--format", "{{.ServerVersion}}"], "Docker daemon"),
        (compose_command(config, "config", "--quiet"), "LAN Compose configuration"),
    ):
        result = invoke(command, capture=True)
        if result.returncode:
            raise SetupError(description + " unavailable or invalid. Check Docker Desktop/Engine and Compose v2. "
                             + result.stderr.strip()[:350])
    return True


def doctor(config):
    print("Host:", platform.system(), platform.machine())
    print("LAN HTTPS address: https://" + config["YAG_LAN_IP"] + "/v1")
    print("Ollama:", "private Compose service" if managed(config) else
          "external/host backend (verify its reachability separately)")
    require_docker(config)
    print("Docker daemon, Compose v2 and LAN configuration: OK")
    print("Confirm this IP belongs to the host, TCP 443 is available and the")
    print("host firewall restricts access to trusted LAN clients; no WAN forwarding.")
    if platform.system() == "Darwin" and managed(config):
        print("macOS: Dockerized Ollama normally uses CPU; native Ollama can use Apple Metal.")
    if platform.system() == "Windows":
        print("Windows: use Docker Desktop Linux containers; verify Windows Firewall and NTFS ACLs.")


def https_status(config, path, key=None):
    ip = config["YAG_LAN_IP"]
    port_string = config.get("YAG_LAN_HTTPS_PORT", "443")
    try:
        port = int(port_string)
    except ValueError as exc:
        raise SetupError("Invalid YAG_LAN_HTTPS_PORT") from exc
    if not 1 <= port <= 65535:
        raise SetupError("Invalid YAG_LAN_HTTPS_PORT")
    if not CA_PATH.is_file():
        raise SetupError("Missing lan-root-ca.crt: run 'python scripts/lan.py ca' after 'up'")
    context = ssl.create_default_context(cafile=str(CA_PATH))
    connection = http.client.HTTPSConnection(ip, port, timeout=8, context=context)
    headers = {"Authorization": "Bearer " + key} if key else {}
    try:
        connection.request("GET", path, headers=headers)
        response = connection.getresponse()
        response.read(4096)
        return response.status
    finally:
        connection.close()


def verify(config):
    keys = config["YAG_EXTRA_API_KEYS"].split(",")
    checks = [
        ("/health", None, 200, "public health"),
        ("/v1/models", None, 401, "unauthenticated model discovery"),
        ("/api/clients", keys[0], 403, "client cannot monitor others"),
        ("/api/clients", config["YAG_API_KEY"], 200, "admin monitoring"),
    ]
    for path, key, expected, label in checks:
        try:
            status = https_status(config, path, key)
        except (OSError, ssl.SSLError) as exc:
            raise SetupError("HTTPS verification failed (" + label + "): " + str(exc)) from exc
        if status != expected:
            raise SetupError("Unexpected HTTP " + str(status) + " for " + label +
                             "; expected " + str(expected))
        print(label + ": HTTP " + str(status) + " OK")
    print("LAN HTTPS certificate and API key isolation: verified")


def export_ca(config):
    if CA_PATH.exists() or CA_PATH.is_symlink():
        raise SetupError("lan-root-ca.crt already exists; refusing to overwrite it")
    result = invoke(compose_command(config, "cp",
                                    "caddy:/data/caddy/pki/authorities/local/root.crt",
                                    "./lan-root-ca.crt"), capture=True)
    if result.returncode:
        raise SetupError("Cannot export Caddy root CA. Start the stack first. " +
                         result.stderr.strip()[:350])
    try:
        pem = CA_PATH.read_text(encoding="ascii")
        if "-----BEGIN CERTIFICATE-----" not in pem:
            raise ValueError("Not a PEM certificate")
        der = ssl.PEM_cert_to_DER_cert(pem)
    except (OSError, ValueError) as exc:
        CA_PATH.unlink(missing_ok=True)
        raise SetupError("Exported CA is invalid: " + str(exc)) from exc
    print("CA public certificate exported to", CA_PATH.name)
    print("SHA-256 fingerprint:", hashlib.sha256(der).hexdigest().upper())
    print("Verify this fingerprint out of band before trusting the CA on clients.")
    print("Never export or distribute Caddy's CA private key.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    initialize = actions.add_parser("init", help="Generate credentials (one time only)")
    initialize.add_argument("--lan-ip", required=True, help="Server's static RFC1918 IPv4")
    initialize.add_argument("--clients", type=int, default=3, help="1..16 client keys")
    initialize.add_argument("--managed-ollama", action="store_true",
                            help="Private Ollama container (recommended for new hosts)")
    for name, help_text in (
        ("doctor", "Check Docker daemon, Compose and LAN config"),
        ("up", "Start gateway and optional managed Ollama"),
        ("down", "Stop services without deleting models or CA"),
        ("status", "Show running containers"),
        ("ca", "Export Caddy's public CA certificate"),
        ("check", "Verify HTTPS and client authorization"),
    ):
        actions.add_parser(name, help=help_text)
    preflight = actions.add_parser("preflight",
        help="Validate private LAN credentials, provider egress and TLS isolation")
    preflight.add_argument("--offline", action="store_true",
                           help="Inspect config only; explicitly skip live TLS checks")
    preflight.add_argument("--json", action="store_true",
                           help="Emit secret-free structured check results")
    models = actions.add_parser("model", help="Pull a model into managed Ollama")
    models.add_argument("model_id", help="e.g. llama3.2")
    remove_model = actions.add_parser("model-remove",
        help="Remove a model installed in the managed Ollama container")
    remove_model.add_argument("model_id", help="Exact installed Ollama model ID")
    actions.add_parser("models", help="List Ollama models from the managed container")
    providers = actions.add_parser("providers", help="Manage OpenAI-compatible LAN replicas")
    providers.add_argument("operation", choices=("list", "add", "remove"))
    providers.add_argument("--url", help="OpenAI-compatible endpoint ending in /v1")
    providers.add_argument("--key-env", help="Name of a configured private upstream key")
    providers.add_argument("--model", action="append", dest="replica_models",
                           help="Model ID supported by this replica (repeatable, add only)")
    providers.add_argument("--exclusive-models", action="store_true",
                           help="Reserve declared IDs for this backend; never fall back to Ollama")
    providers.add_argument("--max-requests-per-run", type=int, default=0,
                           help="Maximum admitted requests for this backend per gateway run (0=off)")
    providers.add_argument("--pricing-policy", help="Fresh operator-reviewed USD price assumptions for one dedicated HTTPS model")
    providers.add_argument("--max-inflight", type=int, default=0,
                           help="Replica concurrent inference limit (0=unlimited, max 32)")
    providers.add_argument("--vram-budget-mb", type=int, default=0,
                           help="Operator-estimated VRAM budget in MiB (0=disabled)")
    providers.add_argument("--vram-reservation-mb", type=int, default=0,
                           help="Operator-estimated VRAM per inference in MiB (0=disabled)")
    budgeting = actions.add_parser("provider-budget", help="Preview conservative per-run request count (NOT spend enforcement)")
    budgeting.add_argument("--policy", required=True, help="Operator-reviewed JSON model pricing assumptions")
    provider_keys = actions.add_parser("provider-key", help="Manage private BYOK aliases without typing keys in shell commands")
    provider_keys.add_argument("operation", choices=("list", "set", "clear"))
    provider_keys.add_argument("--alias", help="YAG_POOL_KEY_1 through YAG_POOL_KEY_8")
    backup = actions.add_parser("backup", help="Create an encrypted LAN configuration snapshot")
    backup.add_argument("--recipient", required=True, help="Public age recipient (age1...)")
    backup.add_argument("--output-dir", default="backups", help="Private backup directory")
    backup_check = actions.add_parser("backup-check",
        help="Decrypt and validate an age snapshot without restoring it")
    backup_check.add_argument("--archive", required=True, help="Encrypted .tar.gz.age file")
    backup_check.add_argument("--identity", required=True, help="Offline age identity file")
    backup_stage = actions.add_parser("backup-stage",
        help="Verify and extract into a NEW private directory, never overwrite live files")
    backup_stage.add_argument("--archive", required=True, help="Encrypted .tar.gz.age file")
    backup_stage.add_argument("--identity", required=True, help="Offline age identity file")
    backup_stage.add_argument("--output-dir", required=True,
                              help="New private staging directory (must not exist)")
    actions.add_parser("update", help="Pull updated container images and rebuild YAG")
    args = parser.parse_args(argv)
    try:
        if args.action == "init":
            options = ["--lan-ip", args.lan_ip, "--clients", str(args.clients),
                       "--output-dir", str(ROOT)]
            if args.managed_ollama:
                options.append("--managed-ollama")
            return bootstrap_main(options)
        if args.action == "provider-budget":
            print(json.dumps(estimate_provider_budget(args.policy), sort_keys=True))
            return 0
        # Recovery must work on a new machine before .env.lan exists.
        if args.action in ("backup-check", "backup-stage"):
            inspect_backup(args.archive, args.identity,
                           args.output_dir if args.action == "backup-stage" else None)
            return 0
        config = read_config()
        if args.action == "preflight":
            report = security_preflight(ENV_PATH, CA_PATH)
            if args.json:
                print(json.dumps(report, sort_keys=True))
            else:
                for finding in report["checks"]:
                    print(finding["status"].upper() + ": " + finding["message"])
            if report["blocked"]:
                raise SetupError("Release preflight blocked by unsafe configuration")
            if not args.offline:
                verify(config)
                require_live_tls(config, https_status)
                print("LIVE HTTPS, Caddy admin isolation and credential checks passed")
            else:
                print("OFFLINE ONLY: real HTTPS and network isolation are NOT verified")
            return 0
        if args.action == "doctor":
            doctor(config)
            return 0
        if args.action == "check":
            verify(config)
            return 0
        if args.action == "ca":
            export_ca(config)
            return 0
        if args.action == "provider-key":
            if config.get("YAG_VAULT_DIR"):
                raise SetupError("Manage encrypted provider aliases with scripts/provider_vault.py")
            provider_key(ENV_PATH, args.operation, args.alias)
            return 0
        if args.action == "providers":
            ceiling = args.max_requests_per_run
            if args.pricing_policy:
                if (args.operation != "add" or not args.url or not args.url.startswith("https://")
                        or not args.exclusive_models or not args.replica_models
                        or len(args.replica_models) != 1 or not args.key_env):
                    raise SetupError("Pricing policy applies only to one dedicated HTTPS model with a key alias")
                allowance = estimate_provider_budget(args.pricing_policy)
                if allowance["model_id"] != args.replica_models[0]:
                    raise SetupError("Price policy model ID must match the exact dedicated route")
                recommended = allowance["suggested_max_requests_per_run"]
                ceiling = min(ceiling,recommended) if ceiling else recommended
                print("Applying conservative per-process request ceiling:", ceiling)
                print("WARNING: This is not a financial spending limit; validate provider bills and per-request token use.")
            configure_provider(ENV_PATH, args.operation, args.url, args.key_env,
                               args.replica_models, args.max_inflight,
                               args.vram_budget_mb, args.vram_reservation_mb,
                               args.exclusive_models, ceiling)
            return 0
        if args.action == "backup":
            require_docker(config)
            encrypted_backup(ROOT, config, compose_command, invoke,
                             args.recipient, args.output_dir)
            return 0
        if args.action == "up":
            doctor(config)
            command = compose_command(config, "up", "--build", "-d")
        elif args.action == "update":
            doctor(config)
            updates = compose_command(config, "pull", "caddy")
            if managed(config):
                updates.append("ollama")
            result = invoke(updates)
            if result.returncode:
                raise SetupError("Could not pull updated service images; deployment unchanged")
            command = compose_command(config, "up", "--build", "-d")
        elif args.action == "down":
            command = compose_command(config, "down")
        elif args.action == "status":
            command = compose_command(config, "ps")
        elif args.action in ("model", "model-remove", "models"):
            if not managed(config):
                raise SetupError("Model CLI is only available with --managed-ollama")
            if args.action == "models":
                command = compose_command(config, "exec", "-T", "ollama", "ollama",
                                          "list")
            else:
                if not MODEL_PATTERN.fullmatch(args.model_id):
                    raise SetupError("Invalid Ollama model ID")
                command = compose_command(config, "exec", "-T", "ollama", "ollama",
                    "pull" if args.action == "model" else "rm", args.model_id)
        else:
            raise SetupError("Unsupported action")
        return invoke(command).returncode
    except (SetupError, ValueError) as exc:
        print("LAN setup error:", exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
