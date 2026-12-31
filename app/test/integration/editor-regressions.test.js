"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { mountView } = require("../fixtures/mount-view");
const Vue = require("vue");
const draggable = require("vuedraggable");
const yaml = require("../../main/node_modules/yaml");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createProfileEditor } = require("../../main/src/renderer/features/profiles/profile-editor-page");
const { createRuleEditor } = require("../../main/src/renderer/features/profiles/rule-editor-page");
const { buildProxyConfig } = require("../../main/src/renderer/features/profiles/proxy-editor-config");

const Vuex = { mapState: () => ({}), mapGetters: () => ({}) };
const labels = createTranslator(1);
function fixture(config, overrides = {}) {
    let source = yaml.stringify(config);
    const dependencies = {
        defineComponent,
        Vuex,
        yaml,
        path,
        getLanguage: () => labels,
        buildProxyConfig,
        draggable,
        lodash: { debounce: (fn) => fn },
        moment: () => ({
            locale() {
                return this;
            },
            fromNow: () => "now"
        }),
        notify() {},
        cloneJson: (value) => JSON.parse(JSON.stringify(value)),
        schedule() {},
        profileFiles: {
            readProfile: async () => source,
            writeProfile: async (_directory, _name, content) => {
                source = content;
            }
        },
        ...overrides
    };
    const Profile = createProfileEditor(dependencies);
    const Rules = createRuleEditor(dependencies);
    function mountEditor(component, props = {}) {
        return mountView(component, {
            props: { profileName: "profile.yaml", ...props },
            globals: {
                $store: { state: { app: { profilesPath: "virtual-profiles", settings: { proxyCore: "mihomo" } } } }
            }
        });
    }
    function instance(component, props) {
        return mountEditor(component, props).vm;
    }
    function append(original, type = 1, changes = {}) {
        let result;
        const vm = instance(Profile.components.AppendProxyView, {
            type,
            data: original && { ...original, _index: 0 },
            onInputDone(value) {
                result = value;
            }
        });
        Object.assign(vm, changes);
        vm.confirmInput();
        const error = vm.validationError;

        return { result, error };
    }
    function rules() {
        const vm = instance(Rules, { profileName: "profile.yaml" });
        vm.clashApi = {
            getRules: async () => ({ data: { rules: [] } }),
            getRuleProviders: async () => ({ data: { providers: {} } }),
            updateRuleProvider: async () => ({ status: 204 })
        };
        return vm;
    }
    return {
        Profile,
        Rules,
        mountEditor,
        instance,
        append,
        rules,
        saved: () => yaml.parse(source),
        savedText: () => source
    };
}

test("Mihomo section forms restore focus, cancel drafts and use the profile editor's existing save boundary", async (t) => {
    const f = fixture({ rules: ["MATCH,DIRECT"], "proxy-providers": { one: { type: "file", path: "./one.yaml" } } });
    const wrapper = f.mountEditor(f.Profile);
    document.body.appendChild(wrapper.element);
    t.after(() => wrapper.element.remove());
    await wrapper.vm.loadData();
    await Vue.nextTick();
    const opener = wrapper.get(".edit-sections");
    opener.element.focus();
    await opener.trigger("click");
    const panel = wrapper.get(".profile-sections");
    const add = panel.get('[data-section="listeners"] button');
    add.element.focus();
    await add.trigger("click");
    await Vue.nextTick();
    const name = panel.get('[name="name"]');
    assert.equal(document.activeElement, name.element);
    await name.setValue("cancelled");
    await name.trigger("keydown", { key: "Escape" });
    await Vue.nextTick();
    assert.equal(document.activeElement, add.element);
    assert.equal(wrapper.vm.conf.listeners, undefined);
    await add.trigger("click");
    await panel.get('[name="name"]').setValue("Local");
    assert.equal(panel.get('[name="listen"]').element.value, "127.0.0.1");
    await panel.get('[name="port"]').setValue("65536");
    await panel.get(".confirm").trigger("click");
    await Vue.nextTick();
    assert.equal(panel.get('[role="alert"]').text(), labels.invalidPort());
    assert.equal(document.activeElement, panel.get('[name="port"]').element);
    await panel.get('[name="port"]').setValue("18222");
    await panel.get(".confirm").trigger("click");
    assert.equal(wrapper.vm.conf.listeners[0].port, 18222);
    assert.equal(f.saved().listeners, undefined);
    await panel.get('[data-section="proxy-providers"] .section-item button').trigger("click");
    await panel.get('[name="override"]').setValue("tfo: true");
    await panel.get(".confirm").trigger("click");
    await panel.get('[data-section="rule-providers"] button').trigger("click");
    await panel.get('[name="name"]').setValue("sites");
    await panel.get('[name="type"]').setValue("inline");
    await panel.get('[name="payload"]').setValue("- fixture.test");
    await panel.get(".confirm").trigger("click");
    await panel.get('[data-section="listeners"] .section-item button').trigger("click");
    await panel.get(".remove-section").trigger("click");
    assert.equal(panel.get(".remove-section").text(), labels.profileSectionDelete());
    await panel.get(".remove-section").trigger("keydown", { key: "Escape" });
    assert.equal(panel.get(".remove-section").text(), labels.delete());
    await panel.get(".cancel").trigger("click");
    await panel.trigger("keydown", { key: "Escape" });
    assert.equal(document.activeElement, opener.element);
    assert.equal(wrapper.find(".profile-sections").exists(), false);
    await wrapper.vm.saveData();
    assert.deepEqual(f.saved().listeners, [{ name: "Local", listen: "127.0.0.1", type: "mixed", port: 18222 }]);
    assert.deepEqual(f.saved()["proxy-providers"].one.override, { tfo: true });
    assert.deepEqual(f.saved()["rule-providers"].sites, {
        type: "inline",
        behavior: "domain",
        payload: ["fixture.test"]
    });
});

test("the open proxy editor follows the selected core when offering AnyTLS", async () => {
    const { Profile } = fixture({ proxies: [], "proxy-groups": [], rules: [] });
    const settings = Vue.reactive({ proxyCore: "clash" });
    const wrapper = mountView(Profile, {
        props: { profileName: "profile.yaml" },
        globals: { $store: { state: { app: { profilesPath: "virtual-profiles", settings } } } }
    });
    await wrapper.vm.loadData();
    assert.equal(wrapper.find(".edit-sections").exists(), false);
    await wrapper.setData({ addType: 1 });
    const editor = wrapper.getComponent(Profile.components.AppendProxyView);
    assert.equal(editor.props("coreType"), "clash");
    assert.equal(editor.vm.proxyTypes.includes("anytls"), false);
    settings.proxyCore = "mihomo";
    await Vue.nextTick();
    assert.ok(wrapper.find(".edit-sections").exists());
    assert.equal(editor.props("coreType"), "mihomo");
    assert.equal(editor.vm.proxyTypes.includes("anytls"), true);
});

