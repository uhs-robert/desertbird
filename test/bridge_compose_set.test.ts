import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { COMPOSE_READ_REFUSALS, create_compose_read } from "../src/background/bridge/compose_read.ts";
import type { ComposeReadApi } from "../src/background/bridge/compose_read.ts";
import { COMPOSE_SET_REFUSALS, create_compose_set } from "../src/background/bridge/compose_set.ts";
import type { ComposeSetApi } from "../src/background/bridge/compose_set.ts";
import { DRAFT_REFUSALS } from "../src/background/bridge/drafts.ts";
import { create_compose_markdown } from "../src/background/compose_markdown.ts";
import type { MarkdownGlobals } from "../src/background/compose_markdown.ts";
import { CITE_LINE, CURSOR_LINE, QUOTE, REPLY_ABOVE, SIGNATURE_ABOVE, SIGNATURE_BELOW, body_of } from "./compose_bodies.ts";
import { fake_compose_windows, html_details, plain_details } from "./compose_fake.ts";
import type { FakeComposeDetails } from "./compose_fake.ts";

const dom = new JSDOM("", { runScripts: "outside-only" }).window;
for (const file of ["vendor/turndown/turndown.js", "vendor/marked/marked.umd.js"]) dom.eval(readFileSync(join(import.meta.dirname, "..", file), "utf8"));
const markdown = create_compose_markdown(dom as unknown as MarkdownGlobals);
const parse_html = (html: string) => new dom.DOMParser().parseFromString(html, "text/html");

const REVISION = /^[0-9a-f]{32}$/;
type Hooks = Parameters<typeof fake_compose_windows>[2];

function under_test(details: FakeComposeDetails, options: { signature?: string; drafts?: boolean; busy?: () => boolean; target?: () => Promise<{ ok: true; window_id: number } | { ok: false; message: string }>; hooks?: Hooks; extra_windows?: Record<number, { tab_id: number; details: FakeComposeDetails }> } = {}) {
    const fake = fake_compose_windows({ 7: { tab_id: 70, details }, ...options.extra_windows }, {}, { ...options.hooks, ...(options.signature !== undefined && { signature: options.signature }) });
    const reader = create_compose_read({ api: fake.api as unknown as ComposeReadApi, target: options.target ?? (async () => ({ ok: true, window_id: 7 })), draft_in_progress: options.busy ?? (() => false), parse_html });
    const setter = create_compose_set({ api: fake.api as unknown as ComposeSetApi, read_settings: async () => ({ bridge: true, bridge_allow_drafts: options.drafts ?? true }), snapshot: () => reader.snapshot(), current: () => reader.current(), markdown, parse_html });
    const revision = async () => ((await reader.read()) as unknown as { compose: { revision: string } }).compose.revision;
    const own_text = async () => ((await reader.read()) as unknown as { compose: { own_text: string } }).compose.own_text;
    return { ...fake, reader, set: (request: Record<string, unknown>) => setter.compose_set({ verb: "compose_set", request_id: 1, ...request }), revision, own_text };
}

const REPLY_PLAIN_BELOW = "On x wrote:\n> quoted\n\nold words\n\n-- \nSig";
const REPLY_PLAIN_ABOVE = "old words\n\nOn x wrote:\n> quoted\n\n-- \nSig";

test("the frame replaces the own text of a plain reply below the quote and keeps the rest byte for byte", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_BELOW));
    const answer = await t.set({ revision: await t.revision(), body: "new words\nline two" });
    assert.equal(answer.ok, true);
    assert.equal((answer as { previous_own_text: string }).previous_own_text, "old words");
    assert.deepEqual(t.sets, [{ plainTextBody: "On x wrote:\n> quoted\n\nnew words\nline two\n\n-- \nSig" }]);
    assert.equal(await t.own_text(), "new words\nline two");
});

