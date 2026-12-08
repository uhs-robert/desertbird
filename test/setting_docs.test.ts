import assert from "node:assert/strict";
import { test } from "node:test";
import { SETTING_DOCS } from "../src/background/config/setting_docs.ts";
import { SETTING_HELP } from "../src/background/config/setting_help.ts";
import { SETTING_KINDS, SETTING_NAMES, expectation_of } from "../src/background/config/settings.ts";

const texts_of = (name: (typeof SETTING_NAMES)[number]) => ({ label: SETTING_HELP[name].label, summary: SETTING_HELP[name].summary, long_text: SETTING_DOCS[name], expectation: expectation_of(name) });

test("every setting has a label, a summary, a long text and an expectation", () => {
    for (const name of SETTING_NAMES) {
        for (const [part, text] of Object.entries(texts_of(name))) {
            assert.ok(text.trim() !== "", `${name} has an empty ${part}`);
            assert.doesNotMatch(text, /\bstub\b/, `${name} still has a stub ${part}`);
        }
    }
});

// DesertBird has no bound-key lookup, so a mark would reach the page as it is.
test("no text holds a {key:name} mark", () => {
    for (const name of SETTING_NAMES) for (const [part, text] of Object.entries(texts_of(name))) assert.doesNotMatch(text, /\{key:/, `${name} ${part}`);
});

// `theme` has 16 choices, too many for a completion row, so its phrase names the Oasis family. A choice that is a number or true or false shows bare, as DesertFox writes `true, false, "analog" or "digital"`.
test("the expectation names every choice and says true or false for a boolean", () => {
    for (const name of SETTING_NAMES) {
        const kind = SETTING_KINDS[name];
        if (kind.kind === "boolean") assert.equal(expectation_of(name), "true or false", name);
        if (kind.kind === "choice" && name !== "theme") for (const choice of kind.choices) assert.ok(expectation_of(name).includes(typeof choice === "string" ? `"${choice}"` : String(choice)), `${name} misses ${choice}`);
        if (kind.kind === "choice_list") for (const choice of kind.choices) assert.ok(expectation_of(name).includes(`"${choice}"`), `${name} misses ${choice}`);
    }
});

// The plain-writing rules a search can catch: no hedging modals, no contractions, no semicolons or dashes between clauses. Code in backticks, such as the `-- NORMAL --` label, is exempt.
test("the texts avoid the words and marks the writing rules ban", () => {
    for (const name of SETTING_NAMES) for (const [part, text] of Object.entries(texts_of(name))) assert.doesNotMatch(text.replace(/`[^`]*`/g, ""), /\b(should|would|may|might|could)\b|n't\b|;|—| -- /i, `${name} ${part}`);
});