test("every node and group control has a visible label and consistent required markers on both cores", async () => {
    const f = fixture({});
    for (const coreType of ["clash", "mihomo"]) {
        for (const type of [0, 1]) {
            const panel = f.mountEditor(f.Profile.components.AppendProxyView, { type, coreType });
            assert.ok(panel.get(".form-header").text().includes(labels.profileRequiredHint()));
            assert.deepEqual(
                panel.findAll(".form-header .btns button").map((button) => button.text()),
                [labels.cancel(), labels.ok()]
            );
            assert.equal(panel.get(".form-scroll").find(".btns").exists(), false);
            for (const kind of type ? panel.vm.proxyTypes : panel.vm.gType) {
                await panel.get('[name="type"]').setValue(kind);
                if (panel.find(".more-options").exists()) await panel.get(".more-options").trigger("click");
                const seen = new Set();
                for (const control of panel.findAll("input,select,textarea")) {
                    const name = control.attributes("name");
                    assert.notEqual(control.element.type, "password", kind + " / " + name);
                    if (["password", "obfs-password", "uuid", "token"].includes(name))
                        assert.equal(control.element.type, "text", kind + " / " + name);
                    if (["text", "textarea"].includes(control.element.type))
                        assert.equal(control.attributes("autocomplete"), "off", kind + " / " + name);
                    const label = control.element.closest("label").querySelector("span");
                    assert.ok(label.firstChild.textContent.trim(), kind + " / " + name);
                    assert.ok(name && !seen.has(name), kind + " / " + name);
                    seen.add(name);
                    const marked = !!label.querySelector(".required-mark");
                    assert.equal(control.attributes("aria-required"), String(marked));
                    assert.equal(control.element.required, marked);
                    assert.equal(!!label.querySelector(".choice-mark"), panel.vm.requirements.either.includes(name));
                }
                for (const name of [...panel.vm.requirements.required, ...panel.vm.requirements.either])
                    assert.ok(seen.has(name), kind + " / " + name);
            }
            panel.unmount();
        }
    }
});

test("node credentials are readable and edits preserve their exact value only on confirmation", async () => {
    const f = fixture({});
    const uuid = "12345678-1234-4000-8000-123456789abc";
    const text = "  0123 # sample: 文本  ";
    for (const coreType of ["clash", "mihomo"]) {
        const cases = [
            ["http", "password", text],
            ["trojan", "password", text],
            ["vmess", "uuid", uuid],
            ["vless", "uuid", uuid],
            ["wireguard", "private-key", text]
        ];
        if (coreType === "mihomo") cases.push(["tuic", "token", text], ["ssh", "private-key", "line one\nline two"]);
        for (const [type, field, value] of cases) {
            const data = { type, name: "sample", server: "node.example.test", port: 443, [field]: "example" };
            const selector = `[name="${field}"]`;
            const edit = async () => {
                const panel = f.mountEditor(f.Profile.components.AppendProxyView, { type: 1, coreType, data });
                await Vue.nextTick();
                return panel;
            };
            const cancelled = await edit();
            const input = cancelled.get(selector);
            assert.equal(input.element.type, type === "ssh" ? "textarea" : "text");
            assert.equal(input.element.value, data[field]);
            await input.setValue("discard this edit");
            await cancelled.get(".form-header .cancel").trigger("click");
            assert.equal(cancelled.emitted("inputCancel").length, 1);
            assert.equal(cancelled.emitted("inputDone"), undefined);
            assert.equal(data[field], "example");
            cancelled.unmount();

            const confirmed = await edit();
            await confirmed.get(selector).setValue(value);
            await confirmed.get(".form-header .confirm").trigger("click");
            assert.equal(confirmed.emitted("inputDone")[0][0].content[field], value);
            confirmed.unmount();
        }
    }
});

test("submission highlights all missing fields, updates dependent markers and reveals invalid advanced values", async () => {
    const f = fixture({});
    const panel = f.mountEditor(f.Profile.components.AppendProxyView, { type: 1, coreType: "mihomo" });
    const input = (key) => panel.get(`[name="${key}"]`);
    const invalid = () => panel.findAll('[aria-invalid="true"]').map((item) => item.attributes("name"));
    assert.deepEqual(invalid(), []);
    await panel.get(".btn.confirm").trigger("click");
    assert.deepEqual(invalid(), ["name", "server", "port", "cipher", "password"]);
    assert.equal(input("name").attributes("aria-describedby"), panel.get('[role="alert"]').attributes("id"));
    await input("name").setValue("node");
    await input("server").setValue("127.0.0.1");
    await input("port").setValue("443");
    await input("cipher").setValue("none");
    assert.equal(input("password").element.required, false);
    assert.deepEqual(invalid(), []);
    await panel.get(".more-options").trigger("click");
    await input("udp-over-tcp-version").setValue("-1");
    await panel.get(".more-options").trigger("click");
    await panel.get(".btn.confirm").trigger("click");
    assert.equal(panel.emitted("inputDone"), undefined);
    assert.deepEqual(invalid(), ["udp-over-tcp-version"]);
    await input("udp-over-tcp-version").setValue("2");
    assert.deepEqual(invalid(), []);
    await input("type").setValue("tuic");
    await panel.get(".btn.confirm").trigger("click");
    assert.deepEqual(invalid(), ["uuid", "token"]);
    await input("token").setValue("fixture");
    assert.deepEqual(invalid(), []);
    await input("type").setValue("hysteria2");
    await input("obfs").setValue("salamander");
    assert.equal(input("obfs-password").element.required, true);
    await input("type").setValue("wireguard");
    await input("peers").setValue("[]");
    assert.ok(input("public-key").element.required && input("server").element.required);
    await input("peers").setValue("[{ server: localhost, port: 1234, public-key: fixture, allowed-ips: [0.0.0.0/0] }]");
    assert.equal(input("public-key").element.required, false);
    assert.equal(input("port").element.required, false);
    await input("type").setValue("mieru");
    assert.equal(panel.get(".choice-mark").text(), labels.profileExactlyOne());
    await input("port-range").setValue("2000-3000");
    await panel.get(".btn.confirm").trigger("click");
    assert.ok(invalid().includes("port") && invalid().includes("port-range"));
    await panel.setProps({ coreType: "clash" });
    await input("type").setValue("vmess");
    await input("network").setValue("grpc");
    assert.equal(input("tls").element.required, true);
    await input("network").setValue("tcp");
    assert.equal(input("tls").element.required, false);
    panel.unmount();
});

test("OpenVPN credentials and EasyTier peers follow the selected authentication and listener options", async () => {
    const f = fixture({});
    const panel = f.mountEditor(f.Profile.components.AppendProxyView, { type: 1, coreType: "mihomo" });
    const input = (key) => panel.get(`[name="${key}"]`);
    await input("type").setValue("openvpn");
    await panel.setData({ proxyName: "local", proxyServer: "127.0.0.1", proxyPort: "18440" });
    await input("ca").setValue("fixture");
    await panel.get(".confirm").trigger("click");
    assert.equal(panel.get(".form-scroll .form-help").text(), labels.profileOpenVpnAuthHint());
    assert.equal(input("username").attributes("aria-invalid"), "true");
    await input("username").setValue("fixture");
    assert.equal(panel.vm.validationError, "");
    await input("cert").setValue("fixture");
    assert.equal(input("key").element.required, true);
    assert.equal(input("key").attributes("aria-invalid"), "true");
    await input("key").setValue("fixture");
    await input("username").setValue("");
    assert.equal(panel.vm.validationError, "");
    await input("type").setValue("easytier");
    await input("peers").setValue(" , ");
    await panel.get(".confirm").trigger("click");
    assert.ok(input("network-name").element.required);
    assert.equal(input("listeners").attributes("aria-invalid"), "true");
    await input("network-name").setValue("fixture");
    await input("listeners").setValue("tcp://127.0.0.1:18440");
    assert.equal(panel.vm.validationError, "");
    await panel.get(".more-options").trigger("click");
    await input("no-listener").setValue("true");
    assert.equal(input("peers").element.required, true);
    assert.equal(input("listeners").attributes("aria-invalid"), "true");
    await input("listeners").setValue("");
    await input("peers").setValue("tcp://127.0.0.1:18440");
    await panel.get(".confirm").trigger("click");
    assert.deepEqual(panel.emitted("inputDone")[0][0].content.peers, ["tcp://127.0.0.1:18440"]);
    panel.unmount();
});

