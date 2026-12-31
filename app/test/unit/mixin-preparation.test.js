"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const yaml = require("../../main/node_modules/yaml");
const { MixinPreparation } = require("../../main/src/renderer/features/mixin/mixin-preparation");
const {
    SettingsStateController
} = require("../../main/src/renderer/features/application-state/settings-state-controller");
const { createSettingsProxy } = require("../../main/src/renderer/features/settings/settings-proxy");
const { DEFAULT_YAML_MIXIN, DEFAULT_CODE_MIXIN } = require("../../main/src/renderer/features/mixin/mixin-runtime");

test("default YAML and JavaScript preparation validates a draft and awaits durable preferences", async () => {
    for (const type of [0, 1]) {
        let entered, release;
        const pending = new Promise((resolve) => {
                entered = resolve;
            }),
            gate = new Promise((resolve) => {
                release = resolve;
            });
        const state = { clashPath: "isolated-home", settings: { mixinType: type, mixinText: "", mixinCode: "" } };
        const writes = [],
            validated = [];
        const controller = new SettingsStateController({
            clone: structuredClone,
            repository: {
                loadAsync: async () => state.settings,
                async saveAsync(_home, value) {
                    writes.push(value);
                    entered();
                    await gate;
                }
            }
        });
        const context = {
            state,
            commit(_name, { obj }) {
                state.settings = obj;
            }
        };
        const settings = createSettingsProxy({
            getSettings: () => state.settings,
            cloneDeep: structuredClone,
            patchSettings: (obj) => controller.run(context, "patch", { obj })
        });
        const preparer = new MixinPreparation({
            yaml,
            validateCode: async (source) => {
                validated.push(source);
            },
            persist: (obj) => controller.run(context, "patch", { obj })
        });
        let completed = false;
        const preparing = preparer.prepare(settings).then(() => {
            completed = true;
        });
        await pending;
        assert.equal(completed, false);
        assert.equal(settings.mixinText, "");
        assert.equal(settings.mixinCode, "");
        assert.equal(
            writes[0][type === 0 ? "mixinText" : "mixinCode"],
            type === 0 ? DEFAULT_YAML_MIXIN : DEFAULT_CODE_MIXIN
        );
        release();
        await preparing;
        assert.equal(
            settings[type === 0 ? "mixinText" : "mixinCode"],
            type === 0 ? DEFAULT_YAML_MIXIN : DEFAULT_CODE_MIXIN
        );
        assert.deepEqual(validated, type === 1 ? [DEFAULT_CODE_MIXIN] : []);
    }
});

test("enabling a large YAML Mixin uses the same bounded alias policy as profile application", async () => {
    const prepare = new MixinPreparation({ yaml, persist: async () => assert.fail("must not rewrite user text") });
    const mixinText = [
        "defaults: &group {type: select, include-all: true}",
        "mixin:",
        "  proxy-groups:",
        ...Array.from({ length: 150 }, (_, i) => "    - {<<: *group, name: g" + i + "}")
    ].join("\n");
    assert.equal((await prepare.prepare({ mixinType: 0, mixinText })).mixinText, mixinText);
    await assert.rejects(
        prepare.prepare({
            mixinType: 0,
            mixinText: mixinText.replace(
                "defaults: &group {type:",
                "base: &base {hidden: true}\ndefaults: &group {<<: *base, type:"
            )
        }),
        /alias count/i
    );
});

test("explicit Mixin text is preserved and invalid or rejected preparation cannot publish defaults", async () => {
    const writes = [];
    const preferences = { mixinType: 0, mixinText: "mixin: {}\n" };
    const preparer = new MixinPreparation({
        yaml,
        validateCode: async () => {},
        persist: async (patch) => writes.push(patch)
    });
    await preparer.prepare(preferences);
    assert.deepEqual(writes, []);
    assert.equal(preferences.mixinText, "mixin: {}\n");
    await assert.rejects(preparer.prepare({ mixinType: 0, mixinText: "dns: {}" }), /mixin.*object/);
    assert.deepEqual(writes, []);
    const missing = { mixinType: 0, mixinText: "" };
    const failing = new MixinPreparation({
        yaml,
        validateCode: async () => {},
        persist: async () => {
            throw Error("synthetic denied settings write");
        }
    });
    await assert.rejects(failing.prepare(missing), /denied settings write/);
    assert.equal(missing.mixinText, "");
});
