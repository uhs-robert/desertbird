// The registers `+` and `*` of vim editing in a compose window, against other programs on the session's clipboard: `clipboard_owner.py` offers text and HTML at once, and `wl-paste` reads what a yank wrote. `field_vim_clipboard` replies in HTML compose (`main`, and `remote` with a count of what a picture on the clipboard asks of a web server), and `field_vim_clipboard_txt` in plain text.

import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { compose_tab, sleep } from "../predicates.mjs";
import { draft_view, html_shape } from "./_field_vim_draft.mjs";
import { IMAGE, PNG, count_requests, open_reply, rich_helpers, start_of, times } from "./field_vim_body.mjs";

export const areas = ["compose"];

const ESCAPE = ["-k", "Escape"];
const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const CTRL_V = ["-M", "ctrl", "v", "-m", "ctrl"];
const LINKED = '<a href="https://example.org/a">link</a>';
const ROWS = "<p>abcdef</p><p>two</p>";

// A program offers plain text under three names, and Gecko asks for the first that it knows.
const offered = (text, html) => ({ ...(text !== null && { "text/plain;charset=utf-8": text, UTF8_STRING: text, "text/plain": text }), ...(html && { "text/html": html }) });
const decoded = (read) => Buffer.from(read.split("\n").at(-1), "base64").toString("utf8");
const starts_with = (html, ...lines) => JSON.stringify(html_shape(html).text.slice(0, lines.length)) === JSON.stringify(lines);

// [name, text, html, keys, the first lines after them, what the markup holds, whether the text alone is kept]
const PUTS = [
  ["one line goes in at the cursor, formatted", "a link b", `a ${LINKED} <b>b</b>`, 'gg0"+P', ["a link babcdef", "two"], [LINKED, /<b>b<\/b>/]],
  ["several lines with no break at the end go below the cursor, formatted", "one link\n\ntwo bold", `<p>one ${LINKED}</p><p>two <b>bold</b></p>`, 'gg0l"+p', ["abcdef", "one link", "two bold", "two"], [LINKED, /<b>bold<\/b>/]],
  ['"*p is the same', "one link\n\ntwo bold", `<p>one ${LINKED}</p><p>two <b>bold</b></p>`, 'gg0l"*p', ["abcdef", "one link", "two bold", "two"], [LINKED, /<b>bold<\/b>/]],
  ["P puts several lines above", "one link\ntwo", `<p>one ${LINKED}</p><p>two</p>`, 'gg0"+P', ["one link", "two", "abcdef"], [LINKED]],
  ["a count puts three copies", "link", LINKED, 'gg03"+P', ["linklinklinkabcdef", "two"], [LINKED]],
  ["a visual put reads the typed register", "link", LINKED, 'yyggviw"+p', ["link", "two"], [LINKED]],
  ["a list without marks in its text stays a list", "one\ntwo\n", "<ul><li>one</li><li>two</li></ul>", 'gg"+p', ["abcdef", "one", "two", "two"], [/<li>one<\/li>/]],
  ["a list with marks in its text goes in as text", "• one\n• two\n", "<ul><li>one</li><li>two</li></ul>", 'gg"+p', ["abcdef", "• one", "• two", "two"], [], true],
  ["a picture goes in as text", "a  b", `a ${IMAGE} b`, 'gg0"+P', ["a babcdef", "two"], [], true],
  ["text with no markup goes in as text", "plain\nlines", null, 'gg"+p', ["abcdef", "plain", "lines", "two"], []],
];

async function start(instance, ctx, { first = true, alt_n = false } = {}) {
  const tab = compose_tab((await open_reply(instance, ctx, { first })).state);
  await instance.press(ESCAPE);
  await sleep(500);
  if (alt_n) {
    await instance.press(ALT_N);
    await sleep(500);
  }
  return tab.html;
}