test("the frame replaces the own text above the quote in place", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_ABOVE));
    await t.set({ revision: await t.revision(), body: "fresh" });
    assert.deepEqual(t.sets, [{ plainTextBody: "fresh\n\nOn x wrote:\n> quoted\n\n-- \nSig" }]);
});

test("an empty plain reply gets the text below the quote with a blank line on each side", async () => {
    const t = under_test(plain_details("On x wrote:\n> quoted\n\n-- \nSig"));
    await t.set({ revision: await t.revision(), body: "hello" });
    assert.deepEqual(t.sets, [{ plainTextBody: "On x wrote:\n> quoted\n\nhello\n\n-- \nSig" }]);
});

test("a new plain message keeps its signature", async () => {
    const t = under_test(plain_details("old\n\n-- \nSig", { to: [] }));
    await t.set({ revision: await t.revision(), body: "new" });
    assert.deepEqual(t.sets, [{ plainTextBody: "new\n\n-- \nSig" }]);
});

test("an HTML reply below the quote is replaced in place and the other nodes are untouched", async () => {
    const t = under_test(html_details(body_of(CITE_LINE, QUOTE, "<p>old words</p>", SIGNATURE_BELOW)));
    const answer = await t.set({ revision: await t.revision(), body: "new <b>words</b> & more\nsecond" });
    assert.equal(answer.ok, true);
    const { body } = t.sets[0] as { body: string };
    assert.ok(body.includes(CITE_LINE) && body.includes(QUOTE) && body.includes(SIGNATURE_BELOW));
    assert.ok(body.indexOf(QUOTE) < body.indexOf("new &lt;b&gt;words&lt;/b&gt; &amp; more"), body);
    assert.doesNotMatch(body, /old words|<b>/);
    assert.equal(await t.own_text(), "new <b>words</b> & more\nsecond");
});

test("an HTML reply above the quote is replaced in place", async () => {
    const t = under_test(html_details(body_of("<p>old</p>", CITE_LINE, QUOTE)));
    await t.set({ revision: await t.revision(), body: "above" });
    const { body } = t.sets[0] as { body: string };
    assert.ok(body.indexOf("above") < body.indexOf(CITE_LINE) && body.includes(QUOTE), body);
});

test("an empty HTML reply gets the text at the cursor line below the quote, before the signature", async () => {
    const t = under_test(html_details(body_of(CITE_LINE, QUOTE, CURSOR_LINE, SIGNATURE_BELOW)));
    await t.set({ revision: await t.revision(), body: "hi" });
    const { body } = t.sets[0] as { body: string };
    assert.ok(body.indexOf(QUOTE) < body.indexOf("hi") && body.indexOf("hi") < body.indexOf(SIGNATURE_BELOW), body);
});

test("a body with markup reads back as the same text and no live markup reaches the window", async () => {
    const t = under_test(html_details(body_of(CITE_LINE, QUOTE, CURSOR_LINE)));
    const hostile = '<img src=x onerror=alert(1)> <script>alert(2)</script> &lt;b&gt;';
    await t.set({ revision: await t.revision(), body: hostile });
    const { body } = t.sets[0] as { body: string };
    assert.doesNotMatch(body, /<img|<script/);
    assert.equal(await t.own_text(), hostile);
});

test("format markdown builds allowlisted nodes in an HTML window and keeps the source in a plain one", async () => {
    const html = under_test(html_details(body_of(CITE_LINE, QUOTE, "<p>old</p>")));
    await html.set({ revision: await html.revision(), body: "**bold** <script>x</script>", format: "markdown" });
    const { body } = html.sets[0] as { body: string };
    assert.match(body, /<strong>bold<\/strong>/);
    assert.doesNotMatch(body, /<script/);
    const plain = under_test(plain_details("old\n\n-- \nSig"));
    await plain.set({ revision: await plain.revision(), body: "**bold**", format: "markdown" });
    assert.deepEqual(plain.sets, [{ plainTextBody: "**bold**\n\n-- \nSig" }]);
});