test("editing a group keeps its health checks across type changes and shows the actual icon policy", async () => {
    const f = fixture({});
    const panel = f.mountEditor(f.Profile.components.AppendProxyView, {
        type: 0,
        coreType: "mihomo",
        data: { name: "Test", type: "select", proxies: ["DIRECT"] }
    });
    const input = (key) => panel.get(`[name="${key}"]`);
    await input("icon").setValue("🌏");
    assert.equal(panel.get(".preview-emoji").text(), "🌏");
    await input("icon").setValue("https://icons.example.test/test.png");
    assert.equal(panel.get(".icon-hint").text(), labels.profileIconRemoteOff());
    await panel.setProps({ remoteIcons: true });
    assert.equal(panel.get(".icon-hint").text(), labels.profileIconHint());
    assert.equal(panel.find(".icon-hint img").exists(), false);
    await input("hidden").setValue("true");
    assert.equal(panel.get(".icon-hint").text(), labels.profileGroupHidden());
    await input("url").setValue("https://test.example.test/");
    await input("interval").setValue("30");
    await input("type").setValue("url-test");
    assert.equal(input("url").element.required, false);
    await panel.get(".btn.confirm").trigger("click");
    const { content } = panel.emitted("inputDone")[0][0];
    assert.equal(content.interval, 30);
    assert.equal(content.url, "https://test.example.test/");
    assert.equal(content.icon, "https://icons.example.test/test.png");
    panel.unmount();

    for (const proxies of [[], ["DIRECT"]]) {
        const edit = f.mountEditor(f.Profile.components.AppendProxyView, {
            type: 0,
            coreType: "clash",
            data: { name: "Auto", type: "fallback", use: ["local"], proxies }
        });
        await Vue.nextTick();
        assert.equal(edit.find('[name="icon"]').exists(), false);
        const url = edit.get('[name="url"]');
        assert.equal(url.element.value, "");
        assert.equal(url.element.required, proxies.length > 0);
        await edit.get('[name="use"]').setValue(", ");
        assert.equal(url.element.required, true);
        await edit.get(".btn.confirm").trigger("click");
        assert.equal(edit.emitted("inputDone"), undefined);
        assert.equal(url.attributes("aria-invalid"), "true");
        assert.equal(edit.get('[name="interval"]').attributes("aria-invalid"), "true");
        edit.unmount();
    }
});

test("profile editor adds and reorders group members without dragging or changing YAML aliases", async () => {
    const shared = ["DIRECT", "REJECT"];
    const f = fixture({
        "proxy-groups": [
            { name: "a", type: "select", proxies: shared },
            { name: "b", type: "select", proxies: shared }
        ]
    });
    const editor = f.mountEditor(f.Profile);
    await editor.vm.loadData();
    await Vue.nextTick();
    editor.vm.$select = async (options) => {
        assert.equal(options.choiceItems.includes("a"), false);
        assert.equal(options.choiceItems.includes("DIRECT"), false);
        return [1, options.choiceItems.indexOf("b")];
    };
    await editor.vm.addMember(0);
    await Vue.nextTick();
    const first = editor.find(".proxy-group .right-item");
    await first.trigger("keydown", { altKey: true, key: "ArrowDown" });
    assert.deepEqual([...editor.vm.conf["proxy-groups"][0].proxies], ["REJECT", "DIRECT", "b"]);
    await editor.vm.saveData();
    assert.deepEqual(
        f.saved()["proxy-groups"].map((g) => g.proxies),
        [["REJECT", "DIRECT", "b"], shared]
    );
    editor.unmount();
});

test("dragging a first explicit member into a dynamic group preserves omitted lists and independent YAML aliases", async () => {
    const members = ["DIRECT", "REJECT"];
    const f = fixture({
        "proxy-groups": [
            { name: "one", type: "select", proxies: members },
            { name: "two", type: "select", proxies: members },
            { name: "dynamic", type: "select", "include-all-proxies": true },
            { name: "untouched", type: "select", "include-all": true },
            { name: "nullable", type: "select", "include-all": true, proxies: null }
        ],
        rules: ["MATCH,dynamic"]
    });
    const wrapper = f.mountEditor(f.Profile),
        vm = wrapper.vm;
    await vm.loadData();
    await Vue.nextTick();
    vm.removeFromGroup(0, 0);
    assert.deepEqual([...vm.conf["proxy-groups"][1].proxies], members);
    const targets = wrapper.findAllComponents(draggable).filter((widget) => !widget.vm.$attrs.group.pull);
    for (const i of [2, 4]) {
        assert.deepEqual(targets[i].props("modelValue"), []);
        assert.equal(targets[i].element.dataset.dropLabel, labels.profileDropHere());
        assert.equal(targets[i].element.getAttribute("aria-label"), vm.conf["proxy-groups"][i].name);
        assert.equal(targets[i].element.childElementCount, 0);
        targets[i].vm.spliceList(0, 0, "DIRECT");
        await Vue.nextTick();
        assert.deepEqual([...vm.conf["proxy-groups"][i].proxies], ["DIRECT"]);
    }
    await vm.saveData();
    const result = f.saved();
    assert.deepEqual(
        result["proxy-groups"].map((group) => group.proxies),
        [["REJECT"], members, ["DIRECT"], undefined, ["DIRECT"]]
    );
    assert.deepEqual(result.rules, ["MATCH,dynamic"]);
    wrapper.unmount();
});

test("every graphical drag source clones names and saves string members across repeated renders", async () => {
    const node = { name: "001 & Tokyo", type: "http", server: "127.0.0.1", port: 443 };
    const group = { name: "Auto", type: "select", proxies: ["DIRECT"] };
    const target = { name: "Test", type: "select", proxies: [] };
    const f = fixture({ proxies: [node], "proxy-groups": [group, target], rules: ["MATCH,Test"] });
    const wrapper = f.mountEditor(f.Profile),
        vm = wrapper.vm;
    await vm.loadData();
    for (let pass = 0; pass < 2; pass++) {
        await Vue.nextTick();
        const widgets = wrapper.findAllComponents(draggable);
        const sources = widgets.filter((widget) => widget.vm.$attrs.group.pull === "clone");
        assert.equal(sources.length, 3);
        const destination = widgets.find((widget) => widget.props("modelValue") === vm.conf["proxy-groups"][1].proxies);
        for (const source of sources) {
            const original = source.props("modelValue")[0];
            const cloned = source.props("clone")(original);
            assert.equal(cloned, original.name);
            destination.vm.$emit("update:modelValue", [...vm.conf["proxy-groups"][1].proxies, cloned]);
        }
        await Vue.nextTick();
    }
    await vm.saveData();
    assert.deepEqual(f.saved()["proxy-groups"][1].proxies, ["DIRECT", "Auto", node.name, "DIRECT", "Auto", node.name]);
    assert.deepEqual(f.saved().proxies, [node]);
    assert.deepEqual(f.saved()["proxy-groups"][0], group);
    assert.doesNotMatch(f.savedText(), /[&*]a\d+/);
});