async function run_clipboard(instance, ctx) {
  const { app, kind, check, note, report, close_compose } = ctx;
  const { type_all, html_now, html_becomes, show_rows } = rich_helpers(instance, ctx);
  const { clipboard } = instance;
  const shoot = async (name, line) => report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_${name}`), name, line });
  const clean = await start(instance, ctx);

  for (const [name, text, html, keys, lines, marks, is_text_only] of PUTS) {
    const before = await show_rows(clean, ROWS);
    await clipboard.offer(offered(text, html));
    await type_all(keys);
    // No put of these leaves an empty line of its own.
    const is_right = (now) => starts_with(now, ...lines) && !start_of(now).split("moz-cite-prefix")[0].includes("<p><br></p>") && marks.every((mark) => now.search(mark) >= 0);
    const after = await html_becomes("take the put", is_right);
    check(app, kind, `${name} (${keys})`, is_right(after) && (!is_text_only || !/<li>|<img/.test(after.slice(0, after.indexOf("two</p>")))), start_of(after).slice(0, 400));
    if (is_text_only) await shoot(`text_only_${marks.length}_${text.length}`, "a put that could not keep its formatting: the status bar says that only the text was kept");
    await type_all("u");
    const restored = await html_becomes("come back", (now) => now === before);
    check(app, kind, `${name}: one u restores the body exactly`, restored === before, start_of(restored).slice(0, 300));
  }

  // Nothing to put.
  for (const [name, contents] of [["only an image", { "image/png": Buffer.from(PNG, "base64") }], ["only HTML", { "text/html": "<p>markup</p>" }]]) {
    const before = await show_rows(clean, ROWS);
    await clipboard.offer(contents);
    await type_all('gg"+p');
    await sleep(600);
    check(app, kind, `a clipboard with ${name} changes nothing`, (await html_now()) === before);
    await shoot(`empty_${name.slice(-5).trim()}`, `"+p with ${name} on the clipboard: the status bar says that there is no text`);
  }

  // Yanks, as another program reads them.
  let before = await show_rows(clean, `<p>see ${LINKED} now</p><p>a <b>bold</b> b</p><p>tail</p>`);
  await type_all('gg"+2yy');
  await sleep(500);
  const text = decoded(clipboard.read("text/plain"));
  const html = decoded(clipboard.read("text/html"));
  check(app, kind, '"+2yy: another program reads the text, and the link and the bold in the HTML', text === "see link now\na bold b\n" && html.includes(LINKED) && /<b>bold<\/b>/.test(html), JSON.stringify({ text, html }));
  await type_all('"+p');
  const put_back = await html_becomes("take the two rows", (now) => times(now, /<a href/g) === 2 && times(now, /<b>bold/g) === 2);
  check(app, kind, "the yank put back brings both rows with their formatting", starts_with(put_back, "see link now", "see link now", "a bold b", "a bold b", "tail") && times(put_back, /<a href/g) === 2, start_of(put_back).slice(0, 400));
  await type_all("u");
  await html_becomes("come back", (now) => now === before);
  await type_all('ggjw"+diw');
  await sleep(500);
  check(app, kind, '"+diw: another program reads the deleted word', decoded(clipboard.read("text/plain")) === "bold");
  await type_all("u");
  await html_becomes("come back", (now) => now === before);
  await clipboard.offer(offered("from outside"));
  await type_all("ggyyjddp");
  await sleep(500);
  check(app, kind, "plain y, d and p leave the clipboard of the other program alone", decoded(clipboard.read("text/plain")) === "from outside");

  // Keys typed in one go while a slow program holds the clipboard.
  for (const [name, html_of_put, delay_ms] of [["text", null, 300], ["a link", LINKED, 300], ["a link, slower", LINKED, 700]]) {
    for (let round = 0; round < 3; round++) {
      const began = Date.now();
      before = await show_rows(clean, ROWS);
      await type_all("gg0");
      const sent = await clipboard.offer(offered("link", html_of_put), { delay_ms });
      await instance.press(['"+Plxx']);
      const after = await html_becomes("take the put and the two x", (now) => starts_with(now, "linkcdef", "two"));
      if (!round) note(app, kind, `formats asked for (${name}, ${delay_ms} ms)`, `${sent().join(", ")} in ${Date.now() - began} ms`);
      // The caret rests on the k of the put, and l moves it to the a of the line.
      check(app, kind, `keys typed while ${name} comes after ${delay_ms} ms run after the put (${round + 1})`, starts_with(after, "linkcdef", "two") && (!html_of_put || after.includes(LINKED)), `${start_of(after).slice(0, 200)} | asked for ${sent().join(", ")}`);
    }
  }
  // The second put is a held key itself, and the keys after it wait for that one too.
  await show_rows(clean, ROWS);
  await type_all("gg0");
  await clipboard.offer(offered("link", LINKED), { delay_ms: 300 });
  await instance.press(['"+P0"+Plxx']);
  const twice = await html_becomes("take both puts and the two x", (now) => starts_with(now, "linknkabcdef", "two"));
  check(app, kind, "two puts and the keys after them, typed in one go, run in order", starts_with(twice, "linknkabcdef", "two"), start_of(twice).slice(0, 300));
  await show_rows(clean, ROWS);
  await type_all("gg0");
  await clipboard.offer(offered("link", LINKED), { delay_ms: 5000 });
  const asked_at = Date.now();
  await instance.press(['"+Px']);
  const gave_up = await html_becomes("take the x", (now) => starts_with(now, "bcdef", "two"));
  note(app, kind, "until the key ran after a program that answers in 5 s, with the time of reading the state", `${Date.now() - asked_at} ms`);
  await shoot("no_answer", "a put from a program that does not answer: the status bar says that there is no text");
  // The answer comes long after, and must not land.
  await sleep(5000);
  const later = await html_now();
  check(app, kind, "a program that does not answer in time puts nothing, also later, and the key after the put runs", starts_with(gave_up, "bcdef", "two") && later === gave_up, start_of(later).slice(0, 200));

  // The focus leaves the subject during the read: neither field takes the put or the key typed before the move.
  await show_rows(clean, ROWS);
  await instance.press(["g"]);
  await instance.press(["s"]);
  await sleep(700);
  await instance.press(ESCAPE);
  await sleep(500);
  const subject = compose_tab(await instance.ask("state")).subject;
  await clipboard.offer(offered("link", LINKED), { delay_ms: 800 });
  await instance.press(['"+PD', "-k", "Tab", "-k", "Tab"]);
  await sleep(3000);
  const moved = compose_tab(await instance.ask("state"));
  check(app, kind, "a focus that moves during the read: the put and the key after it edit neither field", moved.subject === subject && starts_with(moved.html, "abcdef", "two"), `${moved.subject} | ${start_of(moved.html).slice(0, 200)}`);

  // The subject takes the text alone and gives it.
  await instance.press(["g"]);
  await instance.press(["s"]);
  await sleep(700);
  await instance.press(ESCAPE);
  await sleep(500);
  await clipboard.offer(offered("link ", `${LINKED} `));
  await type_all('0"+P');
  await sleep(700);
  const in_subject = compose_tab(await instance.ask("state")).subject;
  check(app, kind, "the subject takes the text of a link", in_subject === `link ${subject}`, in_subject);
  await type_all('0"+yw');
  await sleep(500);
  const from_subject = clipboard.read("text/plain");
  check(app, kind, "the subject gives plain text", decoded(from_subject) === "link " && !from_subject.includes("text/html"), from_subject);

  // The window closes while a slow program holds the clipboard, and a second window takes the next put.
  await clipboard.offer(offered("link", LINKED), { delay_ms: 800 });
  await instance.press(['"+P']);
  await close_compose(instance);
  await sleep(2500);
  check(app, kind, "the app survived a window that closed during the read", instance.exited() === null);
  const second = await start(instance, ctx, { first: false });
  await show_rows(second, `<p>see ${LINKED} now</p>`);
  await type_all('gg"+yy');
  await sleep(400);
  await close_compose(instance);
  const third = await start(instance, ctx, { first: false });
  await show_rows(third, "<p>other</p>");
  await type_all('gg"+p');
  const carried = await html_becomes("take the put", (now) => starts_with(now, "other", "see link now"));
  check(app, kind, "a yank of one window goes into a second one, after the first closed, with the link", starts_with(carried, "other", "see link now") && carried.includes(LINKED), start_of(carried).slice(0, 300));
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