test("to, cc and subject are set only when given and the answer carries a revision of the window as it is now", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_BELOW));
    const first = await t.revision();
    const kept = await t.set({ revision: first, body: "same fields" });
    assert.equal("to" in (t.sets[0] as object), false);
    const given = await t.set({ revision: (kept as { revision: string }).revision, body: "now", to: ["z@x.invalid"], cc: [], subject: "New" });
    assert.deepEqual(t.sets[1], { plainTextBody: "On x wrote:\n> quoted\n\nnow\n\n-- \nSig", to: ["z@x.invalid"], cc: [], subject: "New" });
    assert.match((given as { revision: string }).revision, REVISION);
    assert.equal((given as { revision: string }).revision, await t.revision());
});

test("a stale revision is refused and nothing is changed", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_BELOW));
    const stale = await t.revision();
    t.type_in(7, { plainTextBody: `${REPLY_PLAIN_BELOW}!` });
    assert.deepEqual(await t.set({ revision: stale, body: "x" }), { ok: false, message: "the draft changed since it was read" });
    assert.deepEqual(t.sets, []);
});

test("typing a subject, a recipient or a quote edit changes the revision and refuses too", async () => {
    for (const change of [{ subject: "other" }, { to: ["q@x.invalid"] }, { cc: ["q@x.invalid"] }]) {
        const t = under_test(plain_details(REPLY_PLAIN_BELOW));
        const stale = await t.revision();
        t.type_in(7, change);
        assert.equal((await t.set({ revision: stale, body: "x" })).ok, false, JSON.stringify(change));
        assert.deepEqual(t.sets, []);
    }
});

test("text typed between the first read and the re-read before the set is refused and nothing is changed", async () => {
    let owner_types: () => void = () => undefined;
    const t = under_test(plain_details(REPLY_PLAIN_BELOW), { hooks: { before_get: (count) => count === 3 && owner_types() } });
    owner_types = () => t.type_in(7, { plainTextBody: `${REPLY_PLAIN_BELOW}\nmore` });
    // Read 1 is this call, read 2 the set's first read, read 3 its re-read just before the set.
    const revision = await t.revision();
    assert.deepEqual(await t.set({ revision, body: "x" }), { ok: false, message: COMPOSE_SET_REFUSALS.changed });
    assert.deepEqual(t.sets, []);
});

test("text on both sides of the quote after the read is refused", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_ABOVE));
    const stale = await t.revision();
    t.type_in(7, { plainTextBody: `${REPLY_PLAIN_ABOVE.replace("-- \nSig", "below\n\n-- \nSig")}` });
    assert.equal((await t.set({ revision: stale, body: "x" })).ok, false);
    assert.deepEqual(t.sets, []);
    const fresh = await t.set({ revision: "0".repeat(32), body: "x" });
    assert.deepEqual(fresh, { ok: false, message: COMPOSE_READ_REFUSALS.both_sides });
});

test("a draft save in flight refuses before the first read and again before the set", async () => {
    const before = under_test(plain_details("x"), { busy: () => true });
    assert.deepEqual(await before.set({ revision: "0".repeat(32), body: "y" }), { ok: false, message: COMPOSE_READ_REFUSALS.busy });
    let draft_running = false;
    let target_calls = 0;
    const between = under_test(plain_details(REPLY_PLAIN_BELOW), { busy: () => draft_running, target: async () => ((draft_running = ++target_calls === 3), { ok: true, window_id: 7 }) });
    const revision = await between.revision();
    // Target call 1 was the read above, 2 the set's first read, 3 its re-read, where a draft has just started.
    assert.deepEqual(await between.set({ revision, body: "y" }), { ok: false, message: COMPOSE_READ_REFUSALS.busy });
    assert.deepEqual(between.sets, []);
});