test("rule editing preserves nested logical rules, unknown extensions and exact rule text", async () => {
    const rules = ["AND,((NETWORK,UDP),(DST-PORT,443)),REJECT", "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", "MATCH,DIRECT"];
    const f = fixture({ rules });
    const vm = f.rules();
    await vm.loadData();
    await vm.applyRules();
    assert.deepEqual(f.saved().rules, rules);
});

test("the rule form follows core changes, uses sub-rule names and constructs a nested condition", async () => {
    const f = fixture({ rules: [], proxies: [{ name: "node" }] }, { platform: "win32" });
    const settings = Vue.reactive({ proxyCore: "mihomo" });
    const modal = mountView(f.Rules.components.RuleAlterView, {
        props: { profileName: "test.yml", branchNames: ["branch"] },
        globals: { $store: { state: { app: { profilesPath: "virtual-profiles", settings } } } }
    });
    const vm = modal.vm;
    assert.ok(vm.ruleTypes.includes("GEOSITE"));
    assert.ok(!vm.ruleTypes.includes("UID"));
    assert.ok(vm.proxyGroups.includes("PASS-RULE"));
    await modal.get("select").setValue("AND");
    await modal.get(".rule-condition input").setValue("TCP");
    await modal.get(".rule-condition button").trigger("click");
    await modal.get(".rule-condition select").setValue("DST-PORT");
    await modal.get(".rule-condition input").setValue("443");
    await modal.get(".rule-condition button").trigger("click");
    vm.selectedGroup = "PASS-RULE";
    assert.equal(vm.preview, "AND,((NETWORK,TCP),(DST-PORT,443)),PASS-RULE");
    vm.inputDone();
    assert.equal(modal.emitted("done")[0][0].payload, "((NETWORK,TCP),(DST-PORT,443))");
    vm.chooseType("SUB-RULE");
    assert.deepEqual(vm.proxyGroups, ["branch"]);
    vm.content = "(NETWORK,TCP)";
    vm.selectedGroup = "DIRECT";
    vm.inputDone();
    assert.equal(vm.invalid, true);
    vm.selectedGroup = "branch";
    vm.inputDone();
    assert.equal(modal.emitted("done")[1][0].proxy, "branch");
    settings.proxyCore = "clash";
    await Vue.nextTick();
    assert.ok(!vm.ruleTypes.includes("SUB-RULE"));
    assert.ok(vm.ruleTypes.includes("SCRIPT"));
    vm.chooseType("IP-CIDR6");
    assert.ok(!vm.proxyGroups.includes("PASS-RULE"));
});

test("the rule editor keeps separate branches, blocks cycles and retains edited flags across a save", async () => {
    const f = fixture({ rules: ["MATCH,DIRECT"], proxies: [{ name: "branch" }] });
    const vm = f.rules();
    await vm.loadData();
    vm.newBranch = "branch";
    vm.addBranch();
    vm.inputDone({ type: "SUB-RULE", payload: "(NETWORK,TCP)", proxy: "branch" });
    assert.equal(await vm.applyRules(), false);
    assert.equal(f.saved()["sub-rules"], undefined);
    vm.editRule(vm.currentRules[0]);
    vm.inputDone({ type: "IP-CIDR", payload: "10.0.0.0/8", proxy: "PASS-RULE", params: ",no-resolve" });
    vm.branch = "";
    vm.inputDone({ type: "SUB-RULE", payload: "(NETWORK,TCP)", proxy: "branch" });
    await vm.applyRules();
    assert.deepEqual(f.saved().rules, ["SUB-RULE,(NETWORK,TCP),branch", "MATCH,DIRECT"]);
    assert.deepEqual(f.saved()["sub-rules"], { branch: ["IP-CIDR,10.0.0.0/8,PASS-RULE,no-resolve"] });
    vm.branch = "branch";
    vm.removeItem(vm.currentRules[0], 0);
    vm.removeEmptyBranch();
    assert.equal(vm.branchError, true);
    assert.ok(Object.hasOwn(vm.branchData, "branch"));
});

test("listeners, rematch nodes and provider payloads keep their empty branches in the graphical editor", async () => {
    const f = fixture({
        listeners: [{ name: "in", type: "http", rule: "listener" }],
        proxies: [{ name: "route", type: "rematch", "target-sub-rule": "entry", "target-rematch-name": "unused" }],
        "proxy-providers": {
            local: { type: "inline", payload: [{ name: "another", type: "rematch", "target-sub-rule": "inline" }] }
        },
        "sub-rules": { listener: [], entry: [], inline: [], unused: [] }
    });
    const vm = f.rules();
    await vm.loadData();
    for (const name of ["listener", "entry", "inline"]) {
        vm.branch = name;
        vm.removeEmptyBranch();
        assert.equal(vm.branchError, true, name);
        assert.ok(Object.hasOwn(vm.branchData, name));
    }
    vm.branch = "unused";
    vm.removeEmptyBranch();
    await vm.applyRules();
    assert.deepEqual(f.saved()["sub-rules"], { listener: [], entry: [], inline: [] });
});

test("a rematch target added during editing prevents removal even when the branch list has not changed", () => {
    const { mergeEditedRules } = require("../../main/src/renderer/features/profiles/rule-syntax");
    const config = {
        proxies: [{ name: "p", type: "rematch", "target-sub-rule": "route" }],
        "sub-rules": { route: [] }
    };
    assert.throws(
        () => mergeEditedRules(config, { rules: [], branches: { route: [] } }, { rules: [], branches: {} }),
        /Sub-rules changed/
    );
    assert.deepEqual(config["sub-rules"], { route: [] });
});

test("branch edits preserve a new main policy and concurrent edits to the same rules fail closed", async () => {
    for (const editMain of [false, true]) {
        let source = yaml.stringify({ rules: ["MATCH,DIRECT"], "sub-rules": { local: ["MATCH,DIRECT"] } });
        const f = fixture(
            {},
            {
                profileFiles: {
                    readProfile: async () => source,
                    writeProfile: async (_dir, _name, value) => {
                        source = value;
                    }
                }
            }
        );
        const vm = f.rules();
        await vm.loadData();
        if (!editMain) vm.branch = "local";
        vm.editRule(vm.currentRules[0]);
        vm.inputDone({ type: "MATCH", payload: "", proxy: "REJECT" });
        const changed = yaml.stringify({
            "proxy-groups": [{ name: "new", type: "select", "include-all": true }],
            rules: ["MATCH,new"],
            "sub-rules": { local: ["MATCH,DIRECT"] }
        });
        source = changed;
        await vm.applyRules();
        const result = yaml.parse(source);
        assert.deepEqual(result.rules, ["MATCH,new"]);
        assert.deepEqual(result["sub-rules"].local, [editMain ? "MATCH,DIRECT" : "MATCH,REJECT"]);
        if (editMain) assert.equal(source, changed);
    }
});

test("searching rules and refreshing a provider preserve unsaved edits and handle incomplete regexes", async () => {
    const f = fixture({ rules: ["RULE-SET,local,DIRECT", "MATCH,DIRECT"] });
    const vm = f.rules();
    await vm.loadData();
    vm.inputDone({ type: "DOMAIN", payload: "new.test", proxy: "DIRECT" });
    vm.handleFilterKeywordInput({ target: { value: "new" } });
    await Vue.nextTick();
    assert.equal(vm.memoryData.length, 3);
    assert.equal(vm.listData.length, 1);
    await vm.handleRuleClick({ type: "RULE-SET", payload: "local" });
    assert.equal(vm.memoryData.length, 3);
    vm.handleFilterKeywordInput({ target: { value: "[" } });
    assert.equal(vm.memoryData.length, 3);
});

