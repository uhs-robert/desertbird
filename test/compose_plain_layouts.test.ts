import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { create_compose_read } from "../src/background/bridge/compose_read.ts";
import type { ComposeReadApi } from "../src/background/bridge/compose_read.ts";
import { create_compose_set } from "../src/background/bridge/compose_set.ts";
import type { ComposeSetApi } from "../src/background/bridge/compose_set.ts";
import { split_plain_text } from "../src/background/compose_plain_split.ts";
import { fake_compose_windows, plain_details } from "./compose_fake.ts";

// Every plain-text layout the identity settings can produce, with the owner's text empty, one line and several lines, checked against the body each one is built from.

const dom = new JSDOM("").window;
const NEW_TEXT = "NEW TEXT";

const QUOTE =
  "On 12/31/25 19:43, Fixture Sender wrote:\n> Body of inbox-s2.\n> Second line of inbox-s2.";
const FORWARD =
  "-------- Forwarded Message --------\nSubject: Single 2\nFrom: Fixture Sender <single2@fixture.invalid>\n\nBody of inbox-s2.\nSecond line of inbox-s2.";
const FORWARD_WITH_SIGNATURE = `${FORWARD}\n\n-- \nSender signature`;
const ORIGINAL =
  "-----Original Message-----\nFrom: Fixture Sender\n\nBody of inbox-s2.";

const SIGNATURES: Record<string, { text: string; marker: boolean }> = {
  none: { text: "", marker: false },
  single: { text: "Sig", marker: true },
  multi_line: { text: "Ann Example\nWork Inc.", marker: true },
  holds_marker_line: { text: "Ann Example\n-- \nWork Inc.", marker: true },
};
const OWN_TEXTS = {
  empty: "",
  one_line: "typed line",
  several_lines: "first\n\nsecond\nthird",
};

interface Layout {
  name: string;
  signature: string;
  body: string;
  /** The text before and after the owner's text, as the body holds them. Null when the own text is empty and the gap decides. */
  prefix: string;
  suffix: string;
  own: string;
}

function layouts(): Layout[] {
  const out: Layout[] = [];
  for (const [sig_name, sig] of Object.entries(SIGNATURES)) {
    for (const [own_name, own] of Object.entries(OWN_TEXTS)) {
      // `-- ` marked signature: always written with its marker line. Marker-less: only above the quote or the forward.
      const marked = sig.text === "" ? "" : `-- \n${sig.text}`;
      const marker_less = sig.text;
      const add = (
        name: string,
        prefix: string,
        suffix: string,
        signature = sig.text,
      ) =>
        out.push({
          name: `${name} / sig ${sig_name} / own ${own_name}`,
          signature,
          body: `${prefix}${own}${suffix}`,
          prefix,
          suffix,
          own,
        });
      const tail = (block: string) => (block === "" ? "" : `\n\n${block}`);
      // A new message: text, then the signature.
      add("new message, signature below", "", tail(marked));
      // A reply below the quote, signature below.
      add("reply below, signature below", `${QUOTE}\n\n`, tail(marked));
      // A reply on top, signature below the quote.
      add(
        "reply on top, signature below the quote",
        "",
        `\n\n${QUOTE}${tail(marked)}`,
      );
      // A reply on top with the signature above the quote, as Thunderbird writes it with and without a marker.
      if (sig.text !== "") {
        add(
          "reply on top, marker-less signature above the quote",
          "",
          `\n\n${marker_less}\n\n${QUOTE}`,
        );
        add(
          "reply on top, marked signature above the quote",
          "",
          `\n\n${marked}\n\n${QUOTE}`,
        );
      }
      // Forwards: text above the forwarded message, signature below the text (marked or marker-less) or at the end.
      for (const [kind, forwarded] of [
        ["inline forward", FORWARD],
        ["forward with a signature of its own", FORWARD_WITH_SIGNATURE],
        ["Original Message", ORIGINAL],
      ] as const) {
        add(`${kind}, no signature position`, "", `\n\n${forwarded}`);
        if (sig.text !== "") {
          add(
            `${kind}, marker-less signature above it`,
            "",
            `\n\n${marker_less}\n\n${forwarded}`,
          );
          add(
            `${kind}, marked signature above it`,
            "",
            `\n\n${marked}\n\n${forwarded}`,
          );
          add(
            `${kind}, signature at the end`,
            "",
            `\n\n${forwarded}\n\n${marked}`,
          );
        }
      }
    }
  }
  return out;
}

function under_test(layout: Layout) {
  const fake = fake_compose_windows(
    { 7: { tab_id: 70, details: plain_details(layout.body) } },
    {},
    { signature: layout.signature },
  );
  const reader = create_compose_read({
    api: fake.api as unknown as ComposeReadApi,
    target: async () => ({ ok: true, window_id: 7 }),
    draft_in_progress: () => false,
    parse_html: (html) =>
      new dom.DOMParser().parseFromString(html, "text/html"),
  });
  const setter = create_compose_set({
    api: fake.api as unknown as ComposeSetApi,
    read_settings: async () => ({ bridge: true, bridge_allow_drafts: true }),
    snapshot: () => reader.snapshot(),
    current: () => reader.current(),
    markdown: { nodes_of: () => [] },
    parse_html: (html) =>
      new dom.DOMParser().parseFromString(html, "text/html"),
  });
  return { fake, reader, setter };
}

const squeezed = (text: string): string => text.replace(/\s+/g, " ").trim();

test("every plain layout splits into exactly the owner's text and the rest, and a set leaves the rest byte for byte", async () => {
  const all = layouts();
  assert.ok(all.length > 150);
  const failures: string[] = [];
  for (const layout of all) {
    try {
      const split = split_plain_text(layout.body, layout.signature);
      assert.ok(split !== undefined, layout.name);
      assert.equal(
        split.before + split.own + split.after,
        layout.body,
        `${layout.name}: the parts add up`,
      );
      assert.equal(split.own, layout.own, `${layout.name}: own text`);

      const { fake, reader, setter } = under_test(layout);
      const read = (await reader.read()) as unknown as {
        compose: { own_text: string; revision: string };
      };
      assert.equal(
        read.compose.own_text,
        layout.own,
        `${layout.name}: own_text of the read`,
      );
      const answer = await setter.compose_set({
        verb: "compose_set",
        request_id: 1,
        revision: read.compose.revision,
        body: NEW_TEXT,
      });
      assert.equal(
        answer.ok,
        true,
        `${layout.name}: ${JSON.stringify(answer)}`,
      );
      const written = (fake.sets[0] as { plainTextBody: string }).plainTextBody;
      if (layout.own !== "")
        assert.equal(
          written,
          `${layout.prefix}${NEW_TEXT}${layout.suffix}`,
          `${layout.name}: outside the own text`,
        );
      else {
        // Nothing was written: the text lands at the cursor line and every other line stays, in order.
        assert.equal(
          squeezed(written.replace(NEW_TEXT, "")),
          squeezed(layout.body),
          `${layout.name}: nothing outside the cursor line changed`,
        );
        assert.ok(written.includes(NEW_TEXT));
      }
      const after = (await reader.read()) as unknown as {
        compose: { own_text: string };
      };
      assert.equal(
        after.compose.own_text,
        NEW_TEXT,
        `${layout.name}: own_text after the set`,
      );
    } catch (error) {
      failures.push(
        (error as Error).message.split("\n").slice(0, 4).join(" | "),
      );
    }
  }
  assert.deepEqual(failures, []);
});
