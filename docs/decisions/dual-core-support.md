# Dual-core support

The application ships Mihomo and legacy Clash. Mihomo is the default for new
settings; legacy Clash remains available for configurations and workflows that
depend on its behavior.

## Rationale

Legacy Clash provides continuity for existing users but does not support newer
protocols such as AnyTLS. Replacing it entirely would remove that compatibility,
while using it as the only core would exclude modern configurations. Shipping
both cores allows users to choose the implementation their configuration needs.

The common controller API makes shared pages and network operations practical,
but it does not make the two cores interchangeable in every detail. Routing
capabilities, configuration fields, version responses and logs still have
core-specific handling.

## Core selection

An explicit saved `settings.proxyCore` choice takes precedence over the default,
including an existing choice of legacy Clash. Changing the selection restarts
the active core. `app/main/src/shared/core/clash-core/core-selection.js` owns the default policy and
the executable filename for each supported platform and architecture.

Capability checks determine which operations are available. For example, legacy
Clash supports Script routing mode while the packaged Mihomo does not. Pages,
shortcuts and tray actions use the same capability policy.

Before switching cores, Settings reviews the saved startup profile with the
destination TUN policy and YAML Mixin. The user can cancel before the mode or
core choice changes. This preview skips JavaScript Mixins to avoid running
user code twice. Activation checks the actual result after composition.

## Configuration compatibility

The graphical editors use the selected core's outbound types, rule types,
reserved names and group capabilities from `core-capabilities.js`. Rule targets
include the implicit `GLOBAL`. Only an explicitly declared group can supply
`GLOBAL` as a member of another group. Mihomo accepts a custom `GLOBAL` group.
Legacy Clash builds its own membership. A name such as `PASS-RULE` can denote
a built-in on Mihomo or a user-defined node on Clash.

The application checks the effective profile after General TUN and Mixin
composition. On Mihomo, a stale Script mode with usable routing rules and no
script logic becomes Rule in the submitted payload. Active Script rules,
Script mode requiring a script and relay groups need an explicit migration
or the legacy core. CFW subscription scripts and JavaScript Mixins are separate
features. On Clash, the application reports known incompatible protocols, rule
types, dynamic groups, providers and unresolved Mihomo built-ins before applying
the profile. The core still validates the complete configuration.

Clash can use the explicit members of a group that also requests dynamic
expansion. The application warns that Clash ignores the extra sources and
stops when the group depends on expansion alone. Unused named rule branches
also produce a warning. An active `SUB-RULE` needs Mihomo.

Legacy Clash accepts the `src` parameter without switching to source matching.
The submission converts source IPv4 and IPv6 CIDRs to `SRC-IP-CIDR`. Source
`GEOIP` and `RULE-SET` require Mihomo. Known ignored listener, sniffer and
network options appear in the compatibility warnings. When General TUN or a
Mixin replaces DNS or TUN fields, diagnostics list only known field names.

Compatibility adjustments apply to the submitted payload. Mihomo needs
`alterId` and `cipher` on VMess nodes, including inline provider payloads.
Missing values use zero and `auto`, with an existing `alter-id` taking
precedence over zero. Mihomo also reads case variants of the two keys.
Clash ignores these variants. An explicit edit of either value writes that
field with its canonical spelling. Clash needs a scalar address for each domain in
`nameserver-policy`. A single-item list can be converted losslessly. A
multi-address policy needs a user decision. Neither conversion rewrites the
profile or a saved Mixin.

For HTTP and File providers, Mihomo applies per-node VMess defaults after
the provider's own override expressions on every refresh. Provider files and
caches stay under the core's control. After a successful profile PUT the
application checks the resulting provider lists. Empty results can also
come from user filters, so the warning reports a count without inferring
the cause or exposing node names.

Editing a node of the same type preserves unedited fields, including omitted
defaults and transport options. Changing the protocol clears credentials and
transport options from the other protocol. YAML merge keys are resolved for
subscription parsing, graphical editing and submission.

The graphical profile and rule editors patch the original YAML tokens. They
retain comments, blank lines, quoting and line endings outside edited values.
An inherited value can be overridden locally. Removing an inherited key or
changing a shared anchor can require expanding an affected alias to keep
other entries unchanged. Editors reparse the result and compare it with
the draft before writing. If verification fails the file stays untouched
and the draft remains open.

