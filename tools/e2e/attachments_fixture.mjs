// The mail of the `bridge_attachments` profile kind: attachments of each shape the bridge saves or refuses. The piece compares each saved file with the bytes here.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const MIB = 1024 * 1024;
// `MAX_ATTACHMENT_FILE_BYTES` of src/background/bridge/attachment_file.ts, which a .mjs module cannot import.
const FILE_LIMIT_BYTES = 25 * MIB;

// Bytes of every value with no short period, so a cut, a swapped slice or a text conversion on the way changes the file.
function noise(size, seed) {
  const bytes = Buffer.alloc(size);
  let state = seed;
  for (let at = 0; at < size; at++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    bytes[at] = state >>> 16;
  }
  return bytes;
}

const pdf = (size, seed) => Buffer.concat([Buffer.from("%PDF-1.7\n"), noise(size - 9, seed)]);

// Encrypted to a key made for this text and deleted, so no profile can open it.
const PGP_MESSAGE = `-----BEGIN PGP MESSAGE-----

hQEMA1iPFiG3TLtbAQf9Fx2EFMc3xym1PBtfSwgRO6L9BxO0TOZVdeKmWsRqKxvL
78dqRw/wKqJ6h8bI3zoexhXwwSoUUjFNxlOaQX6ohkWvOHAwIfxiwWpXJMu/ivV8
fq6zNHJ1ZRoN4aNjiANBnd+NnNSz8yOQ2Gk2+8m9VNUEyjxQSLhXTZGCGiQhgjKb
Cq1KP4TdneDE9g5ECfUX7ruj826ZYGOkP8D8fEoWwhYT4ys34R9gyD/8nvyfeIgo
5lpd22DA6SIDUphi/brvv7r5c1QoyiqDpIPquY3COEVUuNE7Ysvsy5YEF+2pdbvo
tZNx6ez/ogWGDG/ESqeHI9QtoMisJHHGHnXASvdsrtJXAaoCjQZibNhRUIx3ZSY+
0jiFbg1e0dLjIbPdKxpH9fGg+JvL1G6vqwFy4PAGw7yKO4fB6DcfA1EA+Ix42P+h
GN1ZXdDs5XZrID1QeMjzYRcgLGgx5I5d
=kwJC
-----END PGP MESSAGE-----`;

const build_files = () => ({
  big: pdf(1.5 * MIB + 1, 1),
  inline: pdf(5000, 2),
  // Two bytes or more per character in UTF-8, so a size in characters is smaller than the file.
  text: Buffer.from("Größe;Preis\nklein;10 €\n".repeat(50)),
  hostile: noise(4097, 3),
  whole: pdf(3000, 4),
  // Thunderbird's check without decryption reads about 300 characters of an attachment, so the PGP message starts after them.
  late_pgp: Buffer.from(`${"An ordinary line of notes.\n".repeat(30)}\n${PGP_MESSAGE}\n`),
  at_limit: pdf(FILE_LIMIT_BYTES, 5),
  over_limit: pdf(FILE_LIMIT_BYTES + 1, 6),
});

// Built on the first use: every run imports this module, and only one piece needs its 50 MiB.
let built;
export const attachment_files = () => (built ??= build_files());

const base64_lines = (bytes) => bytes.toString("base64").replace(/.{76}/g, "$&\n").trimEnd();

const attached = (type, disposition, bytes, headers = []) => [`Content-Type: ${type}`, `Content-Disposition: ${disposition}`, "Content-Transfer-Encoding: base64", ...headers, "", base64_lines(bytes)].join("\n");
const text_part = (text) => ["Content-Type: text/plain; charset=UTF-8", "", text].join("\n");
const mixed = (parts) => ['Content-Type: multipart/mixed; boundary="att"', "", ...parts.map((part) => `--att\n${part}`), "--att--"].join("\n");

// "../../.bashrc", a right-to-left mark, "fdp.exe" and shell text, percent-encoded as RFC 2231 has it.
const HOSTILE_NAME = "..%2F..%2F.bashrc%E2%80%AEfdp.exe%20%24%28touch%20x%29";

