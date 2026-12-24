# Releases and platform support

GitHub Actions packages **YAG Host** and **YAG Desktop** from the same
reviewed commit.

- **Linux Host:** native `yag-linux-x86_64.tar.gz` for glibc 2.34 or later with
  libcurl 4. It contains the Console, documentation, licenses, a per-user
  installer (`install.sh`) and a systemd user service. The workflow installs,
  updates, starts and removes this archive before publishing it. To build the same
  archive locally, run `scripts/package_host.sh OUTPUT.tar.gz` after building the
  Host and the Console.
- **Windows Desktop:** unsigned NSIS `.exe` installer.
- **Linux Desktop:** unsigned `.deb` installer.
- **macOS Desktop:** unsigned `.dmg` disk image built on `macos-latest`
  (currently an ARM64 runner).

**Automatic weekly downloads:** `Publish weekly YAG prerelease` runs every Monday at **06:17 UTC** (GitHub may delay it) and can also be started manually from `main`. It creates at most one immutable tag per UTC week, such as `v0.1.0-weekly.20261116`, using the Monday date. The action requires passing CI and security checks for the precise `main` commit before creating a tag. The tagged `Package and release YAG` workflow checks that evidence again, builds Host plus all three Desktop formats, verifies SHA-256 checksums, produces Sigstore provenance, and publishes a **public GitHub prerelease**.

The weekly release is intended for **experimental testing only**, not deployment certification. It does not bypass the independent Colibri GPU/model acceptance, key-storage requirements, or stable-release approval. It never automatically creates a stable version and will not overwrite a published weekly tag. If the week's tag already points to another commit, the run fails instead of moving it. Manually rerunning the schedule workflow in the same week does not create another release. Other manual builds can still generate 14-day GitHub Actions artifacts without publishing.

**When GitHub has no free runner:** a macOS job sometimes waits 15 minutes for a
machine and is then cancelled. `retry-lost-runners.yml` reruns such jobs up to five
times, reusing the packages already built. Jobs that ran and failed still block the
release. The retry workflow runs from the default branch, so it takes effect once
merged into `main`.

## Windows NSIS wizard and source hygiene

The Windows `.exe` is an NSIS per-user installer with YAG-branded
welcome/header assets, Italian/English languages and a **YAG** Start
Menu folder. Tauri produces Windows' native installation/uninstall
wizard. The desktop application adds its separate three-step first-run
Host discovery/authentication assistant. Neither component grants
publisher trust or bypasses Windows SmartScreen.

Generated Vite `dist/` output and Playwright logs/screenshots are
reproducible and deliberately absent from Git; CI builds the Pages
artifact anew from versioned source. The repo branch cleanup action
removes only obsolete, unchanged closed-PR heads (plus two explicitly
listed old release-candidate triggers), not unmerged active work.

## Desktop update discovery

YAG Desktop Preferences now includes optional startup checks for weekly,
candidate and stable releases, and an explicit SHA-256-verified installer
download. It does not auto-install unsigned packages or silently update the
running app. It refuses incompatible architectures, duplicate Downloads
filenames and releases missing any expected package or checksum manifest.
Verify `gh attestation verify <downloaded-file> --repo oakvx/yag` before
manual installation. The update setting is opt-in; no YAG Host API keys or
chat content are sent to GitHub.

The update downloader uses a streaming SHA-256 digest and a hidden
temporary file, so installer-sized downloads are **not kept in RAM**.
It checks the exact GitHub asset length, verifies the complete four-package
release checksum manifest, then publishes a new file in Downloads without
overwriting any existing installer. Interrupted or mismatched downloads are
not exposed as installable packages. Installers remain **manual**, unsigned
and subject to the separate Sigstore provenance verification.

A tagged release package embeds its exact `v...` tag identity at Rust build
time. Untagged development artifacts identify as local builds and can
offer a same-version weekly or RC package; an installed tagged stable release
is never downgraded to a same-version prerelease. Weekly tags are checked
against real Gregorian Mondays, not merely an eight-digit string.

## Create a candidate from GitHub Actions

With green CI/security checks on reviewed `main`, open **Actions →
Prepare first YAG release candidate → Run workflow**, select `main` and
enter an unused `vMAJOR.MINOR.PATCH-rc.N` tag. The workflow validates
the precise main commit and latest successful CI/security runs, refuses
unsafe or existing tags, and explicitly triggers the tagged release
packaging workflow. No GitHub prerelease is claimed until all builds,
checksums and signed provenance pass. See
[first release requirements](../operations/first-release.md).

### Start an RC without an Actions dispatch API

An alternative one-shot trigger is to create the exact branch
`release-candidate/v0.1.0-rc.1` **from the latest reviewed main**.
GitHub's `create` event runs the default-branch preparatory workflow.
The workflow checks that the candidate branch still points to current
`main`, verifies the latest exact-commit CI and security results, rejects
existing tags, creates the immutable `v0.1.0-rc.1` tag, then explicitly
dispatches release packaging. Never force-move a release candidate branch
or reuse a tag. This path has the same prerelease checks as the manual
`workflow_dispatch`; it does **not** approve stable publication.