test("rule files remain editable while the controller is offline", async () => {
    const f = fixture({ rules: ["MATCH,DIRECT"] });
    const vm = f.rules();
    vm.clashApi.getRules = vm.clashApi.getRuleProviders = async () => {
        throw Error("offline");
    };
    await vm.loadData();
    assert.equal(vm.memoryData.length, 1);
});

test("deleting duplicate-looking rules removes the clicked row including its parameters", async () => {
    const f = fixture({ rules: ["IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", "IP-CIDR,10.0.0.0/8,DIRECT"] });
    const vm = f.rules();
    await vm.loadData();
    vm.removeItem(vm.listData[1], 1);
    await vm.applyRules();
    assert.deepEqual(f.saved().rules, ["IP-CIDR,10.0.0.0/8,DIRECT,no-resolve"]);
});

test("group edits preserve provider references and all unexposed group options", async () => {
    const group = { name: "Auto", type: "select", use: ["local"], filter: "JP", lazy: false, tolerance: 100 };
    const f = fixture({ "proxy-groups": [group], rules: ["MATCH,Auto"] });
    const vm = f.instance(f.Profile);
    await vm.loadData();
    vm.handleInputDone(f.append(group, 0).result);
    assert.deepEqual(JSON.parse(JSON.stringify(vm.conf["proxy-groups"][0])), { ...group, use: Array.from(group.use) });
});

test("editing an existing GLOBAL group on legacy Clash does not force a rename", async () => {
    const group = { name: "GLOBAL", type: "select", proxies: ["DIRECT"] };
    const f = fixture({ "proxy-groups": [group] });
    const vm = f.instance(f.Profile);
    vm.$store.state.app.settings.proxyCore = "clash";
    await vm.loadData();
    vm.handleInputDone(f.append(group, 0, { optionChanges: { filter: "local" } }).result);
    assert.equal(vm.conf["proxy-groups"][0].filter, "local");
});

test("all known outbound types open and round-trip without inventing transport or credential defaults", async () => {
    const { proxyTypes } = require("../../main/src/shared/core/clash-core/core-capabilities");
    const { usesEndpoint } = require("../../main/src/renderer/features/profiles/profile-option-fields");
    const f = fixture({});
    for (const type of proxyTypes("mihomo")) {
        const { optionFields } = require("../../main/src/renderer/features/profiles/profile-option-fields");
        assert.equal(
            optionFields(type, false, "mihomo").some((field) => field.name === "smux" && field.kind === "mapping"),
            usesEndpoint(type)
        );
        assert.equal(
            optionFields(type, false, "clash").some((field) => field.name === "smux"),
            false
        );
        const original = {
            name: "old",
            type,
            extension: { preserve: true },
            ...(usesEndpoint(type) ? { server: "localhost", port: 80 } : {})
        };
        const { result } = f.append(original, 1, { proxyName: "new" });
        assert.deepEqual(result?.content, { ...original, name: "new" }, type);
    }
});

test("Mihomo protocol options keep their types after collapsing the advanced controls", async () => {
    const f = fixture({});
    const panel = f.mountEditor(f.Profile.components.AppendProxyView, { type: 1, coreType: "mihomo" });
    assert.ok(panel.vm.ciphers.includes("2022-blake3-aes-256-gcm"));
    await panel.setData({
        proxyName: "test",
        proxyServer: "127.0.0.1",
        proxyPort: "443",
        proxyChipher: "aes-128-gcm",
        proxyPassword: "fixture"
    });
    await panel.get('[name="plugin"]').setValue("v2ray-plugin");
    await panel.get('[name="plugin-opts"]').setValue("mode: websocket\ntls: true");
    await panel.get(".more-options").trigger("click");
    await panel.get('[name="udp-over-tcp-version"]').setValue("2");
    await panel.get(".more-options").trigger("click");
    panel.vm.confirmInput();
    const ss = panel.emitted("inputDone")[0][0].content;
    assert.equal(ss.plugin, "v2ray-plugin");
    assert.deepEqual(ss["plugin-opts"], { mode: "websocket", tls: true });
    assert.equal(ss["udp-over-tcp-version"], 2);
    const cleared = f.append(ss, 1, { optionChanges: { plugin: "" } }).result.content;
    assert.equal(cleared.plugin, undefined);
    assert.equal(cleared["plugin-opts"], undefined);
    await panel.get(".proxy-type-list select").setValue("vless");
    await panel.get(".more-options").trigger("click");
    await panel.get('[name="uuid"]').setValue("00000000-0000-4000-8000-000000000000");
    await panel.get('[name="xudp"]').setValue("false");
    await panel.get('[name="shadow-tls-opts"]').setValue("version: 3");
    panel.vm.confirmInput();
    const vless = panel.emitted("inputDone")[1][0].content;
    assert.equal(vless.xudp, false);
    assert.deepEqual(vless["shadow-tls-opts"], { version: 3 });
    assert.equal(vless.plugin, undefined);
    await panel.setProps({ coreType: "clash" });
    assert.equal(panel.find(".more-options").exists(), false);
    await panel.get(".proxy-type-list select").setValue("ss");
    assert.equal(panel.vm.ciphers.includes("2022-blake3-aes-256-gcm"), false);
    assert.equal(panel.find('[name="plugin-opts"]').exists(), false);
    panel.unmount();
});

test("VMess shows effective values per core and edits only the selected fields across key spellings", () => {
    const f = fixture({});
    const base = {
        name: "test",
        type: "vmess",
        server: "127.0.0.1",
        port: 12345,
        uuid: "00000000-0000-4000-8000-000000000000"
    };
    for (const [coreType, options, alter, cipher] of [
        ["mihomo", {}, 0, "auto"],
        ["mihomo", { alterid: 8, Cipher: "AES-128-GCM" }, 8, "aes-128-gcm"],
        ["mihomo", { "alter-id": 3, cipher: "" }, 3, "auto"],
        ["mihomo", { alterID: 2, alterId: 5, Cipher: "none", cipher: "auto" }, 5, "auto"],
        ["clash", { alterid: 9, Cipher: "none" }, 0, "auto"],
        ["clash", { alterId: 8, cipher: "none" }, 8, "none"]
    ]) {
        const node = { ...base, ...options };
        const panel = f.mountEditor(f.Profile.components.AppendProxyView, {
            type: 1,
            coreType,
            data: { ...node, _index: 0 }
        });
        assert.equal(panel.vm.proxyAlterid, alter);
        assert.equal(panel.vm.proxyChipher, cipher);
        panel.vm.proxyName = "renamed";
        panel.vm.confirmInput();
        assert.deepEqual(panel.emitted("inputDone")[0][0].content, { ...node, name: "renamed" });
        panel.vm.proxyAlterid = "1";
        panel.vm.proxyChipher = "chacha20-poly1305";
        panel.vm.confirmInput();
        assert.deepEqual(panel.emitted("inputDone")[1][0].content, {
            ...base,
            name: "renamed",
            alterId: 1,
            cipher: "chacha20-poly1305"
        });
        panel.unmount();
    }
});

