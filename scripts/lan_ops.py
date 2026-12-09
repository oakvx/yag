#!/usr/bin/env python3
"""Private LAN operations: replica pool configuration and encrypted snapshots.

Platform-independent Python standard library. Uses the external age CLI for
backup encryption; never emits an unencrypted backup artifact to the caller.
"""
import datetime
import getpass
import io
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
from urllib.parse import urlsplit

from lan_bootstrap import secure_windows_acl
from provider_vault import configured_aliases


def provider_aliases(env):
    names = {f"YAG_POOL_KEY_{i}" for i in range(1, 9)}
    plaintext = {name for name in names if env.get(name)}
    directory = env.get("YAG_VAULT_DIR")
    if not directory:
        return plaintext
    if plaintext:
        raise ValueError("Remove plaintext pool aliases before enabling the Docker vault")
    path = Path(directory)
    if not path.is_absolute():
        raise ValueError("YAG_VAULT_DIR requires an absolute path")
    try:
        return configured_aliases(path)
    except OSError as exc:
        raise ValueError("Cannot access the configured provider vault or identity") from exc



def validate_backend(url):
    if not url or len(url) > 1024 or any(ord(c) < 33 for c in url):
        raise ValueError("Invalid backend URL")
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or (
        parsed.username or parsed.password or parsed.query or parsed.fragment
        or parsed.path not in ({"/v1", "/api/v1", "/v1beta/openai"}
            if parsed.scheme == "https" else {"/v1"}) or url.endswith("/")):
        raise ValueError("Expected a supported OpenAI-compatible API base path (HTTPS required for cloud)")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError("Invalid upstream port") from exc
    if port is not None and not 1 <= port <= 65535:
        raise ValueError("Invalid port")
    if parsed.scheme == "http":
        hostname = parsed.hostname.lower()
        try:
            address = ipaddress.ip_address(hostname)
            networks = [ipaddress.ip_network(v) for v in
                        ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]
            if not isinstance(address, ipaddress.IPv4Address) or not any(
                    address in block for block in networks):
                raise ValueError("Unencrypted upstream must use an RFC1918 IPv4 address")
        except ValueError as exc:
            if isinstance(exc, ValueError) and str(exc).startswith("Unencrypted"):
                raise
            if hostname != "localhost" and hostname != "host.docker.internal" and (
                    "." in hostname and not hostname.endswith(".local")):
                raise ValueError("HTTP upstream hostname must be local to the LAN") from exc
    return url


def read_entries(path):
    text = path.read_text(encoding="utf-8")
    values = {}
    for line in text.splitlines():
        if line and not line.lstrip().startswith("#") and "=" in line:
            name, value = line.split("=", 1)
            values[name] = value
    return text, values


def secure_replace(path, content):
    if path.is_symlink() or not path.is_file():
        raise ValueError("Cannot update missing or symlinked private LAN configuration")
    source = path.stat()
    if os.name != "nt" and (stat.S_IMODE(source.st_mode) & 0o077):
        raise ValueError("Refusing to update a LAN configuration readable by other users")
    fd, temp = tempfile.mkstemp(prefix=".yag-lan-", dir=str(path.parent))
    replacement = Path(temp)
    try:
        if os.name != "nt":
            os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        if os.name == "nt":
            secure_windows_acl(replacement)
        os.replace(replacement, path)
    finally:
        replacement.unlink(missing_ok=True)


def save_environment(path, name, value):
    text, _ = read_entries(path)
    lines = text.splitlines()
    found = 0
    for index, line in enumerate(lines):
        if line.startswith(name + "="):
            lines[index] = name + "=" + value
            found += 1
    if found > 1:
        raise ValueError("Duplicate environment variable")
    if not found:
        lines.append(name + "=" + value)
    secure_replace(path, "\n".join(lines) + "\n")


def validate_models(models):
    if models is None:
        return None
    if not isinstance(models, list) or not 1 <= len(models) <= 32:
        raise ValueError("Replica models must contain 1..32 model identifiers")
    if any(not isinstance(model, str) or not model or len(model.encode("utf-8")) > 255
           or any(ord(char) < 32 or ord(char) == 127 for char in model)
           for model in models):
        raise ValueError("Invalid replica model identifier")
    if len(set(models)) != len(models):
        raise ValueError("Duplicate replica model identifier")
    return models