// What a picture on the clipboard asks of its server, in a window that blocks remote images and in one where an ordinary paste has let them in.
async function run_clipboard_remote(instance, ctx) {
  const { app, kind, check, close_compose } = ctx;
  const { type_all, html_becomes, show_rows } = rich_helpers(instance, ctx);
  const server = await count_requests();
  try {
    const url = `${server.url}/track.png`;
    const clean = await start(instance, ctx);
    for (const when of ["before", "after"]) {
      if (when === "after") {
        await show_rows(clean, ROWS);
        await instance.clipboard.offer(offered("pasted", "<b>pasted</b>"));
        await instance.press(CTRL_V);
        await html_becomes("take the paste", (now) => now.includes("pasted"));
      }
      for (const [name, text, html] of [
        ["an image", "pic  end link", `<p>pic <img src="${url}?img-${when}"> end ${LINKED}</p>`],
        ["an image on two lines", "pic\nend link", `<p>pic <img src="${url}?two-${when}"></p><p>end ${LINKED}</p>`],
        ["a background", "pic end", `<p style="background-image: url(${url}?style-${when})">pic end</p>`],
        ["a table background", "pic end", `<table background="${url}?table-${when}"><tbody><tr><td>pic end</td></tr></tbody></table>`],
      ]) {
        const before = await show_rows(clean, ROWS);
        const asked = server.requests();
        await instance.clipboard.offer(offered(text, html));
        await type_all('gg"+p');
        const after = await html_becomes("take the text", (now) => now !== before);
        await type_all("A zz");
        await instance.press(ESCAPE);
        await draft_view(instance, false);
        await sleep(700);
        check(app, kind, `${name}, ${when} an ordinary paste: the put and the save ask for nothing and keep the text`, server.requests() === asked && !after.includes("track.png") && html_shape(after).text.join(" ").includes("pic"), `${server.requests() - asked} requests | ${start_of(after).slice(0, 300)}`);
        await type_all("uu");
        const restored = await html_becomes("come back", (now) => now === before);
        check(app, kind, `${name}, ${when} an ordinary paste: u takes the put out and asks for nothing`, restored === before && server.requests() === asked, `${server.requests() - asked} requests | ${start_of(restored).slice(0, 300)}`);
      }
    }
    // An ordinary paste of the same picture does ask, so the counter counts.
    await show_rows(clean, ROWS);
    const asked = server.requests();
    await instance.clipboard.offer(offered("pic", `<p>pic <img src="${url}?control"></p>`));
    await instance.press(CTRL_V);
    for (let waited = 0; server.requests() === asked && waited < 5000; waited += 100) await sleep(100);
    check(app, kind, "an ordinary paste of the picture asks for it", server.requests() > asked);
    await close_compose(instance);
  } finally {
    server.close();
  }
  check(app, kind, "the app survived", instance.exited() === null);
}