test("changing protocols clears unrelated credentials and transport flags while returning restores the original", async () => {
    const f = fixture({});
    const original = {
        type: "http",
        name: "endpoint",
        server: "127.0.0.1",
        port: 1234,
        username: "fixture",
        password: "test-only",
        tls: true,
        "skip-cert-verify": true,
        headers: { Example: "keep" }
    };
    const panel = f.mountEditor(f.Profile.components.AppendProxyView, {
        type: 1,
        coreType: "mihomo",
        data: { ...original, _index: 0 }
    });
    const select = panel.get(".proxy-type-list select");
    await select.setValue("socks5");
    panel.vm.confirmInput();
    assert.deepEqual(panel.emitted("inputDone")[0][0].content, {
        type: "socks5",
        name: "endpoint",
        server: "127.0.0.1",
        port: 1234
    });
    await select.setValue("vmess");
    assert.equal(panel.vm.proxyChipher, "auto");
    assert.equal(panel.vm.proxyAlterid, 0);
    panel.vm.proxyUuid = "custom-id";
    panel.vm.confirmInput();
    assert.equal(panel.emitted("inputDone")[1][0].content.alterId, 0);
    await select.setValue("http");
    panel.vm.confirmInput();
    assert.deepEqual(panel.emitted("inputDone")[2][0].content, original);
    panel.unmount();
});

test("legacy controls only offer recognized options and preserve modern extensions on a rename", async () => {
    const f = fixture({});
    const original = {
        name: "node",
        type: "vless",
        server: "127.0.0.1",
        port: 1234,
        uuid: "00000000-0000-4000-8000-000000000000",
        "reality-opts": { "short-id": "0011" },
        "xhttp-opts": { path: "/fixture" },
        "dialer-proxy": "upstream"
    };
    const panel = f.mountEditor(f.Profile.components.AppendProxyView, {
        type: 1,
        coreType: "clash",
        data: { ...original, _index: 0 }
    });
    await Vue.nextTick();
    for (const name of ["reality-opts", "xhttp-opts", "dialer-proxy", "encryption", "ech-opts"])
        assert.equal(panel.find(`[name="${name}"]`).exists(), false, name);
    for (const name of ["tls", "network", "interface-name", "routing-mark", "grpc-opts"])
        assert.equal(panel.find(`[name="${name}"]`).exists(), true, name);
    panel.vm.proxyName = "renamed";
    panel.vm.confirmInput();
    assert.deepEqual(panel.emitted("inputDone")[0][0].content, { ...original, name: "renamed" });
    await panel.get('[name="uuid"]').setValue("custom");
    panel.vm.confirmInput();
    assert.match(panel.vm.validationError, /uuid/);
    await panel.get('[name="uuid"]').setValue(original.uuid);
    await panel.get('[name="network"]').setValue("grpc");
    panel.vm.confirmInput();
    assert.match(panel.vm.validationError, /tls/);
    await panel.get('[name="tls"]').setValue("true");
    panel.vm.confirmInput();
    assert.equal(panel.vm.validationError, "");
    await panel.setProps({ coreType: "mihomo" });
    assert.ok(panel.find('[name="reality-opts"]').exists());
    panel.unmount();
});

test("VLESS form edits typed nested transports and credentials without altering unrelated fields", async () => {
    const f = fixture({});
    const panel = f.mountEditor(f.Profile.components.AppendProxyView, { type: 1, coreType: "mihomo" });
    await panel.get(".proxy-type-list select").setValue("vless");
    await panel.setData({ proxyName: "v", proxyServer: "127.0.0.1", proxyPort: "443" });
    await panel.get('[name="uuid"]').setValue("00000000-0000-4000-8000-000000000000");
    await panel.get('[name="servername"]').setValue("edge.example");
    await panel.get('[name="tls"]').setValue("true");
    await panel.get('[name="alpn"]').setValue("h2, http/1.1");
    await panel.get('[name="grpc-opts"]').setValue("[]");
    panel.vm.confirmInput();
    assert.match(panel.vm.validationError, /grpc-opts/);
    assert.equal(panel.emitted("inputDone"), undefined);
    await panel.get('[name="grpc-opts"]').setValue("grpc-service-name: local");
    await panel.get('[name="network"]').setValue("grpc");
    panel.vm.confirmInput();
    assert.deepEqual(panel.emitted("inputDone")[0][0].content, {
        type: "vless",
        name: "v",
        server: "127.0.0.1",
        port: 443,
        uuid: "00000000-0000-4000-8000-000000000000",
        servername: "edge.example",
        tls: true,
        alpn: ["h2", "http/1.1"],
        network: "grpc",
        "grpc-opts": { "grpc-service-name": "local" }
    });
});

test("group options survive edits and distinguish unset from false on the same document", () => {
    const f = fixture({});
    const group = { name: "auto", type: "url-test", proxies: ["a"], "include-all": true, hidden: true };
    const edits = { "include-all": "", "include-all-proxies": "true", hidden: "false", tolerance: "80", use: "a, b" };
    const { result } = f.append(group, 0, { optionChanges: edits });
    assert.deepEqual(result.content, {
        name: "auto",
        type: "url-test",
        proxies: ["a"],
        "include-all-proxies": true,
        hidden: false,
        tolerance: 80,
        use: ["a", "b"]
    });
    assert.deepEqual(group, { name: "auto", type: "url-test", proxies: ["a"], "include-all": true, hidden: true });
    const invalid = f.append(null, 1, {
        proxyName: "wg",
        proxyType: "wireguard",
        optionChanges: { peers: "[{ port: 65536 }]" }
    });
    assert.equal(invalid.result, undefined);
    assert.match(invalid.error, /peers/);
});

test("node edits and removal tolerate provider-only groups and preserve rule flags", async () => {
    const node = { name: "node", type: "socks5", server: "127.0.0.1", port: 1234 };
    const f = fixture({
        proxies: [node],
        "proxy-groups": [{ name: "Auto", type: "select", use: ["local"] }],
        rules: ["IP-CIDR,10.0.0.0/8,node,no-resolve", "AND,((NETWORK,UDP),(DST-PORT,443)),node", "MATCH,Auto"]
    });
    const vm = f.instance(f.Profile);
    await vm.loadData();
    vm.handleInputDone(f.append(node, 1, { proxyName: "renamed" }).result);
    assert.deepEqual(Array.from(vm.conf.rules), [
        "IP-CIDR,10.0.0.0/8,renamed,no-resolve",
        "AND,((NETWORK,UDP),(DST-PORT,443)),renamed",
        "MATCH,Auto"
    ]);
    vm.removeFromProxies({ stopPropagation() {} }, 0);
    assert.deepEqual(Array.from(vm.conf["proxy-groups"][0].use), ["local"]);
});

test("SS plugin and VMess transport options survive unrelated graphical edits", () => {
    const f = fixture({});
    const ss = {
        name: "node",
        type: "ss",
        server: "127.0.0.1",
        port: 1234,
        cipher: "aes-128-gcm",
        password: "fixture",
        plugin: "v2ray-plugin",
        "plugin-opts": { mode: "websocket", tls: true, host: "example.test", path: "/ws" }
    };
    assert.deepEqual(f.append(ss, 1, { proxyName: "renamed" }).result.content, { ...ss, name: "renamed" });
    const ws = {
        name: "node",
        type: "vmess",
        server: "127.0.0.1",
        port: 1234,
        cipher: "auto",
        alterId: 0,
        uuid: "00000000-0000-4000-8000-000000000000",
        network: "ws",
        "ws-opts": { path: "/ws", headers: { Host: "example.test" }, "max-early-data": 1024 }
    };
    assert.deepEqual(f.append(ws).result.content, ws);
    const grpc = { ...ws, network: "grpc", "grpc-opts": { "grpc-service-name": "fixture" } };
    delete grpc["ws-opts"];
    assert.equal(f.append(grpc).result.content.network, "grpc");
});