def validate_resource_policy(max_inflight, vram_budget_mb, vram_reservation_mb,
                             max_requests_per_run=0):
    for label, value, limit in (
        ("max_inflight", max_inflight, 32),
        ("max_requests_per_run", max_requests_per_run, 1000000),
        ("vram_budget_mb", vram_budget_mb, 262144),
        ("vram_reservation_mb", vram_reservation_mb, 262144),
    ):
        if type(value) is not int or not 0 <= value <= limit:
            raise ValueError(label + " must be an integer between 0 and " + str(limit))
    if bool(vram_budget_mb) != bool(vram_reservation_mb):
        raise ValueError("VRAM budget and per-request reservation must both be set or both be zero")
    if vram_reservation_mb > vram_budget_mb:
        raise ValueError("Per-request VRAM reservation exceeds the backend VRAM budget")


def read_pool(path):
    _, env = read_entries(path)
    raw = env.get("YAG_UPSTREAM_POOL", "[]")
    try:
        pool = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("YAG_UPSTREAM_POOL must be valid JSON") from exc
    if not isinstance(pool, list) or len(pool) > 8:
        raise ValueError("YAG_UPSTREAM_POOL must be a list of at most eight backends")
    for entry in pool:
        if not isinstance(entry, dict) or not isinstance(entry.get("url"), str):
            raise ValueError("Invalid pool entry")
        validate_backend(entry["url"])
        if set(entry) - {"url", "key_env", "models", "exclusive_models", "max_inflight",
                         "max_requests_per_run",
                         "vram_budget_mb", "vram_reservation_mb"}:
            raise ValueError("Unknown replica configuration field")
        validate_models(entry.get("models"))
        if type(entry.get("exclusive_models", False)) is not bool:
            raise ValueError("exclusive_models must be a boolean")
        if entry.get("exclusive_models") and not entry.get("models"):
            raise ValueError("Dedicated providers require model IDs")
        validate_resource_policy(entry.get("max_inflight", 0),
                                 entry.get("vram_budget_mb", 0),
                                 entry.get("vram_reservation_mb", 0),
                                 entry.get("max_requests_per_run", 0))
    return pool


def configure_provider(path, action, url=None, key_env=None, models=None,
                       max_inflight=0, vram_budget_mb=0, vram_reservation_mb=0,
                       exclusive_models=False, max_requests_per_run=0):
    pool = read_pool(path)
    if action == "list":
        for index, entry in enumerate(pool, 1):
            print(f"replica-{index}: {entry['url']}" +
                  (" (external key)" if entry.get("key_env") else "") +
                  (" (dedicated model routing)" if entry.get("exclusive_models") else "") +
                  (" (models: " + ", ".join(entry["models"]) + ")"
                   if entry.get("models") else " (unrestricted models)") +
                  " (max-inflight: " + str(entry.get("max_inflight", 0)) +
                  ", request ceiling/run: " + str(entry.get("max_requests_per_run", 0)) +
                  ", VRAM: " + str(entry.get("vram_reservation_mb", 0)) +
                  "/" + str(entry.get("vram_budget_mb", 0)) + " MiB)")
        if not pool:
            print("No replicas configured. Default upstream remains active.")
        return
    validate_backend(url)
    if action != "add" and models is not None:
        raise ValueError("Model allowlist is supported only when adding a replica")
    models = validate_models(models)
    validate_resource_policy(max_inflight, vram_budget_mb, vram_reservation_mb,
                             max_requests_per_run)
    if exclusive_models and (action != "add" or not models):
        raise ValueError("Dedicated routing requires adding explicit model IDs")
    if action != "add" and (max_inflight or vram_budget_mb or vram_reservation_mb
                                or max_requests_per_run):
        raise ValueError("Resource policy changes require adding a replica")
    _, env = read_entries(path)
    if action == "add":
        if len(pool) >= 8 or any(item["url"] == url for item in pool):
            raise ValueError("Replica pool full or backend already configured")
        entry = {"url": url}
        if max_inflight:
            entry["max_inflight"] = max_inflight
        if max_requests_per_run:
            entry["max_requests_per_run"] = max_requests_per_run
        if vram_budget_mb:
            entry["vram_budget_mb"] = vram_budget_mb
            entry["vram_reservation_mb"] = vram_reservation_mb
        if models is not None:
            entry["models"] = models
        if exclusive_models:
            entry["exclusive_models"] = True
        if key_env:
            if not re.fullmatch(r"YAG_POOL_KEY_[1-8]", key_env):
                raise ValueError("Use one of YAG_POOL_KEY_1..8 for private replica credentials")
            if key_env not in provider_aliases(env):
                raise ValueError("Configured key_env must exist in the private credential store")
            entry["key_env"] = key_env
        pool.append(entry)
    elif action == "remove":
        reduced = [item for item in pool if item["url"] != url]
        if len(reduced) == len(pool):
            raise ValueError("Backend is not in the configured pool")
        pool = reduced
    else:
        raise ValueError("Unsupported provider action")
    save_environment(path, "YAG_UPSTREAM_POOL",
                     json.dumps(pool, separators=(",", ":"), ensure_ascii=True))
    print("Replica configuration updated. Run 'python scripts/lan.py up' to apply.")