const messages_with = (files) => ({
  "att-main": mixed([
    text_part("The secret body of att-main."),
    attached('application/pdf; name="price list.pdf"', 'attachment; filename="price list.pdf"', files.big),
    attached('application/pdf; name="inline.pdf"', 'inline; filename="inline.pdf"', files.inline),
    attached('text/csv; charset=UTF-8; name="prices.csv"', 'attachment; filename="prices.csv"', files.text),
    // What Thunderbird leaves in the message when it deletes an attachment.
    ['Content-Type: text/x-moz-deleted; name="Deleted: old.pdf"', "Content-Transfer-Encoding: 8bit", 'Content-Disposition: inline; filename="Deleted: old.pdf"', 'X-Mozilla-Altered: AttachmentDeleted; date="Sun Feb 01 00:00:00 2026"', "", "You deleted an attachment from this message."].join("\n"),
    // And what it leaves when it detaches one to a file.
    ['Content-Type: application/pdf; name="detached.pdf"', 'Content-Disposition: attachment; filename="detached.pdf"', 'X-Mozilla-External-Attachment-URL: file:///nonexistent/detached.pdf', 'X-Mozilla-Altered: AttachmentDetached; date="Sun Feb 01 00:00:00 2026"', "", "You deleted an attachment from this message."].join("\n"),
    ['Content-Type: message/rfc822; name="inner.eml"', 'Content-Disposition: attachment; filename="inner.eml"', "", "From: Inner <inner@fixture.invalid>", "To: Local <local@fixture.invalid>", "Subject: Inner", "Message-ID: <att-inner@fixture.invalid>", "MIME-Version: 1.0", text_part("The secret body of the attached message.")].join("\n"),
  ]),
  "att-hostile": mixed([text_part("Body of att-hostile."), attached("application/octet-stream", `attachment; filename*=UTF-8''${HOSTILE_NAME}`, files.hostile)]),
  "att-encrypted": ['Content-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="enc"', "", "--enc", "Content-Type: application/pgp-encrypted", "", "Version: 1", "--enc", 'Content-Type: application/octet-stream; name="encrypted.asc"', 'Content-Disposition: inline; filename="encrypted.asc"', "", "-----BEGIN PGP MESSAGE-----", "", "hQEMA0000000000000000000", "-----END PGP MESSAGE-----", "--enc--"].join("\n"),
  "att-late-pgp": mixed([text_part("Body of att-late-pgp."), attached('text/plain; charset=UTF-8; name="notes.txt"', 'attachment; filename="notes.txt"', files.late_pgp)]),
  // No multipart: the whole message is the file, as some scanners send it.
  "att-whole": attached('application/pdf; name="scan.pdf"', 'attachment; filename="scan.pdf"', files.whole),
  "att-moved": mixed([text_part("Body of att-moved."), attached('application/pdf; name="moved.pdf"', 'attachment; filename="moved.pdf"', files.inline)]),
  "att-limit": mixed([text_part("Body of att-limit."), attached('application/pdf; name="limit.pdf"', 'attachment; filename="limit.pdf"', files.at_limit)]),
  "att-over": mixed([text_part("Body of att-over."), attached('application/pdf; name="over.pdf"', 'attachment; filename="over.pdf"', files.over_limit)]),
});

export function write_attachments_folder(folder_dir) {
  const text = Object.entries(messages_with(attachment_files())).map(([id, content], index) => {
    const time = new Date(Date.UTC(2026, 1, 1, 0, index)).toUTCString();
    return [`From a${index}@fixture.invalid ${time}`, "X-Mozilla-Status: 0001", "X-Mozilla-Status2: 00000000", `Message-ID: <${id}@fixture.invalid>`, `Date: ${time.replace("GMT", "+0000")}`, `From: Attachments Sender <a${index}@fixture.invalid>`, "To: Local <local@fixture.invalid>", `Subject: ${id}`, "MIME-Version: 1.0", content, ""].join("\n") + "\n";
  });
  writeFileSync(join(folder_dir, "Attachments"), text.join(""));
}