test("the explicit SS placeholder modes keep an empty password field while other methods still require a value", () => {
    const f = fixture({});
    for (const [coreType, method] of [
        ["mihomo", "none"],
        ["clash", "dummy"]
    ]) {
        const panel = f.mountEditor(f.Profile.components.AppendProxyView, { type: 1, coreType });
        Object.assign(panel.vm, {
            proxyName: "fixture",
            proxyServer: "127.0.0.1",
            proxyPort: "1234",
            proxyType: "ss",
            proxyChipher: "aes-128-gcm",
            proxyPassword: ""
        });
        panel.vm.confirmInput();
        assert.equal(panel.emitted("inputDone"), undefined);
        assert.match(panel.vm.validationError, /password/);
        panel.vm.proxyChipher = method;
        panel.vm.confirmInput();
        assert.equal(panel.vm.validationError, "");
        assert.equal(panel.emitted("inputDone")[0][0].content.password, "");
        assert.equal(panel.emitted("inputDone")[0][0].content.cipher, method);
        const edit = f.mountEditor(f.Profile.components.AppendProxyView, {
            type: 1,
            coreType,
            data: { ...panel.emitted("inputDone")[0][0].content, _index: 0 }
        });
        edit.vm.proxyChipher = "aes-128-gcm";
        edit.vm.confirmInput();
        assert.equal(edit.emitted("inputDone"), undefined);
        assert.match(edit.vm.validationError, /password/);
        edit.unmount();
        panel.unmount();
    }
});

test("clearing HTTP and SOCKS credentials removes only the edited fields", () => {
    const f = fixture({});
    for (const type of ["http", "socks5"]) {
        const original = {
            name: "node",
            type,
            server: "127.0.0.1",
            port: 1234,
            username: "fixture",
            password: "fixture"
        };
        const cleared = f.append(original, 1, { proxyUsername: "", proxyPassword: "" }).result.content;
        assert.equal("username" in cleared, false);
        assert.equal("password" in cleared, false);
        const partial = f.append(original, 1, { proxyPassword: "" }).result.content;
        assert.equal(partial.username, "fixture");
        assert.equal("password" in partial, false);
    }
});

test("graphical port validation rejects invalid values without closing or emitting a node", () => {
    const f = fixture({});
    for (const proxyPort of ["", "0", "65536", "1234.5", "not-a-port"]) {
        const { result, error } = f.append(null, 1, { proxyName: "new-node", proxyPort });
        assert.equal(result, undefined, proxyPort);
        assert.equal(error, labels.invalidPort());
    }
});

test("new outbound forms validate required settings and port ranges without blocking untouched extensions", () => {
    const f = fixture({});
    const append = (proxyType, optionChanges = {}, proxyPort = "443") =>
        f.append(null, 1, { proxyName: "unit", proxyType, proxyServer: "127.0.0.1", proxyPort, optionChanges });
    for (const [type, field, options] of [
        ["ss", "cipher"],
        ["anytls", "password"],
        ["vmess", "uuid"],
        ["vless", "uuid"],
        ["ssh", "username"],
        ["trojan", "password"],
        ["snell", "psk"],
        ["openvpn", "ca"],
        ["rematch", "target-rematch-name"],
        ["tuic", "token"],
        ["hysteria2", "obfs-password", { obfs: "salamander" }],
        ["hysteria2", "obfs", { obfs: "invalid", "obfs-password": "fixture" }],
        ["mieru", "port-range", { "port-range": "443-445" }],
        ["wireguard", "peers", { "private-key": "fixture", ip: "10.0.0.1", peers: "[{server: localhost,port: 1234}]" }]
    ]) {
        const { error, result } = append(type, options);
        assert.equal(result, undefined, type);
        assert.ok(error.includes(field), type + " " + field);
    }
    for (const ports of ["0", "1-65536", "3-2", "3.5", "443,", "-1", "foo", "80,0-90", "1-3-5"]) {
        const invalid = append("hysteria2", { ports }, "");
        assert.equal(invalid.result, undefined, ports);
        assert.match(invalid.error, /ports/);
    }
    const hy2 = append("hysteria2", { ports: "443,8000-8010/65535", password: "fixture" }, "").result.content;
    assert.equal(append("hysteria2", { obfs: "gecko", "obfs-password": "fixture" }).result.content.obfs, "gecko");
    for (const proxyAlterid of ["-1", "1.5", "unknown"]) {
        assert.match(
            f.append(null, 1, {
                proxyType: "vmess",
                proxyName: "v",
                proxyServer: "127.0.0.1",
                proxyPort: "443",
                proxyUuid: "fixture",
                proxyAlterid
            }).error,
            /alterId/
        );
    }
    assert.equal(hy2.ports, "443,8000-8010/65535");
    assert.ok(!("port" in hy2));
    assert.equal(
        append("mieru", { "port-range": "80-82", username: "fixture", password: "fixture", transport: "TCP" }, "")
            .result.content["port-range"],
        "80-82"
    );
    assert.equal(append("tuic", { token: "fixture" }).result.content.token, "fixture");
    const old = { type: "vless", name: "before", port: 1234, server: "127.0.0.1", uuid: "fixture" };
    assert.match(f.append(old, 1, { optionChanges: { uuid: "" } }).error, /uuid/);
});

test("AnyTLS edits preserve omitted core defaults until a field is explicitly changed", () => {
    const f = fixture({});
    const original = { name: "node", type: "anytls", server: "127.0.0.1", port: 443, password: "fixture" };
    assert.deepEqual(f.append(original, 1, { proxyName: "renamed" }).result.content, { ...original, name: "renamed" });
    const updated = f.append(original, 1, { proxyClientFingerprint: "firefox" }).result.content;
    assert.equal(updated["client-fingerprint"], "firefox");
    assert.equal("alpn" in updated, false);
    assert.equal(
        f.append(null, 1, {
            proxyName: "new-node",
            proxyType: "anytls",
            proxyServer: "127.0.0.1",
            proxyPort: "443",
            proxyPassword: "fixture"
        }).result.content["client-fingerprint"],
        "chrome"
    );
});

test("opening then cancelling a graphical edit never leaks editor indices into the profile", async () => {
    const node = { name: "node", type: "http", server: "127.0.0.1", port: 443 };
    const group = { name: "Auto", type: "select", proxies: ["node"] };
    const f = fixture({ proxies: [node], "proxy-groups": [group], rules: ["MATCH,Auto"] });
    const vm = f.instance(f.Profile);
    await vm.loadData();
    vm.editProxy(vm.conf.proxies[0], 0);
    vm.editGroup(vm.conf["proxy-groups"][0], 0);
    await vm.saveData();
    assert.deepEqual(f.saved(), { proxies: [node], "proxy-groups": [group], rules: ["MATCH,Auto"] });
});