def provider_key(path, operation, alias=None):
    """Configure a private BYOK secret without exposing it in argv or stdout.

    Secrets remain in the restricted .env.lan and are loaded at gateway start;
    this is intentionally not an encrypted credential vault.
    """
    if operation == "list":
        _, entries = read_entries(path)
        for index in range(1, 9):
            name = f"YAG_POOL_KEY_{index}"
            print(f"{name}: {'configured' if entries.get(name) else 'empty'}")
        return
    if not isinstance(alias, str) or not re.fullmatch(r"YAG_POOL_KEY_[1-8]", alias):
        raise ValueError("Choose an alias YAG_POOL_KEY_1..8")
    if operation == "set":
        value = getpass.getpass(f"Provider key for {alias} (input hidden): ")
        # Unquoted Compose .env keys: reject interpolation and comment metacharacters.
        if not re.fullmatch(r"[A-Za-z0-9_.:+/=-]{8,4096}", value):
            raise ValueError("Key requires 8..4096 safe non-whitespace characters; use an external secret manager for other formats")
        save_environment(path, alias, value)
        print(f"{alias} configured in private .env.lan. Restart the gateway to apply.")
        return
    if operation == "clear":
        if any(entry.get("key_env") == alias for entry in read_pool(path)):
            raise ValueError("Remove providers using this alias before clearing the credential")
        save_environment(path, alias, "")
        print(f"{alias} cleared in private .env.lan. Restart the gateway to apply.")
        return
    raise ValueError("Unsupported provider-key operation")


def private_archive(entries, target):
    with tarfile.open(target, "w:gz") as tar:
        for name, source in entries:
            if not source.is_file() or source.is_symlink():
                raise ValueError("Backup source must be a regular file: " + name)
            data = source.read_bytes()
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o600
            info.mtime = 0
            tar.addfile(info, io.BytesIO(data))


def encrypted_backup(root, config, compose_command, invoke, recipient, output_dir):
    if not re.fullmatch(r"age1[0-9a-z]{20,100}", recipient):
        raise ValueError("An age recipient public key is required for encrypted backups")
    if not shutil.which("age"):
        raise ValueError("Install the age CLI to enable encrypted backups")
    output_dir = Path(output_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    when = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d-%H%M%S")
    target = output_dir / f"yag-lan-config-{when}.tar.gz.age"
    if target.exists():
        raise ValueError("Backup already exists")
    with tempfile.TemporaryDirectory(prefix="yag-backup-") as temp:
        folder = Path(temp)
        archive = folder / "snapshot.tar.gz"
        sources = []
        for filename in (".env.lan", "lan-clients.txt", "lan-root-ca.crt"):
            source = root / filename
            if source.exists():
                sources.append((filename, source))
        if not any(name == ".env.lan" for name, _ in sources):
            raise ValueError("No private LAN configuration to back up")
        remote = (
            ("runtime/clients.json",
             "yag:/opt/yag/state/clients.json"),
            ("caddy/root.crt",
             "caddy:/data/caddy/pki/authorities/local/root.crt"),
            ("caddy/root.key",
             "caddy:/data/caddy/pki/authorities/local/root.key"),
            ("caddy/intermediate.crt",
             "caddy:/data/caddy/pki/authorities/local/intermediate.crt"),
            ("caddy/intermediate.key",
             "caddy:/data/caddy/pki/authorities/local/intermediate.key"),
        )
        # Optional sources: a fresh server might have no registry or CA yet.
        for member, location in remote:
            local = folder / member.replace("/", "_")
            cmd = compose_command(config, "cp", location, str(local))
            response = invoke(cmd, capture=True)
            if response.returncode == 0 and local.is_file():
                sources.append((member, local))
        if not any(name.startswith("caddy/") for name, _ in sources):
            print("Warning: Caddy CA private key not included (service not initialized).")
        private_archive(sources, archive)
        # age encrypts to a new file; retain only the encrypted output.
        # Source archive exists only in a private temporary directory.
        result = subprocess.run(["age", "-r", recipient, "-o", str(target),
                                 str(archive)], capture_output=True,
                                text=True, check=False)
        if result.returncode:
            target.unlink(missing_ok=True)
            raise ValueError("age encryption failed: " + result.stderr.strip()[:200])
        if os.name != "nt":
            target.chmod(0o600)
        elif target.exists():
            secure_windows_acl(target)
    print("Encrypted configuration and CA backup created:", str(target))
    print("Model weights are NOT included; export Ollama's model volume separately.")
    print("Retain the age identity/private key outside the server for restoration.")
    return target
