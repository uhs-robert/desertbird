// The mail of the `bridge_links` profile kind: one message whose HTML points at the local server of the `bridge/links` piece in every way that could load something, with embedded pictures of each shape, and one message with no HTML.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

// A 1x1 PNG. The bytes after its end make each picture a file of its own, and a reader ignores them.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const picture = (name) => Buffer.concat([PNG, Buffer.from(name)]);
export const pictures = { named: picture("named"), no_disposition: picture("no disposition"), no_name: picture("no name") };

const hostile_html = (port) => {
  const at = `http://127.0.0.1:${port}`;
  return `<!DOCTYPE html><html><head><base href="${at}/base/"><meta http-equiv="refresh" content="0;url=${at}/refresh">
<link rel="stylesheet" href="${at}/sheet.css"><link rel="preload" as="image" href="${at}/preload.png"><link rel="preconnect" href="${at}"><link rel="icon" href="${at}/icon.png">
<style>@import url("${at}/import.css"); body { background: url("${at}/style.png"); }</style><script src="${at}/script.js"></script><script>fetch("${at}/fetch"); new Image().src = "${at}/new_image";</script></head>
<body background="${at}/background.png" onload="fetch('${at}/onload')">
<p>Hello from the HTML part.</p>
<a href="${at}/r/quote" ping="${at}/ping">Quote 12.pdf</a>
<a href="https://127.0.0.1:${port}/r/secure"><img src="${at}/preview.png" alt=""></a> <a href="https://127.0.0.1:${port}/r/secure"><b>Plan</b>.docx&#8203;</a>
<a href="https://news.example/unsubscribe?id=7">Unsubscribe</a> <a href="javascript:fetch('${at}/js')">run.pdf</a> <a href="/relative.pdf">relative.pdf</a>
<img src="${at}/logo.png" width="120" height="40"><img src="${at}/pixel.gif" width="1" height="1"><img src="${at}/missing" onerror="fetch('${at}/onerror')"><img srcset="${at}/srcset.png 2x">
<img src="data:image/png;base64,${PNG.toString("base64")}">
<img src="cid:named@fixture.invalid"><img src="cid:no-disposition@fixture.invalid"><img src="cid:no-name@fixture.invalid">
<svg><image href="${at}/svg.png"/></svg><video src="${at}/video.mp4" poster="${at}/poster.png" autoplay></video><audio src="${at}/audio.ogg" autoplay></audio>
<iframe src="${at}/frame"></iframe><object data="${at}/object"></object><embed src="${at}/embed"><input type="image" src="${at}/input.png">
</body></html>`;
};

const embedded = (id, bytes, headers) => [...headers, "Content-Transfer-Encoding: base64", `Content-ID: <${id}@fixture.invalid>`, "", bytes.toString("base64")].join("\n");
const parts = (type, boundary, bodies) => [`Content-Type: ${type}; boundary="${boundary}"`, "", ...bodies.map((body) => `--${boundary}\n${body}`), `--${boundary}--`].join("\n");

const messages_with = (port) => ({
  "links-html": parts("multipart/mixed", "mix", [
    parts("multipart/alternative", "alt", [
      ["Content-Type: text/plain; charset=UTF-8", "", "Hello from the plain part."].join("\n"),
      parts("multipart/related", "rel", [
        ["Content-Type: text/html; charset=UTF-8", "", hostile_html(port)].join("\n"),
        embedded("named", pictures.named, ['Content-Type: image/png; name="named.png"', 'Content-Disposition: inline; filename="named.png"']),
        embedded("no-disposition", pictures.no_disposition, ['Content-Type: image/png; name="no disposition.png"']),
        embedded("no-name", pictures.no_name, ["Content-Type: image/png"]),
      ]),
    ]),
    ['Content-Type: application/pdf; name="attached.pdf"', 'Content-Disposition: attachment; filename="attached.pdf"', "Content-Transfer-Encoding: base64", "", Buffer.from("%PDF-1.7\n").toString("base64")].join("\n"),
    // Links in attached files and messages are file content, so none may be reported.
    ['Content-Type: text/html; name="page.html"', 'Content-Disposition: attachment; filename="page.html"', "", '<a href="https://attached.example/a">attached.pdf</a>'].join("\n"),
    ["Content-Type: text/html", "Content-Disposition: attachment", "", '<a href="https://attached.example/b">attached without a name.pdf</a>'].join("\n"),
    ["Content-Type: message/rfc822", "", "From: Inner <inner@fixture.invalid>", "Subject: Inner", "MIME-Version: 1.0", "Content-Type: text/html", "", '<a href="https://attached.example/c">inner.pdf</a>'].join("\n"),
  ]),
  "links-plain": ["Content-Type: text/plain; charset=UTF-8", "", `The offer is at https://127.0.0.1:${port}/files/offer.pdf.`, `More at http://127.0.0.1:${port}/more`].join("\n"),
});

export function write_links_folder(folder_dir, port) {
  const text = Object.entries(messages_with(port)).map(([id, content], index) => {
    const time = new Date(Date.UTC(2026, 1, 1, 0, index)).toUTCString();
    return [`From l${index}@fixture.invalid ${time}`, "X-Mozilla-Status: 0001", "X-Mozilla-Status2: 00000000", `Message-ID: <${id}@fixture.invalid>`, `Date: ${time.replace("GMT", "+0000")}`, `From: Links Sender <l${index}@fixture.invalid>`, "To: Local <local@fixture.invalid>", `Subject: ${id}`, "MIME-Version: 1.0", content, ""].join("\n") + "\n";
  });
  writeFileSync(join(folder_dir, "Links"), text.join(""));
}
