import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BADGE_SIZE, HINT_SIZE, LABEL_LOOKS, hint_shape, mode_look } from "../src/background/theme/label_looks.ts";
import { LABEL_FONT_FAMILY, LABEL_FONT_PATH } from "../src/shared/label_font.ts";
import { UI_STYLE_NAMES } from "../src/shared/ui_style_names.ts";

const vendored = (look: string): string => readFileSync(new URL(`../vendor/desertfox/ui_styles/${look}/panels.css`, import.meta.url), "utf8");

/** The declarations of the first rule with this exact selector, whitespace folded. */
function rule_declarations(css: string, selector: string): string[] {
    const start = css.indexOf(`${selector} {`);
    assert.notEqual(start, -1, `no rule ${selector}`);
    const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
    return body.split(";").map((declaration) => declaration.replace(/\s+/g, " ").trim()).filter(Boolean);
}

// A theme token with a literal fallback reads as its fallback: the labels draw with literals.
const with_fallback = (declaration: string): string => declaration.replace(/var\(--desertfox-[a-z-]+, ([^()]*)\)/g, "$1");
const NOT_SHAPE = /^(background|color|font):/;
const sorted = (list: readonly string[]) => [...list].sort();

for (const look of UI_STYLE_NAMES) {
    test(`the ${look} label look matches the vendored panels.css`, () => {
        const css = vendored(look);
        const table = LABEL_LOOKS[look];
        const mode = rule_declarations(css, ":where(.desertfox-mode)");
        assert.deepEqual(sorted(mode.filter((declaration) => !NOT_SHAPE.test(declaration)).map(with_fallback)), sorted(table.mode_declarations), "the badge shape");
        const mode_font = mode.find((declaration) => declaration.startsWith("font:"))!;
        assert.ok(mode_font.startsWith(`font: ${table.mode_weight ? `${table.mode_weight} ` : ""}var(--desertfox-font, calc(${BADGE_SIZE} `), `badge weight and size: ${mode_font}`);
        assert.ok(mode_font.includes(table.mode_family), "the badge font stack");
        assert.equal(css.includes(':where(.desertfox-mode)::before { content: "["; }') && css.includes(':where(.desertfox-mode)::after { content: "]"; }'), table.brackets, "the brackets");
        const as_vendored = (declaration: string) => declaration.replaceAll("{fill}", "var(--primary)").replaceAll("{text}", "var(--label-text)");
        const hint = rule_declarations(css, ":where(.desertfox-hint)");
        assert.deepEqual(sorted(hint.filter((declaration) => !NOT_SHAPE.test(declaration)).map(with_fallback)), sorted(table.hint_declarations.map(as_vendored)), "the hint shape");
        assert.ok(hint.includes("background: var(--primary)") && hint.includes("color: var(--label-text)"), "the hint keeps the brand fill and the background letters");
        const hint_font = rule_declarations(css, ":where(.desertfox-hints)").find((declaration) => declaration.startsWith("font:"))!;
        assert.ok(hint_font.startsWith(`font: ${table.hint_weight} calc(${HINT_SIZE.split("/")[0]} `) && hint_font.includes(`/${HINT_SIZE.split("/")[1]} `), `hint weight and size: ${hint_font}`);
        assert.ok(hint_font.includes(table.hint_family), "the hint font stack");
    });
}

test("only Reticle bundles a font, and the face name is in its stacks", () => {
    for (const look of UI_STYLE_NAMES) assert.equal(LABEL_LOOKS[look].mode_family.includes(LABEL_FONT_FAMILY), look === "reticle");
    assert.ok(readFileSync(new URL(`../vendor/desertfox/ui_styles/reticle/fonts/${LABEL_FONT_PATH.split("/").pop()}`, import.meta.url)).length > 0);
});

test("a hint shape is important declarations with the label colors filled in", () => {
    const shape = hint_shape("modern", "#112233", "#ffffff");
    assert.ok(shape.includes("border: 1px solid color-mix(in srgb, #ffffff 30%, #112233) !important;"));
    assert.ok(shape.includes("border-radius: 999px !important;"));
    assert.ok(shape.startsWith("font: 700 12px/1 system-ui"));
    assert.ok(!shape.includes("{fill}") && !shape.replace(/!important;/g, "").includes("!"));
});

test("the mode look is a badge font and shape, a classic font, and brackets for Terminal only", () => {
    assert.equal(mode_look("terminal").bracketed, true);
    assert.equal(mode_look("reticle").bracketed, false);
    assert.match(mode_look("modern").badge, /^font: 600 14px system-ui/);
    assert.match(mode_look("reticle").classic, /font-family: "Share Tech Mono"/);
    assert.ok(!mode_look("reticle").classic.includes("border") && !mode_look("neovim").classic.includes("radius"), "classic text takes the font only");
    assert.match(mode_look("neovim").badge, /border-radius: 6px; padding: 0 8px; margin-inline: 6px;$/);
});