A source-branch creation is only an *attempt*. Check the resulting Actions
logs and GitHub Releases page; a tag or published prerelease must never be
claimed solely because the branch exists.

## Release candidates versus stable publication

For the first public release, use a reviewed prerelease tag such as
`v0.1.0-rc.1`. The GitHub workflow marks it **prerelease** and does not make
it the latest stable version. The Host and the Desktop packages report
the full version, including the prerelease suffix.

A plain stable tag requires explicit repository approval via
`YAG_STABLE_RELEASE_APPROVED=true`, and should be protected by required
reviewers on the `production-release` GitHub Environment. Approval is
the operator's responsibility and must follow real Colibri qualification,
security review and recovery rehearsal; it is **not** automatically proven by
a GitHub-hosted CI run. See
[first-release acceptance](../operations/first-release.md).

## Publish a versioned GitHub Release

Tag a reviewed and tested commit with `vMAJOR.MINOR.PATCH`:

```sh
git checkout main && git pull --ff-only
git tag v0.2.0
git push origin v0.2.0
```

Replace the example tag with the actual version. On a version tag the
workflow compiles and tests the Host and all three Desktop installers. The
release-publishing job executes **only after every build succeeds** and
attaches all packages and a single `SHA256SUMS.txt` file. It verifies every
checksum immediately before publication. Version tags also require a
Sigstore-signed build provenance attestation for each released file,
created with `actions/attest@v4` via GitHub's short-lived OIDC identity.
If attestation fails, publication is blocked. The workflow can safely update
assets on an existing release tag, but cannot publish a tag that does not
exist.

The Host Linux archive is **not** a Windows or macOS native server build.
For a cross-platform central server, use the separate Docker/Compose
deployment described in [Docker deployment](docker.md) and
[LAN hub](lan-hub.md). YAG Desktop itself is an optional native client.

### Verify tagged release provenance

Download `SHA256SUMS.txt` and the requested release package from a
trusted repository release page. Verify both the checksum and the GitHub
build-provenance attestation against this repository:

```sh
sha256sum --check SHA256SUMS.txt
gh attestation verify yag-linux-x86_64.tar.gz --repo oakvx/yag
```

For Desktop packages, replace the second filename with the actual
downloaded .deb, .exe or .dmg. Provenance binds a file digest to the
repository and workflow identity. It does not prove that a binary is free
of bugs, malicious source changes or model incompatibility.

### Verify and stage a versioned Host rollback (offline)

**Before any rollback**, download all four assets and `SHA256SUMS.txt` from the
specific reviewed tag into a single private directory. Fetch the checksums
and Sigstore attestations through a trusted GitHub connection. Never treat an
untrusted checksum file as an authenticity guarantee.

```sh
# Change both paths and the tag to the actual reviewed release.
python3 scripts/release_verify.py --release-dir "$HOME/yag-releases/v0.2.0" --tag v0.2.0
gh attestation verify "$HOME/yag-releases/v0.2.0/yag-linux-x86_64.tar.gz" --repo oakvx/yag

# A NEW, private, operator-owned parent directory is required.
mkdir -m 700 -p "$HOME/yag-rollbacks"
python3 scripts/release_verify.py \
  --release-dir "$HOME/yag-releases/v0.2.0" --tag v0.2.0 \
  --stage-host "$HOME/yag-rollbacks/v0.2.0"
```

The verification tool requires the *complete* four-package manifest,
rejects tampered files and symlinks, and inspects every Host archive member
before staging. Extraction rejects links, devices, traversal, duplicates and
oversized contents. Staged scripts are private; only the `yag` executable
receives execute permission. An existing staging directory is never
overwritten. The tool does **not** connect to a provider, restart a service
or replace live configuration.

For a planned rollback, stop new inference traffic, take and verify a fresh
encrypted configuration backup (see `scripts/lan_recovery.py`), stop the
existing Host, and deploy the staged, reviewed version through your normal
service manager. Restore the matching configuration only when schema and
credential compatibility have been reviewed. Start with a single-PC smoke
test and verify health, client permissions, model discovery, streaming and
GPU telemetry before reopening traffic. Keep the previous installation
intact until a successful rehearsal; do **not** copy staged files directly
over a running binary.

**Not covered:** rollback of containers, database/schema migrations, Ollama
weights, Windows/macOS installers or live Colibri acceptance. Those require
their own deployment-specific backup and recovery rehearsal. A successful
unit test is not proof that a production rollback was performed.

### Security and operational limits

Desktop installers are currently **unsigned at the operating-system
level** (no Authenticode signing or Apple notarization is configured).
GitHub's Sigstore provenance attests the release file digest and workflow;
it is not an Authenticode signature or a notarized macOS application. The
SHA-256 manifest detects accidental or malicious file changes only when
you obtain the expected checksum from a trustworthy source; it does not
establish publisher identity.

GitHub-hosted CI tests the code and uses mocks; it does not verify GPU
performance, driver compatibility or real-model tool use on Colibri.
For an opt-in self-hosted real-model workflow and remaining integration
limits, see [GitHub Actions operations](../operations/github-actions.md).

No production security or performance guarantee is implied by successful
packaging.
