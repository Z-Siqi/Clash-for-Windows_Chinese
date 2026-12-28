"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildStyles, parseCssStylesheet, serializeCompactCss } = require("../../../scripts/build/build-styles");
const { STYLE_MANIFEST } = require("../../main/src/renderer/styles/manifest");

const root = path.resolve(__dirname, "../../..");
const sourceDir = path.join(root, "app/main/src/renderer/styles");

function temporarySources(context) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-styles-"));
    context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const copiedSources = path.join(temporary, "styles");
    fs.cpSync(sourceDir, copiedSources, { recursive: true });
    return { sourceDir: copiedSources, buildRoot: path.join(temporary, "build") };
}

test("owned sources assemble every ordered rule without changing selector or declaration order", () => {
    const built = buildStyles({ write: false });
    const ordered = STYLE_MANIFEST.flatMap((entry) =>
        parseCssStylesheet(fs.readFileSync(path.join(sourceDir, entry.path), "utf8"), entry.path)
    );
    assert.deepEqual(parseCssStylesheet(built.css), ordered);
    assert.equal(built.fileCount, STYLE_MANIFEST.length);
    assert.equal(built.inputs.length, STYLE_MANIFEST.length + 2);
    assert.equal(
        fs.existsSync(path.join(root, "app/main/dist/electron/styles.css")),
        false,
        "generated CSS must have one maintained source tree"
    );
});

test("generated renderer uses current source CSS, matching hashes and resolvable font URLs", () => {
    const output = path.join(root, "app/build/generated/renderer");
    const css = fs.readFileSync(path.join(output, "styles.css"), "utf8");
    const manifest = JSON.parse(fs.readFileSync(path.join(output, "manifest.json"), "utf8"));
    assert.equal(css, buildStyles({ write: false }).css);
    assert.equal(crypto.createHash("sha256").update(css).digest("hex"), manifest.stylesSha256);
    assert.match(
        fs.readFileSync(path.join(output, "index.html"), "utf8"),
        /href=(?:["'](?:\.\/)?styles\.css["']|(?:\.\/)?styles\.css(?=[\s>]))/
    );
    const fonts = [...css.matchAll(/url\((?:["']?)(\.\/fonts\/[^)"']+)(?:["']?)\)/g)];
    assert.ok(fonts.length > 0);
    for (const match of fonts) {
        const filename = match[1];
        assert.deepEqual(
            fs.readFileSync(path.join(output, filename)),
            fs.readFileSync(path.join(root, "app/main/src/renderer", filename))
        );
    }
});

test("source edits reach an isolated generated build and leave the default output alone", (context) => {
    const options = temporarySources(context);
    const before = buildStyles({ ...options, write: false });
    fs.appendFileSync(path.join(options.sourceDir, "theme/light.css"), "\n:root { --style-regression-probe: 17px; }\n");
    const built = buildStyles({ sourceDir: options.sourceDir, env: { CFW_BUILD_ROOT: options.buildRoot } });
    assert.notEqual(built.sha256, before.sha256);
    assert.match(fs.readFileSync(built.outputPath, "utf8"), /--style-regression-probe:17px/);
    assert.equal(built.outputPath, path.join(options.buildRoot, "generated/renderer/styles.css"));
});

test("manifest rejects missing, orphaned, reordered and unowned styles", (context) => {
    const options = temporarySources(context);
    const orphan = path.join(options.sourceDir, "theme/orphan.css");
    fs.writeFileSync(orphan, ":root { color: red; }");
    assert.throws(() => buildStyles({ ...options, write: false }), /orphan/i);
    fs.unlinkSync(orphan);
    assert.throws(() => buildStyles({ ...options, manifest: [...STYLE_MANIFEST].reverse(), write: false }), /order/);
    assert.throws(
        () =>
            buildStyles({
                ...options,
                manifest: STYLE_MANIFEST.map((entry, index) => (index === 0 ? { ...entry, owner: "" } : entry)),
                write: false
            }),
        /owner/
    );
    fs.unlinkSync(path.join(options.sourceDir, STYLE_MANIFEST[0].path));
    assert.throws(() => buildStyles({ ...options, write: false }), /Missing stylesheets/);
});

test("scope ownership, nested imports and remote assets cannot bypass the build", (context) => {
    const options = temporarySources(context);
    const target = path.join(options.sourceDir, "theme/light.css");
    const original = fs.readFileSync(target, "utf8");
    for (const [probe, pattern] of [
        [".probe[data-v-deadbeef] { color: red; }", /undeclared Vue scope/],
        ['@import "./other.css";', /nested @import/],
        ['.probe { background: url("https://example.invalid/image.png"); }', /external network asset/]
    ]) {
        fs.writeFileSync(target, `${original}\n${probe}\n`);
        assert.throws(() => buildStyles({ ...options, write: false }), pattern);
    }
});

test("CSS serialization preserves strings, whitespace toggles, escapes, duplicate declarations and nested rules", () => {
    const css = String.raw`@font-face { font-family: "A;B"; src: url('./fonts/test.woff2'); }
        :root { --CaseSensitive: ; --casesensitive: blue; display: block; display: flex !important; }
        .escaped\,name, :is(.one, .two) { content: "a;{}/* literal */"; transform: translate(1px, 2px); }
        @media (min-width: 1px) { .child > .leaf { color: red; } }
        @keyframes pulse { from { opacity: 0; } 50%, to { opacity: 1; } }`;
    const nodes = parseCssStylesheet(css);
    const compact = serializeCompactCss(nodes);
    assert.deepEqual(parseCssStylesheet(compact), nodes);
    assert.equal(nodes[1].declarations[0].value, " ");
    assert.equal(nodes[1].declarations[0].property, "--CaseSensitive");
    assert.equal(nodes[1].declarations[2].property, nodes[1].declarations[3].property);
    assert.equal(nodes[2].selectors.length, 2);
    for (const malformed of [".broken { color: red;", '.broken { content: "unclosed; }', "/* unclosed"]) {
        assert.throws(() => parseCssStylesheet(malformed), /unclosed/);
    }
});

test("quoted selectors and declarations close only after an even run of backslashes", () => {
    for (const quote of ["'", '"']) {
        for (const count of [0, 1, 2, 3, 1000, 1001]) {
            const value = quote + "a" + "\\".repeat(count) + quote + (count % 2 ? ";{}" + quote : "");
            const selector = ".tag[title=" + value + "]";
            const [rule] = parseCssStylesheet(selector + "{content:" + value + ";display:block}");
            assert.deepEqual(rule.selectors, [selector]);
            assert.equal(rule.declarations[0].value, value);
            assert.equal(rule.declarations[1].property, "display");
        }
        for (const start of [".tag[title=", ".tag{content:"]) {
            assert.throws(
                () => parseCssStylesheet("\n" + start + quote + "a\\" + quote, "probe.css"),
                /probe\.css:2: unclosed string literal/
            );
        }
    }
});