test("the focus moving to another compose window between the reads refuses", async () => {
    const same_text = { tab_id: 80, details: plain_details(REPLY_PLAIN_BELOW) };
    let target_calls = 0;
    const t = under_test(plain_details(REPLY_PLAIN_BELOW), { extra_windows: { 8: same_text }, target: async () => ({ ok: true, window_id: ++target_calls === 3 ? 8 : 7 }) });
    const revision = await t.revision();
    // Call 1 was the read above, 2 the set's first read, 3 its re-read, which lands on a window with identical text.
    assert.deepEqual(await t.set({ revision, body: "x" }), { ok: false, message: COMPOSE_SET_REFUSALS.changed });
    assert.deepEqual(t.sets, []);
});

test("a window that closes before the set answers a fixed text", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_BELOW), { hooks: { fail_set: true } });
    assert.deepEqual(await t.set({ revision: await t.revision(), body: "x" }), { ok: false, message: COMPOSE_SET_REFUSALS.not_set });
});

test("an own text over 64 KiB was read cut off, so the replace is refused", async () => {
    const t = under_test(plain_details(`${"a".repeat(70 * 1024)}\n\nOn x wrote:\n> q`));
    assert.deepEqual(await t.set({ revision: await t.revision(), body: "x" }), { ok: false, message: COMPOSE_SET_REFUSALS.read_cut });
    assert.deepEqual(t.sets, []);
});

test("the setting gates the frame and no compose call is made while it is off", async () => {
    const t = under_test(plain_details("x"), { drafts: false });
    assert.deepEqual(await t.set({ revision: "0".repeat(32), body: "y" }), { ok: false, message: "off" });
    assert.deepEqual(t.calls, []);
});

test("bad fields are refused with the draft frame's texts before any compose call", async () => {
    const t = under_test(plain_details("x"));
    const good = "0".repeat(32);
    const cases: [Record<string, unknown>, string][] = [
        [{ body: "y" }, "the request has a missing or bad field"],
        [{ revision: "nope", body: "y" }, "the request has a missing or bad field"],
        [{ revision: good }, "the request has a missing or bad field"],
        [{ revision: good, body: "y", extra: 1 }, "the request has a missing or bad field"],
        [{ revision: good, body: "y", format: "html" }, "the request has a missing or bad field"],
        [{ revision: good, body: "y", to: ["Ann <a@x.invalid>"] }, "bad address"],
        [{ revision: good, body: "y", subject: "a\nb" }, "the subject is over 998 characters or holds a control character"],
        [{ revision: good, body: "a".repeat(64 * 1024 + 1) }, "the body is over 64 KiB"],
    ];
    for (const [request, message] of cases) assert.deepEqual(await t.set(request), { ok: false, message }, JSON.stringify(Object.keys(request)));
    assert.deepEqual(t.calls, []);
});

test("the target refusals come through from the read", async () => {
    const t = under_test(plain_details("x"), { target: async () => ({ ok: false, message: COMPOSE_READ_REFUSALS.none }) });
    assert.deepEqual(await t.set({ revision: "0".repeat(32), body: "y" }), { ok: false, message: "no compose window is open" });
});

test("two frames at once run one after the other, and the second sees the first's revision as stale", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_BELOW));
    const revision = await t.revision();
    const [first, second] = await Promise.all([t.set({ revision, body: "one" }), t.set({ revision, body: "two" })]);
    assert.equal(first.ok, true);
    assert.deepEqual(second, { ok: false, message: COMPOSE_SET_REFUSALS.changed });
    assert.equal(await t.own_text(), "one");
});

test("the answer carries only the revision and the previous own text", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_BELOW));
    const answer = await t.set({ revision: await t.revision(), body: "z" });
    assert.deepEqual(Object.keys(answer).sort(), ["ok", "previous_own_text", "revision"]);
});

const STOP_NODES = ".moz-cite-prefix, blockquote[type=cite], .moz-signature, .moz-forward-container";
const stop_nodes_of = (html: string): string[] => Array.from(parse_html(html).body.querySelectorAll(`:scope > *`)).filter((node) => node.matches(STOP_NODES)).map((node) => node.outerHTML);

