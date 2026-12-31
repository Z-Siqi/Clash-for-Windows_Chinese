// @ts-check
"use strict";

const ALLOWED_LAYERS = Object.freeze(["vendor", "base", "theme", "components", "features"]);

// Ordered cascade manifest. Entries are concatenated in exact sequence so CSS
// specificity ties, theme variables, parent-child Vue root scope attributes,
// and late dialog/operation overrides preserve identical rendered behavior.
const STYLE_MANIFEST = Object.freeze([
    // 1. Vendor preflight, icon font registration, Tailwind custom-property defaults, and utility classes.
    Object.freeze({
        path: "vendor/tailwind-preflight.css",
        layer: "vendor",
        owner: "tailwindcss",
        scopeIds: Object.freeze([]),
        description: "Tailwind CSS v3.0.23 preflight browser reset"
    }),
    Object.freeze({
        path: "base/fonts-material-icons.css",
        layer: "base",
        owner: "renderer-base/fonts",
        scopeIds: Object.freeze([]),
        description: "Material Icons @font-face declaration"
    }),
    Object.freeze({
        path: "vendor/tailwind-defaults.css",
        layer: "vendor",
        owner: "tailwindcss",
        scopeIds: Object.freeze([]),
        description: "Tailwind CSS transform, ring, shadow, and filter custom-property defaults"
    }),
    Object.freeze({
        path: "base/icons.css",
        layer: "base",
        owner: "renderer-base/icons",
        scopeIds: Object.freeze([]),
        description: "Material Icons .icon glyph typography"
    }),
    Object.freeze({
        path: "vendor/tailwind-utilities.css",
        layer: "vendor",
        owner: "tailwindcss",
        scopeIds: Object.freeze([]),
        description: "Tailwind CSS layout, spacing, color, typography, shadow, and transition utilities"
    }),

    // 2. Base form controls, theme custom-property palettes, Tailwind state variants, and shell reset.
    Object.freeze({
        path: "base/forms.css",
        layer: "base",
        owner: "renderer-base/forms",
        scopeIds: Object.freeze([]),
        description: "Default themed border, background, and placeholder rules for input and textarea"
    }),
    Object.freeze({
        path: "theme/light.css",
        layer: "theme",
        owner: "renderer-theme/light",
        scopeIds: Object.freeze([]),
        description: "Default :root and .theme-light custom properties"
    }),
    Object.freeze({
        path: "theme/dark.css",
        layer: "theme",
        owner: "renderer-theme/dark",
        scopeIds: Object.freeze([]),
        description: "Dark theme (.theme-dark) custom properties"
    }),
    Object.freeze({
        path: "theme/minecraft.css",
        layer: "theme",
        owner: "renderer-theme/minecraft",
        scopeIds: Object.freeze([]),
        description: "Minecraft theme (.theme-mc) custom properties"
    }),
    Object.freeze({
        path: "theme/cyberpunk-2077.css",
        layer: "theme",
        owner: "renderer-theme/cyberpunk-2077",
        scopeIds: Object.freeze([]),
        description: "Cyberpunk 2077 theme (.theme-2077) custom properties"
    }),
    Object.freeze({
        path: "theme/transitions.css",
        layer: "theme",
        owner: "renderer-theme/transitions",
        scopeIds: Object.freeze([]),
        description: "Hidden unknown-theme fallback and theme fade animation"
    }),
    Object.freeze({
        path: "vendor/tailwind-variants.css",
        layer: "vendor",
        owner: "tailwindcss",
        scopeIds: Object.freeze([]),
        description: "Tailwind CSS placeholder and hover state utilities"
    }),
    Object.freeze({
        path: "base/reset.css",
        layer: "base",
        owner: "renderer-base/reset",
        scopeIds: Object.freeze([]),
        description: "Desktop shell selection/drag suppression and body typography"
    }),

    // 3. Base-layer scoped styles for pages and editors (must precede base/interaction.css and navigator.css).
    Object.freeze({
        path: "features/home/home-shell.css",
        layer: "features",
        owner: "home/home-page",
        scopeIds: Object.freeze(["68cbbc92"]),
        description: "Home application shell panes, core status indicator, and seasonal decorations"
    }),
    Object.freeze({
        path: "features/feedback/feedback-layout.css",
        layer: "features",
        owner: "feedback/feedback-page",
        scopeIds: Object.freeze(["4a737543"]),
        description: "Feedback/About container padding, section title spacing, and banner stack"
    }),
    Object.freeze({
        path: "features/clash-core/general-controls.css",
        layer: "features",
        owner: "clash-core/general-page",
        scopeIds: Object.freeze(["357ec510"]),
        description: "General page header, version tag, system proxy checkmark, and control icons"
    }),
    Object.freeze({
        path: "features/clash-core/error-header.css",
        layer: "features",
        owner: "clash-core/error-view",
        scopeIds: Object.freeze(["9ba71ad8"]),
        description: "Core startup error view title typography"
    }),
    Object.freeze({
        path: "features/logs/logs-controls.css",
        layer: "features",
        owner: "logs/logs-page",
        scopeIds: Object.freeze(["6acd51f2"]),
        description: "Logs page stream control buttons and log severity colors"
    }),
    Object.freeze({
        path: "features/home/traffic-labels.css",
        layer: "features",
        owner: "home/clash-traffic-view",
        scopeIds: Object.freeze(["4f5120b9"]),
        description: "Sidebar traffic counter hint and directional icon typography"
    }),
    Object.freeze({
        path: "features/home/runtime-view.css",
        layer: "features",
        owner: "home/runtime-view",
        scopeIds: Object.freeze(["05e7144a"]),
        description: "Sidebar session uptime timer layout"
    }),
    Object.freeze({
        path: "features/profiles/profiles-controls.css",
        layer: "features",
        owner: "profiles/profiles-page",
        scopeIds: Object.freeze(["820f0efe"]),
        description: "Profiles URL input, action buttons, hints, and progress animations"
    }),
    Object.freeze({
        path: "features/profiles/profile-editor-toolbar.css",
        layer: "features",
        owner: "profiles/profile-editor",
        scopeIds: Object.freeze(["9e0b3cf4"]),
        description: "Profile editor floating action bar, drag container, and proxy/group item pills"
    }),
    Object.freeze({
        path: "features/profiles/append-proxy-form.css",
        layer: "features",
        owner: "profiles/append-proxy-view",
        scopeIds: Object.freeze(["f638b328"]),
        description: "Append-proxy form inputs, cipher/type grids, and dialog buttons"
    }),
    Object.freeze({
        path: "features/profiles/rule-editor-header.css",
        layer: "features",
        owner: "profiles/rule-editor",
        scopeIds: Object.freeze(["459dde1e"]),
        description: "Rule editor header bar, keyword filter input, action buttons, and row layout"
    }),
    Object.freeze({
        path: "features/profiles/rule-alter-dialog.css",
        layer: "features",
        owner: "profiles/rule-alter-view",
        scopeIds: Object.freeze(["eea841c4"]),
        description: "Rule-alter modal backdrop, Vue modal transitions, rule/group grids, and floating buttons"
    }),
    Object.freeze({
        path: "features/settings/settings-secret-hint.css",
        layer: "features",
        owner: "settings/settings-page",
        scopeIds: Object.freeze(["fc0cd1de"]),
        description: "Settings controller secret hint badge positioning"
    }),
    Object.freeze({
        path: "components/code-editor-navigator.css",
        layer: "components",
        owner: "renderer-ui/code-editor",
        scopeIds: Object.freeze(["35f836ea"]),
        description: "Code editor dark-theme navigator overrides (must precede components/navigator.css)"
    }),
    Object.freeze({
        path: "components/script-editor-input.css",
        layer: "components",
        owner: "renderer-ui/script-editor",
        scopeIds: Object.freeze(["05227e49"]),
        description: "Script editor metadata input border, background, and placeholder styling"
    }),

    // 4. Global emoji font and pointer/input interaction helpers.
    Object.freeze({
        path: "base/interaction.css",
        layer: "base",
        owner: "renderer-base/interaction",
        scopeIds: Object.freeze([]),
        description: "TwemojiMozilla @font-face, .clickable cursor helper, spin-button reset, and .no-esc"
    }),

    // 5. Feature page and local component stylesheets.
    Object.freeze({
        path: "features/home/home-wrapper.css",
        layer: "features",
        owner: "home/home-page",
        scopeIds: Object.freeze(["68cbbc92"]),
        description: "Home viewport wrapper dimensions"
    }),
    Object.freeze({
        path: "features/feedback/feedback-scroll.css",
        layer: "features",
        owner: "feedback/feedback-page",
        scopeIds: Object.freeze(["4a737543"]),
        description: "Feedback/About link row layout and custom vertical scrollbar"
    }),
    Object.freeze({
        path: "features/feedback/lazy-image.css",
        layer: "features",
        owner: "feedback/lazy-image-view",
        scopeIds: Object.freeze(["34599eb0"]),
        description: "LazyImageView banner dimensions, loading shimmer, and error placeholder"
    }),
    Object.freeze({
        path: "features/connections/connections-page.css",
        layer: "features",
        owner: "connections/connections-page",
        scopeIds: Object.freeze(["39b270f2"]),
        description: "ConnectionsPage header, search bar, tag filters, virtualized rows, and controls"
    }),
    Object.freeze({
        path: "features/connections/connection-info.css",
        layer: "features",
        owner: "connections/connection-info-view",
        scopeIds: Object.freeze(["947c6bac"]),
        description: "ConnectionInfoView detail overlay card and selectable metadata rows"
    }),
    Object.freeze({
        path: "features/clash-core/general-page.css",
        layer: "features",
        owner: "clash-core/general-page",
        scopeIds: Object.freeze(["357ec510"]),
        description: "GeneralPage layout, setting rows, interfaces popup card, and TUN icon button"
    }),
    Object.freeze({
        path: "features/clash-core/mihomo-runtime.css",
        layer: "features",
        owner: "clash-core/mihomo-runtime-view",
        scopeIds: Object.freeze(["91e5a802"]),
        description: "Mihomo runtime configuration, rule controls, and database sources"
    }),
    Object.freeze({
        path: "features/clash-core/error-view.css",
        layer: "features",
        owner: "clash-core/error-view",
        scopeIds: Object.freeze(["9ba71ad8"]),
        description: "ErrorView startup failure panel, log output box, and recovery action bar"
    }),
    Object.freeze({
        path: "features/clash-core/interfaces-view.css",
        layer: "features",
        owner: "clash-core/interfaces-view",
        scopeIds: Object.freeze(["d9b850ea"]),
        description: "InterfacesView network adapter list scrollbar and text selection"
    }),
    Object.freeze({
        path: "features/clash-core/reset-dns-settings.css",
        layer: "features",
        owner: "clash-core/reset-dns-settings-view",
        scopeIds: Object.freeze(["47896be6"]),
        description: "ResetDNSSettingsView split-pane dialog and scrollbars"
    }),
    Object.freeze({
        path: "features/clash-core/tun-settings.css",
        layer: "features",
        owner: "clash-core/tun-settings-view",
        scopeIds: Object.freeze(["b6dface2"]),
        description: "TunSettingsView split-pane dialog, YAML preview, and action buttons"
    }),
    Object.freeze({
        path: "features/logs/logs-page.css",
        layer: "features",
        owner: "logs/logs-page",
        scopeIds: Object.freeze(["6acd51f2"]),
        description: "LogsPage header, log entries, rule/payload labels, and scrollable list"
    }),
    Object.freeze({
        path: "features/home/main-menu.css",
        layer: "features",
        owner: "home/main-menu",
        scopeIds: Object.freeze(["149ea1bd"]),
        description: "MainMenu sidebar navigation items, active tab corners, and drag-sort shake animation"
    }),
    Object.freeze({
        path: "features/home/traffic-view.css",
        layer: "features",
        owner: "home/clash-traffic-view",
        scopeIds: Object.freeze(["4f5120b9"]),
        description: "ClashTrafficView sidebar upload/download speed grid"
    }),
    Object.freeze({
        path: "features/providers/providers-page.css",
        layer: "features",
        owner: "providers/providers-page",
        scopeIds: Object.freeze(["3e34584d"]),
        description: "ProvidersPage header actions, provider rows, proxy grid, and refresh spinner"
    }),
    Object.freeze({
        path: "features/proxies/proxies-page.css",
        layer: "features",
        owner: "proxies/proxies-page",
        scopeIds: Object.freeze(["0729f95b"]),
        description: "ProxiesPage placeholders, sticky group headers, proxy cards, filter input, and transitions"
    }),
    Object.freeze({
        path: "features/proxies/mode-switcher.css",
        layer: "features",
        owner: "proxies/proxy-mode-switcher",
        scopeIds: Object.freeze(["357c3e79"]),
        description: "ProxyModeSwitcher top bar, mode buttons, and Mihomo compact three-button layout"
    }),
    Object.freeze({
        path: "features/router/router-page.css",
        layer: "features",
        owner: "router/router-page",
        scopeIds: Object.freeze(["74ff0369"]),
        description: "RouterPage DHCP controls, client list, and inline client-name editor"
    }),
    Object.freeze({
        path: "features/router/router-config.css",
        layer: "features",
        owner: "router/router-config-view",
        scopeIds: Object.freeze(["0ffa25f2"]),
        description: "RouterConfigView DHCP gateway and DNS configuration modal"
    }),
    Object.freeze({
        path: "features/profiles/profiles-page.css",
        layer: "features",
        owner: "profiles/profiles-page",
        scopeIds: Object.freeze(["820f0efe"]),
        description: "ProfilesPage fixed top bar, subscription cards, quota bar, and inline action menu"
    }),
    Object.freeze({
        path: "features/profiles/profile-editor-page.css",
        layer: "features",
        owner: "profiles/profile-editor",
        scopeIds: Object.freeze(["9e0b3cf4"]),
        description: "ProfileEditor proxy-group and proxy drag columns and scrollbars"
    }),
    Object.freeze({
        path: "features/profiles/append-proxy-modal.css",
        layer: "features",
        owner: "profiles/append-proxy-view",
        scopeIds: Object.freeze(["f638b328"]),
        description: "AppendProxyView full-pane modal container and themed input colors"
    }),
    Object.freeze({
        path: "features/profiles/qrcode-view.css",
        layer: "features",
        owner: "profiles/qrcode-view",
        scopeIds: Object.freeze(["2c37fa0d"]),
        description: "QRCodeView subscription sharing modal"
    }),
    Object.freeze({
        path: "features/profiles/rule-editor-list.css",
        layer: "features",
        owner: "profiles/rule-editor",
        scopeIds: Object.freeze(["459dde1e"]),
        description: "RuleEditor rule text colors, themed item border override, and list scrollbar"
    }),
    Object.freeze({
        path: "features/profiles/rule-alter-container.css",
        layer: "features",
        owner: "profiles/rule-alter-view",
        scopeIds: Object.freeze(["eea841c4"]),
        description: "RuleAlterView dialog card, title bar, and scrollable body"
    }),
    Object.freeze({
        path: "features/settings/settings-page.css",
        layer: "features",
        owner: "settings/settings-page",
        scopeIds: Object.freeze(["fc0cd1de"]),
        description: "SettingsPage header, setting rows, input sizing, quit actions, and external-edit overlay"
    }),
    Object.freeze({
        path: "features/settings/key-capture.css",
        layer: "features",
        owner: "settings/key-capture",
        scopeIds: Object.freeze(["2ddf36e7"]),
        description: "KeyCapture shortcut recorder input and recording hint badge"
    }),
    Object.freeze({
        path: "features/settings/more-hint.css",
        layer: "features",
        owner: "settings/more-hint",
        scopeIds: Object.freeze(["6a8f4af4"]),
        description: "MoreHint action label and disclosure triangle"
    }),
    Object.freeze({
        path: "features/settings/setting-section.css",
        layer: "features",
        owner: "settings/setting-section",
        scopeIds: Object.freeze(["18adce47"]),
        description: "SettingSection titled group card"
    }),
    Object.freeze({
        path: "features/settings/separator.css",
        layer: "features",
        owner: "settings/separator",
        scopeIds: Object.freeze(["26bdfd95"]),
        description: "Separator horizontal rule between settings rows"
    }),

    // 6. Shared renderer UI controls and singleton dialogs.
    Object.freeze({
        path: "components/simple-input.css",
        layer: "components",
        owner: "renderer-ui/simple-input",
        scopeIds: Object.freeze(["0f00486f"]),
        description: "SimpleInput text field and unit suffix"
    }),
    Object.freeze({
        path: "features/home/status-bar.css",
        layer: "features",
        owner: "home/status-bar",
        scopeIds: Object.freeze(["65878d23"]),
        description: "StatusBar custom window title bar, drag strip, progress bar, and close button"
    }),
    Object.freeze({
        path: "features/providers/provider-button.css",
        layer: "features",
        owner: "providers/provider-button",
        scopeIds: Object.freeze(["f3b3ccf8"]),
        description: "ProviderButton pill control and wave loading animation"
    }),
    Object.freeze({
        path: "components/checkbox.css",
        layer: "components",
        owner: "renderer-ui/select",
        scopeIds: Object.freeze(["1c767bad"]),
        description: "CheckBox icon alignment and label slot"
    }),
    Object.freeze({
        path: "features/clash-core/edit-list.css",
        layer: "features",
        owner: "clash-core/edit-list-view",
        scopeIds: Object.freeze(["3ea6d831"]),
        description: "EditListView string list editor rows and add/remove buttons"
    }),
    Object.freeze({
        path: "features/clash-core/edit-object.css",
        layer: "features",
        owner: "clash-core/edit-object-view",
        scopeIds: Object.freeze(["352b843a"]),
        description: "EditObjectView key-value editor rows and add/remove buttons"
    }),
    Object.freeze({
        path: "components/hint.css",
        layer: "components",
        owner: "renderer-ui/hint",
        scopeIds: Object.freeze(["6e240a95"]),
        description: "Hint floating tooltip"
    }),
    Object.freeze({
        path: "components/info-icon.css",
        layer: "components",
        owner: "renderer-ui/info-icon",
        scopeIds: Object.freeze(["d4bbbea2"]),
        description: "InfoIcon trigger and rich popover card"
    }),
    Object.freeze({
        path: "components/navigator.css",
        layer: "components",
        owner: "renderer-ui/navigator",
        scopeIds: Object.freeze(["298f5540"]),
        description: "Navigator vertical section index and item states"
    }),
    Object.freeze({
        path: "components/select-view.css",
        layer: "components",
        owner: "renderer-ui/select-view",
        scopeIds: Object.freeze(["e458e7bc"]),
        description: "SelectView inline segmented control"
    }),
    Object.freeze({
        path: "components/toggle.css",
        layer: "components",
        owner: "renderer-ui/toggle",
        scopeIds: Object.freeze(["37d0be30"]),
        description: "Toggle switch control and thumb slide transitions"
    }),
    Object.freeze({
        path: "features/settings/tray-order.css",
        layer: "features",
        owner: "settings/tray-order",
        scopeIds: Object.freeze(["40749f51"]),
        description: "TrayOrder draggable tray-status icon lists"
    }),
    Object.freeze({
        path: "components/alert.css",
        layer: "components",
        owner: "renderer-ui/alert",
        scopeIds: Object.freeze(["12619986"]),
        description: "AlertView ($alert) modal dialog"
    }),
    Object.freeze({
        path: "components/code-editor.css",
        layer: "components",
        owner: "renderer-ui/code-editor",
        scopeIds: Object.freeze(["35f836ea"]),
        description: "CodeEditor ($code) Monaco modal container, error toast, and floating buttons"
    }),
    Object.freeze({
        path: "components/diff-editor.css",
        layer: "components",
        owner: "renderer-ui/diff-editor",
        scopeIds: Object.freeze(["c878e8f6"]),
        description: "DiffEditor ($diff) Monaco diff modal and action buttons"
    }),
    Object.freeze({
        path: "components/dns.css",
        layer: "components",
        owner: "renderer-ui/dns",
        scopeIds: Object.freeze(["6e0989c7"]),
        description: "DnsView ($dns) DNS override modal and labeled field groups"
    }),
    Object.freeze({
        path: "components/input.css",
        layer: "components",
        owner: "renderer-ui/input",
        scopeIds: Object.freeze(["15034054"]),
        description: "InputView ($input) prompt modal, fields, and validation messages"
    }),
    Object.freeze({
        path: "components/menu.css",
        layer: "components",
        owner: "renderer-ui/menu",
        scopeIds: Object.freeze(["00ec68dc"]),
        description: "MenuView ($menu) popup context menu"
    }),
    Object.freeze({
        path: "components/script-editor.css",
        layer: "components",
        owner: "renderer-ui/script-editor",
        scopeIds: Object.freeze(["05227e49"]),
        description: "ScriptEditor ($script) Monaco script modal, metadata bar, and action buttons"
    }),
    Object.freeze({
        path: "components/select.css",
        layer: "components",
        owner: "renderer-ui/select",
        scopeIds: Object.freeze(["0826c2c0"]),
        description: "SelectDialog ($select) choice modal, checklists, and formatted message lists"
    }),

    // 7. Post-component state overlays, TAP management dialog, profile switch lock, and dialog surface overrides.
    Object.freeze({
        path: "components/operation-progress.css",
        layer: "components",
        owner: "renderer-ui/operation-progress",
        scopeIds: Object.freeze(["37d0be30"]),
        description: "Shared operation spinner, Toggle pending state, and disabled busy state"
    }),
    Object.freeze({
        path: "features/clash-core/tap-management.css",
        layer: "features",
        owner: "clash-core/tap-management-view",
        scopeIds: Object.freeze([]),
        description: "TapStatusIcon lock cutout glyph and TapManagementView modal"
    }),
    Object.freeze({
        path: "features/profiles/profile-switch.css",
        layer: "features",
        owner: "profiles/profiles-page",
        scopeIds: Object.freeze(["820f0efe"]),
        description: "ProfilesPage profile-switch opacity transition and delayed busy lock"
    }),
    Object.freeze({
        path: "components/dialog-surfaces.css",
        layer: "components",
        owner: "renderer-ui/dialog-surfaces",
        scopeIds: Object.freeze(["0826c2c0", "15034054", "12619986", "6e0989c7"]),
        description: "Shared 10px dialog card radius override and bounded SelectDialog choice list"
    })
]);

module.exports = {
    ALLOWED_LAYERS,
    STYLE_MANIFEST
};