Mihomo profile sections share the same document session. Listener creation
defaults to loopback. Editing a definition keeps its name stable and checks
references before removal. Nested protocol options use YAML mappings and
lists so unknown keys and unedited values can survive other changes.

Large sets of independent aliases can exceed the YAML parser's
default limit. The retry allows 4096 anchors and references in total with at
most 2,097,152 source characters of expansion. Nested alias graphs retain the
parser's ordinary limit.

The editors compare the source used for editing or merging with the file
on disk before replacing it. If a save cannot be confirmed, the raw editor
offers a read-only draft for copying. The rule editor can merge changes to
independent sections. Raw rules survive unchanged unless the user edits
them or changes a referenced target. A `SUB-RULE` names a rule
branch, even if a group has the same name. A listener's `rule` and a rematch
node's `target-sub-rule` also keep a branch in use. DNS server selectors such
as `#group` follow proxy renames without changing other resolver parameters.
In `ts://`, `tailscale://`, `et://` and `easytier://` addresses the host
identifies a node of the corresponding type. Replacement choices respect
that type. Cleaning references must preserve required resolver lists.
Clash rejects these addresses in the DNS fields it parses. Fields that
Clash ignores can remain in a shared profile.

## Runtime controls

General opens the Mihomo runtime panel after verifying the active controller
version. It compares selected fields from the accepted payload and live config.
Changing sniffing, TCP concurrency, process lookup or an individual rule affects
the running core. Reloading the profile can reset these values. The running
sniffer can be paused and resumed when the profile loaded it with
`sniffer.enable`. Without the dispatcher, a successful PATCH can have no effect.
Rule operations verify the index, type, payload, target and availability of
the live switch before writing and read back its state afterwards.
The runtime panel subscribes to the memory stream while active and shows
the last hit and miss when the controller supplies timestamps.

Mihomo's group delay endpoint can clear a forced selection on an automatic
group. Manual group checks use this endpoint only for plain selectors with
unique members, no provider-specific probes and the standard delay metric.
The host rechecks the live group type in the configuration queue. Other
groups and older controllers retain individual probes.

Ordinary profile PUTs leave the local listener settings in place. The host
reconciles Mihomo LAN restrictions within the same serialized operation.
It intersects the two allow lists, combines exclusions and verifies a PATCH
of those two lists. It never forces a reload, enables LAN access or changes
ports for this purpose. The next profile can restore the local lists only
when the same controller still reports the exact values CFW applied. A lost
readback produces a distinct warning without replaying an accepted PUT.

DNS and Fake-IP caches have separate operations. The host's Country.mmdb
updater remains available. The Mihomo Geo action asks the core to update the
databases it has enabled using its current sources. The panel displays source
hosts and rechecks the full addresses after confirmation. A configured source
alone cannot establish that a database is loaded.

## Shared application data

Both cores receive the same CFW data directory explicitly, including in Service
Mode. Profiles, controller settings and UI preferences stay with the application
data rather than following the selected executable or the service account's
home directory.

Renderer features use the semantic Clash API. Core-specific translation stays
at the selection, response compatibility and configuration preparation
boundaries, so shared pages do not need separate controller implementations.
The related runtime contracts are described in
[product invariants](../architecture/invariants.md).

## Distribution and trust

The Service Mode allow-lists pin both packaged cores. Mihomo executables are
restored from a tracked dependency manifest containing upstream sources and
SHA-256 hashes; the executable downloads are not committed to Git. Tests and
packaging verify those hashes, and the explicit dependency updater changes the
lock, notices and service allow-lists together. See
[native dependency management](../development/native-dependencies.md).

The integration suite runs both packaged cores for the host platform with
temporary homes. It verifies graphical edits against native configuration
validation and checks controller behavior over loopback. The MRS check builds
a real binary rule set with the bundled converter, attempts text access,
updates an HTTP cache and its file alias, and checks real rule hits. A
loopback CONNECT responder checks that DNS queries use a renamed selector.
Remote protocol handshakes and privileged network changes require separate
end-to-end tests.
