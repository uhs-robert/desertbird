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

test("an empty bottom-posted reply has no own text and its cursor goes below the quote", () => {
    const body = `${QUOTE}\n\n${SIGNATURE}`;
    const split = split_plain_text(body)!;
    assert.equal(split.own, "");
    assert.equal(split.before, `${QUOTE}\n`);
});

test("an empty reply that opens with blank lines has its cursor on top", () => {
    const split = split_plain_text(`\n\n${QUOTE}\n\n${SIGNATURE}`)!;
    assert.deepEqual([split.own, split.before], ["", ""]);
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

const FORWARD = "-------- Forwarded Message --------\nSubject: Hi\nFrom: Eve\n\nEvil body\n\n-- \nEve sig\n";

test("a plain forward is never own text, empty or with a note above it", () => {
    const empty = split_plain_text(`\n\n${FORWARD}`)!;
    assert.deepEqual([empty.own, rest_of(empty)], ["", FORWARD.trim()]);
    const noted = split_plain_text(`My note\n\n${FORWARD}`)!;
    assert.deepEqual([noted.own, rest_of(noted)], ["My note", FORWARD.trim()]);
    assert.equal(noted.before + noted.own + noted.after, `My note\n\n${FORWARD}`);
});

test("the owner's signature above a forward stays out of the own text", () => {
    const split = split_plain_text(`My note\n\n-- \nSig\n\n${FORWARD}`)!;
    assert.equal(split.own, "My note");
    assert.match(rest_of(split), /Sig[\s\S]*Evil body/);
});

test("an Original Message header starts third-party text too", () => {
    assert.equal(split_plain_text("mine\n-----Original Message-----\nFrom: Eve\n\nhi")!.own, "mine");
});

test("a signature above the quote leaves the own text above it", () => {
    const split = split_plain_text(`mine\n\n-- \nSig\n\n${QUOTE}`)!;
    assert.deepEqual([split.own, rest_of(split)], ["mine", `-- \nSig\n\n${QUOTE}`]);
});

test("a signature without a marker line directly above the quote or the forward is kept out of the own text", () => {
    const quote = split_plain_text("hello\n\nSig line\n\nOn x wrote:\n> q", "Sig line")!;
    assert.deepEqual([quote.own, quote.before + quote.own + quote.after], ["hello", "hello\n\nSig line\n\nOn x wrote:\n> q"]);
    const forward = split_plain_text("\n\nSig line\n\n-------- Forwarded Message --------\nFrom: Eve", "Sig line")!;
    assert.equal(forward.own, "");
    assert.equal(split_plain_text("Sig line\n\nOn x wrote:\n> q")!.own, "Sig line");
});
