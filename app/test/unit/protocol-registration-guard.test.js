"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    readProtocolRegistration,
    assertProtocolRegistrationUnchanged
} = require("../../../scripts/security/protocol-registration-guard");

test("protocol guard reads only both current-user defaults and refuses incomplete observations", () => {
    const rows = [
        { view: "Registry64", keyPresent: true, defaultPresent: true, digest: "first" },
        { view: "Registry32", keyPresent: true, defaultPresent: true, digest: "second" }
    ];
    const before = readProtocolRegistration({
        platform: "win32",
        run(binary, args, options) {
            assert.equal(binary, "powershell.exe");
            assert.equal(options.windowsHide, true);
            const script = args.at(-1);
            assert.match(script, /OpenSubKey\('Software\\Classes\\clash\\shell\\open\\command', \$false\)/);
            assert.match(script, /GetValue\('', \$null/);
            assert.doesNotMatch(script, /SetValue|CreateSubKey|Remove-Item|Set-Item/);
            return { status: 0, stdout: JSON.stringify(rows) };
        }
    });
    assert.equal(assertProtocolRegistrationUnchanged(before, { ...before, rows: structuredClone(rows) }), true);
    const after = { ...before, rows: [{ ...rows[0], digest: "changed" }, rows[1]] };
    assert.throws(() => assertProtocolRegistrationUnchanged(before, after), /changed.*no restoration/);
    assert.throws(
        () => readProtocolRegistration({ platform: "win32", run: () => ({ status: 1 }) }),
        /GUI launch refused/
    );
    assert.throws(
        () => readProtocolRegistration({ platform: "win32", run: () => ({ status: 0, stdout: "[]" }) }),
        /Incomplete/
    );
    assert.deepEqual(readProtocolRegistration({ platform: "linux" }), { platform: "linux", applicable: false });
});