test("renaming preserves rule namespaces, nested rule flags and dialer proxy references", async () => {
    const f = fixture({
        proxies: [{ name: "node", "dialer-proxy": "Auto" }],
        "proxy-groups": [],
        rules: ["SUB-RULE,(NETWORK,UDP),Auto", "DOMAIN-REGEX,^[(]$,Auto"],
        "sub-rules": { Auto: ["IP-CIDR,10.0.0.0/8,Auto,no-resolve"] }
    });
    const vm = f.instance(f.Profile);
    await vm.loadData();
    vm.renameGroup("Auto", "Renamed");
    vm.renameRule("Auto", "Renamed");
    assert.equal(vm.conf.proxies[0]["dialer-proxy"], "Renamed");
    assert.equal(vm.conf.rules[0], "SUB-RULE,(NETWORK,UDP),Auto");
    assert.equal(vm.conf.rules[1], "DOMAIN-REGEX,^[(]$,Renamed");
    assert.equal(vm.conf["sub-rules"].Auto[0], "IP-CIDR,10.0.0.0/8,Renamed,no-resolve");
});

test("valid profiles with omitted optional lists accept new nodes and groups", async () => {
    const f = fixture({ rules: ["MATCH,DIRECT"] });
    const vm = f.instance(f.Profile);
    await vm.loadData();
    vm.handleInputDone({ type: 1, index: -1, content: { name: "node", type: "http", server: "127.0.0.1", port: 443 } });
    vm.handleInputDone({ type: 0, index: -1, content: { name: "Auto", type: "select", proxies: ["node"] } });
    assert.equal(vm.conf.proxies.length, 1);
    assert.equal(vm.conf["proxy-groups"].length, 1);
});

test("empty YAML sections stay editable while malformed list entries remain protected", async () => {
    const f = fixture({
        proxies: null,
        "proxy-groups": null,
        rules: null,
        "sub-rules": { branch: null },
        listeners: null,
        tunnels: null,
        "rule-providers": null
    });
    const vm = f.instance(f.Profile);
    await vm.loadData();
    assert.equal(vm.loadFailed, false);
    vm.handleInputDone({
        type: 0,
        index: -1,
        content: { name: "Route", type: "select", proxies: null, "include-all": true }
    });
    await vm.saveData();
    const rules = f.rules();
    await rules.loadData();
    assert.equal(rules.loadFailed, false);
    rules.inputDone({ type: "MATCH", payload: "", proxy: "Route" });
    await rules.applyRules();
    assert.deepEqual(f.saved().rules, ["MATCH,Route"]);
    assert.equal(f.saved()["proxy-groups"][0]["include-all"], true);
    assert.deepEqual(rules.branchData.branch, []);
    assert.equal(f.saved()["sub-rules"].branch, null, "an untouched empty branch keeps its original spelling");
});

test("malformed or unreadable rule files cannot be overwritten with an empty list", async () => {
    const f = fixture({ rules: "invalid-shape" });
    const vm = f.rules();
    await vm.loadData();
    assert.equal(await vm.applyRules(), false);
    assert.equal(f.saved().rules, "invalid-shape");
});

test("invalid WebSocket headers keep the modal open instead of deleting saved headers", () => {
    const f = fixture({});
    const original = { name: "node", type: "vmess", server: "127.0.0.1", port: 443, network: "ws" };
    for (const proxyWsHeaders of ["{", "[]", "null"]) {
        const { result, error } = f.append(original, 1, { proxyWsHeaders });
        assert.equal(result, undefined);
        assert.equal(error, labels.invalidWebSocketHeaders());
    }
});

test("readable rule markup filters through real input events without changing unsaved rule data", async () => {
    const f = fixture({ rules: ["DOMAIN,example.test,DIRECT", "MATCH,REJECT"] });
    const wrapper = f.mountEditor(f.Rules);
    await wrapper.vm.loadData();
    await wrapper.get(".filter-view input").setValue("example");
    assert.equal(wrapper.findAll(".log-list .log-item").length, 1);
    assert.equal(wrapper.vm.memoryData.length, 2);
    await wrapper.get(".filter-view input").setValue("");
    assert.equal(wrapper.findAll(".log-list .log-item").length, 2);
});

test("graphical editor saves cannot cross into a replacement profile while its read is pending or failed", async () => {
    const { flushPromises } = require("@vue/test-utils");
    for (const kind of ["Profile", "Rules"]) {
        let rejectReplacement;
        const writes = [];
        const source = yaml.stringify({ rules: ["MATCH,DIRECT"] });
        const f = fixture(
            {},
            {
                profileFiles: {
                    readProfile: (_folder, name) =>
                        name === "replacement.yml"
                            ? new Promise((_resolve, reject) => {
                                  rejectReplacement = reject;
                              })
                            : Promise.resolve(source),
                    writeProfile: async (...args) => {
                        writes.push(args);
                    }
                }
            }
        );
        const wrapper = f.mountEditor(f[kind]);
        await wrapper.vm.loadData();
        const save = () => (kind === "Profile" ? wrapper.vm.saveData() : wrapper.vm.applyRules());
        await wrapper.setProps({ profileName: "replacement.yml" });
        assert.equal(wrapper.vm.loading, true);
        await save();
        assert.deepEqual(writes, []);
        rejectReplacement(Error("replacement unavailable"));
        await flushPromises();
        assert.equal(wrapper.vm.loadFailed, true);
        assert.equal(wrapper.vm.loading, false);
        await save();
        assert.deepEqual(writes, [], "the prior file's document cannot be saved using the replacement filename");
        wrapper.unmount();
    }
});

test("overlapping reads publish only the latest document, loading state and failure state", async () => {
    const { flushPromises } = require("@vue/test-utils");
    for (const kind of ["Profile", "Rules"]) {
        const reads = [];
        const f = fixture(
            {},
            {
                profileFiles: {
                    readProfile: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
                    writeProfile: async () => {}
                }
            }
        );
        const wrapper = f.mountEditor(f[kind]);
        const newer = wrapper.vm.loadData();
        reads[1].resolve(yaml.stringify({ rules: ["MATCH,DIRECT"] }));
        await newer;
        reads[0].reject(Error("obsolete failed read"));
        await flushPromises();
        assert.equal(wrapper.vm.loadFailed, false);
        assert.equal(wrapper.vm.loading, false);
        const old = wrapper.vm.loadData(),
            pending = wrapper.vm.loadData();
        reads[2].resolve(yaml.stringify({ rules: ["MATCH,REJECT"] }));
        await old;
        assert.equal(wrapper.vm.loading, true, "an obsolete successful read cannot finish the latest pending read");
        reads[3].resolve(yaml.stringify({ rules: ["MATCH,DIRECT"] }));
        await pending;
        assert.equal(wrapper.vm.loadFailed, false);
        assert.equal(wrapper.vm.loading, false);
        wrapper.unmount();
    }
});

test("pending editor saves are latched and native completion cannot close a retired editor", async () => {
    const { flushPromises } = require("@vue/test-utils");
    for (const kind of ["Profile", "Rules"]) {
        let finish;
        const writes = [];
        const f = fixture(
            { rules: ["MATCH,DIRECT"] },
            {
                profileFiles: {
                    readProfile: async () => yaml.stringify({ rules: ["MATCH,DIRECT"] }),
                    writeProfile: (...args) =>
                        new Promise((resolve) => {
                            writes.push(args);
                            finish = resolve;
                        })
                }
            }
        );
        const wrapper = f.mountEditor(f[kind]);
        await wrapper.vm.loadData();
        const save = () => (kind === "Profile" ? wrapper.vm.saveData() : wrapper.vm.applyRules());
        const pending = save();
        assert.equal(wrapper.vm.saving, true);
        assert.equal(await save(), false);
        await flushPromises();
        assert.equal(writes.length, 1);
        wrapper.unmount();
        finish();
        await pending;
        assert.equal(wrapper.emitted("done"), undefined);
        assert.equal(wrapper.emitted("error"), undefined);
    }
});
