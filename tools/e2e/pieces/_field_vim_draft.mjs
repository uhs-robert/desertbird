// Shared by the pieces that save a draft (field vim, compose editor, quick reply): the saved draft of a compose window set against what the editor showed. The draft is the MIME text that `save_draft_raw` returns, and both sides are cut down to the lines and the elements a reader sees (blanks and the source's line wrapping are not content).

const decode_entities = (text) => text.replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const squeeze = (line) => line.replace(/\s+/g, " ").trim();

/** The lines, the counts of the elements that matter and the link targets of an HTML text. An image reads as `[IMG]`. */
export function html_shape(html) {
  const body = (html ?? "").replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "").replace(/<pre[\s\S]*?<\/pre>/gi, (pre) => pre.replace(/\r?\n/g, "<br>")).replace(/\r?\n/g, " ");
  const count = (pattern) => (body.match(pattern) ?? []).length;
  const counts = { ul: count(/<ul\b/gi), li: count(/<li\b/gi), a: count(/<a\b/gi), img: count(/<img\b/gi), blockquote: count(/<blockquote\b/gi) };
  const hrefs = [...body.matchAll(/<a\b[^>]*href="([^"]*)"/gi)].map((found) => found[1]);
  const text = decode_entities(body.replace(/<img\b[^>]*>/gi, "[IMG]").replace(/<(br|\/?(?:p|div|li|ul|ol|blockquote|h\d|pre|table|tr|td|tbody))\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, "")).split("\n").map(squeeze).filter(Boolean);
  return { text, counts, hrefs };
}

const plain_lines = (text) => (text ?? "").replace(/\r/g, "").split("\n").map(squeeze).filter(Boolean).map((line) => line.replace(/^(>\s*)+/, (quote) => quote.replace(/\s/g, "")));

function decode_part(headers, body) {
  const encoding = /^content-transfer-encoding:\s*(\S+)/im.exec(headers)?.[1]?.toLowerCase();
  if (encoding === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (encoding !== "quoted-printable") return body;
  const joined = body.replace(/=\r?\n/g, "");
  const bytes = [];
  for (let at = 0; at < joined.length; at++) {
    if (joined[at] === "=" && /^[0-9A-Fa-f]{2}$/.test(joined.slice(at + 1, at + 3))) {
      bytes.push(parseInt(joined.slice(at + 1, at + 3), 16));
      at += 2;
    } else bytes.push(...Buffer.from(joined[at], "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** The leaf parts of a raw message: their content type and, for a text part, its decoded text. */
export function mime_parts(raw) {
  const split = raw.search(/\r?\n\r?\n/);
  const headers = raw.slice(0, split);
  const body = raw.slice(split).replace(/^\r?\n\r?\n/, "");
  const type = /^content-type:\s*([^;\s]+)/im.exec(headers)?.[1]?.toLowerCase() ?? "text/plain";
  const boundary = /boundary="?([^";\s]+)"?/i.exec(headers.replace(/\r?\n\s+/g, " "))?.[1];
  if (type.startsWith("multipart/") && boundary) return body.split(`--${boundary}`).slice(1).filter((piece) => !piece.startsWith("--")).flatMap((piece) => mime_parts(piece.replace(/^\r?\n/, "")));
  return [{ type, text: type.startsWith("text/") ? decode_part(headers, body) : null }];
}

/** Saves the open compose window as a draft and answers its raw source. A helper error, such as the compose window not getting the focus back, throws rather than reading as an empty draft. */
export async function save_draft_raw(instance, timeout_ms) {
  const reply = await instance.ask("save_draft_raw", timeout_ms);
  if (reply.error) throw new Error(`save_draft_raw: ${reply.error}`);
  return reply.raw ?? "";
}

/** Saves the open compose window as a draft and reads the part that carries the body. */
export async function draft_view(instance, is_plain) {
  const raw = await save_draft_raw(instance, 40000);
  const parts = mime_parts(raw);
  return { raw, text: parts.find((part) => part.type === (is_plain ? "text/plain" : "text/html"))?.text ?? "", images: parts.filter((part) => part.type.startsWith("image/")).length };
}

const differences = (left, right) => Array.from({ length: Math.max(left.length, right.length) }, (_, at) => (left[at] === right[at] ? null : `${at}: editor ${JSON.stringify(left[at])} | draft ${JSON.stringify(right[at])}`)).filter(Boolean);

/** Whether the draft equals what the editor showed (`editor` is the compose tab of the state), with the first differences when it does not. An image may sit in the draft as a part of its own. */
export function compare_draft(is_plain, editor, draft) {
  if (is_plain) {
    const [left, right] = [plain_lines(editor.body), plain_lines(draft.text)];
    return { equal: JSON.stringify(left) === JSON.stringify(right), diff: differences(left, right) };
  }
  const [left, right] = [html_shape(editor.html), html_shape(draft.text)];
  const images_equal = left.counts.img === right.counts.img || (draft.images > 0 && right.counts.img === 0);
  const counts_equal = JSON.stringify({ ...left.counts, img: 0 }) === JSON.stringify({ ...right.counts, img: 0 }) && images_equal;
  return { equal: JSON.stringify(left.text) === JSON.stringify(right.text) && counts_equal && JSON.stringify(left.hrefs) === JSON.stringify(right.hrefs), diff: differences(left.text, right.text) };
}