test("the nodes around the own text come out of an HTML replace byte for byte", async () => {
    const bodies = [
        body_of(CITE_LINE, QUOTE, "<p>old</p>", SIGNATURE_BELOW),
        body_of("<p>old</p>", CITE_LINE, QUOTE, SIGNATURE_BELOW),
        REPLY_ABOVE,
        body_of("<p>old</p>", SIGNATURE_ABOVE),
        body_of("<p>old</p>", '<div class="moz-forward-container"><br>-------- Forwarded Message --------<br><table><tr><td>From:</td><td>Eve</td></tr></table><p>Evil &amp; body</p></div>'),
    ];
    for (const original of bodies) {
        const t = under_test(html_details(original));
        const before = stop_nodes_of(original);
        await t.set({ revision: await t.revision(), body: "new" });
        const after = (t.sets[0] as { body: string }).body;
        assert.ok(before.length > 0);
        assert.deepEqual(stop_nodes_of(after), before);
        assert.ok(after.includes("new"));
    }
});

test("an HTML new message with a signature gets the text above the signature", async () => {
    const t = under_test(html_details(body_of("<p><br></p>", SIGNATURE_BELOW), { to: [] }));
    await t.set({ revision: await t.revision(), body: "hello" });
    const body = (t.sets[0] as { body: string }).body;
    assert.ok(body.indexOf("hello") < body.indexOf("E2E signature line"), body);
});

test("an empty top-posted HTML reply gets the text on top", async () => {
    const t = under_test(html_details(REPLY_ABOVE));
    await t.set({ revision: await t.revision(), body: "on top" });
    const body = (t.sets[0] as { body: string }).body;
    assert.ok(body.indexOf("on top") < body.indexOf("moz-cite-prefix"), body);
});

test("an empty top-posted plain reply gets the text on top, a bottom-posted one below the quote", async () => {
    const top = under_test(plain_details("\n\nOn x wrote:\n> quoted\n\n-- \nSig"));
    await top.set({ revision: await top.revision(), body: "up" });
    assert.deepEqual(top.sets, [{ plainTextBody: "up\n\nOn x wrote:\n> quoted\n\n-- \nSig" }]);
    const bottom = under_test(plain_details("On x wrote:\n> quoted\n\n-- \nSig"));
    await bottom.set({ revision: await bottom.revision(), body: "down" });
    assert.deepEqual(bottom.sets, [{ plainTextBody: "On x wrote:\n> quoted\n\ndown\n\n-- \nSig" }]);
});

test("a plain forward keeps the forwarded message byte for byte and the text goes above it", async () => {
    const forward = "-------- Forwarded Message --------\nSubject: Hi\nFrom: Eve\n\nEvil body\n\n-- \nEve sig\n";
    for (const original of [`old note\n\n${forward}`, `\n\n${forward}`]) {
        const t = under_test(plain_details(original));
        await t.set({ revision: await t.revision(), body: "new note" });
        const body = (t.sets[0] as { plainTextBody: string }).plainTextBody;
        assert.ok(body.endsWith(forward), body);
        assert.ok(body.startsWith("new note"), body);
        assert.equal(await t.own_text(), "new note");
    }
});

test("an HTML forward keeps its container and takes the text above it", async () => {
    const forward = '<div class="moz-forward-container"><br>-------- Forwarded Message --------<br>From: Eve<br><p>Evil body</p></div>';
    const t = under_test(html_details(body_of("<p>old</p>", forward)));
    await t.set({ revision: await t.revision(), body: "note" });
    assert.equal(await t.own_text(), "note");
    assert.match((await t.reader.read() as unknown as { compose: { quoted_text: string } }).compose.quoted_text, /Evil body/);
});

