import assert from "node:assert/strict";
import { test } from "node:test";
import { rest_of, split_plain_text } from "../src/background/compose_plain_split.ts";

const QUOTE = "On Tue, Ann wrote:\n> first\n> second";
const SIGNATURE = "-- \nSig";

test("the parts always add up to the body", () => {
    for (const body of ["", "hello", `\n\n${QUOTE}\n\n${SIGNATURE}`, `${QUOTE}\n\nmine\n\n${SIGNATURE}`, `mine\n\n${QUOTE}\n\n${SIGNATURE}`, `${QUOTE}\n`]) {
        const split = split_plain_text(body)!;
        assert.equal(split.before + split.own + split.after, body, JSON.stringify(body));
    }
});

test("text above the quote is the own text", () => {
    const split = split_plain_text(`mine\nmore\n\n${QUOTE}\n\n${SIGNATURE}`)!;
    assert.equal(split.own, "mine\nmore");
    assert.equal(rest_of(split), `${QUOTE}\n\n${SIGNATURE}`);
});

test("text below the quote is the own text", () => {
    const split = split_plain_text(`${QUOTE}\n\nmine\n\n${SIGNATURE}`)!;
    assert.equal(split.own, "mine");
    assert.equal(rest_of(split), `${QUOTE}\n\n${SIGNATURE}`);
});

test("a new message holds its text and its signature", () => {
    const split = split_plain_text(`hello\n\n${SIGNATURE}`)!;
    assert.deepEqual([split.own, rest_of(split)], ["hello", SIGNATURE]);
});

test("an empty reply has no own text and its cursor goes below the quote", () => {
    const body = `\n\n${QUOTE}\n\n${SIGNATURE}`;
    const split = split_plain_text(body)!;
    assert.equal(split.own, "");
    assert.equal(split.before, `\n\n${QUOTE}\n`);
});

test("an empty message with only a signature has no own text", () => {
    const split = split_plain_text(`\n\n${SIGNATURE}`)!;
    assert.deepEqual([split.own, split.before], ["", ""]);
});

test("text on both sides of the quote, or inside it, is refused", () => {
    assert.equal(split_plain_text(`above\n\n${QUOTE}\n\nbelow\n\n${SIGNATURE}`), undefined);
    assert.equal(split_plain_text("> one\nmy answer\n> two"), undefined);
});

test("a line that is not an attribution stays the own text", () => {
    const split = split_plain_text("Hello Ann\n> quoted\n")!;
    assert.equal(split.own, "Hello Ann");
});

test("a signature marker without the trailing space ends the text too", () => {
    assert.equal(split_plain_text("mine\n--\nSig")!.own, "mine");
});