async function run_clipboard_plain(instance, ctx) {
  const { app, kind, check, close_compose, wait_for_state } = ctx;
  const { type_all } = rich_helpers(instance, ctx);
  await start(instance, ctx, { alt_n: true });
  const body_now = async () => compose_tab(await instance.ask("state")).body.replace(/\r/g, "");
  const body_becomes = async (until) => (await wait_for_state(instance, { what: "the body to change", until: (state) => until((compose_tab(state)?.body ?? "").replace(/\r/g, "")), timeout_ms: 6000, soft: true }), body_now());
  const before = await body_now();
  await instance.clipboard.offer(offered("one link\ntwo", `<p>one ${LINKED}</p><p>two</p>`));
  await type_all('gg"+P');
  const after = await body_becomes((body) => body.startsWith("one link\ntwo\n"));
  check(app, kind, "a plain-text message takes the lines as text", after === `one link\ntwo\n${before}`, JSON.stringify(after.slice(0, 200)));
  await type_all("u");
  check(app, kind, "one u restores it", (await body_becomes((body) => body === before)) === before);
  await type_all('gg"+yy');
  await sleep(500);
  const read = instance.clipboard.read("text/plain");
  check(app, kind, "another program reads the yanked line, and no HTML is offered", decoded(read) === `${before.split("\n")[0]}\n` && !read.includes("text/html"), read);
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

const html_piece = { kind: "field_vim_clipboard", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S };
export const pieces = [
  { ...html_piece, section: "main", run: run_clipboard },
  { ...html_piece, section: "remote", run: run_clipboard_remote },
  { kind: "field_vim_clipboard_txt", section: "main", profile_kind: "field_vim_body_txt", deadline_s: LONG_PIECE_DEADLINE_S, run: run_clipboard_plain },
];