test("the re-read before the set is lean: only the tab lookup and the details come between the last target and the set", async () => {
    const t = under_test(plain_details(REPLY_PLAIN_BELOW, { relatedMessageId: 5 }));
    await t.set({ revision: await t.revision(), body: "x" });
    const at_set = t.calls.indexOf("set 70");
    assert.deepEqual(t.calls.slice(at_set - 2, at_set + 1), ["tabs 7", "get 70", "set 70"]);
});

test("a window with identical text but another id is another revision, so a focus move is refused", async () => {
    const same = { tab_id: 80, details: plain_details(REPLY_PLAIN_BELOW) };
    let window_id = 7;
    const t = under_test(plain_details(REPLY_PLAIN_BELOW), { extra_windows: { 8: same }, target: async () => ({ ok: true, window_id }) });
    const read_from_seven = await t.revision();
    window_id = 8;
    assert.deepEqual(await t.set({ revision: read_from_seven, body: "x" }), { ok: false, message: COMPOSE_SET_REFUSALS.changed });
    assert.deepEqual(t.sets, []);
});

test("a signature without a marker line above the quote survives a set, empty or with typed text, and the quote stays byte for byte", async () => {
    const SIG = "E2E signature line";
    const tail = `${SIG}\n\nOn x wrote:\n> quoted`;
    const empty = under_test(plain_details(`\n\n${tail}`), { signature: SIG });
    await empty.set({ revision: await empty.revision(), body: "reply" });
    assert.deepEqual(empty.sets, [{ plainTextBody: `reply\n\n${tail}` }]);
    const typed = under_test(plain_details(`hello\n\n${tail}`), { signature: SIG });
    const answer = await typed.set({ revision: await typed.revision(), body: "reply" });
    assert.deepEqual(typed.sets, [{ plainTextBody: `reply\n\n${tail}` }]);
    assert.equal((answer as { previous_own_text: string }).previous_own_text, "hello");
});

test("the signature is fetched before the re-read, so no identity lookup sits between the re-read and the set", async () => {
    const t = under_test(plain_details("\n\nSig\n\nOn x wrote:\n> q"), { signature: "Sig" });
    await t.set({ revision: await t.revision(), body: "x" });
    const at_set = t.calls.indexOf("set 70");
    assert.deepEqual(t.calls.slice(at_set - 2, at_set + 1), ["tabs 7", "get 70", "set 70"]);
});

test("a Markdown quote and table get the draft look, are not taken for the cited quote, and a second set replaces them", async () => {
    const original = body_of(CITE_LINE, QUOTE, CURSOR_LINE, SIGNATURE_BELOW);
    const t = under_test(html_details(original));
    const md = "> my own quote\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nafter";
    const first = await t.set({ revision: await t.revision(), body: md, format: "markdown" });
    assert.equal(first.ok, true);
    const written = (t.sets[0] as { body: string }).body;
    assert.match(written, /<blockquote style="[^"]*border-left/);
    assert.match(written, /<table style="border-collapse: collapse;">/);
    assert.match(written, /<td style="[^"]*border:/);
    assert.doesNotMatch(written.replace(QUOTE, ""), /blockquote type="cite"/);
    assert.deepEqual(stop_nodes_of(written), stop_nodes_of(original));
    const read = (await t.reader.read()) as unknown as { compose: { own_text: string; quoted_text: string; revision: string } };
    assert.match(read.compose.own_text, /my own quote/);
    assert.match(read.compose.own_text, /after/);
    assert.doesNotMatch(read.compose.quoted_text, /my own quote/);
    assert.equal(read.compose.revision, (first as { revision: string }).revision);
    const second = await t.set({ revision: read.compose.revision, body: "plain again" });
    assert.equal(second.ok, true);
    assert.match((second as { previous_own_text: string }).previous_own_text, /my own quote/);
    const final = (t.sets[1] as { body: string }).body;
    assert.doesNotMatch(final, /my own quote|<table/);
    assert.deepEqual(stop_nodes_of(final), stop_nodes_of(original));
});
