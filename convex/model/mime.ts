/**
 * Builds the RFC 2822 message Gmail's drafts.create expects (base64url in
 * `message.raw`). Plain-text body, optional attachments.
 */

export type MimeAttachment = { fileName: string; mimeType: string; base64: string };

function encodeHeader(value: string): string {
  // RFC 2047 encoded-word for anything outside printable ASCII.
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${utf8Base64(value)}?=`;
}

export function utf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function wrap76(base64: string): string {
  return base64.replace(/(.{76})/g, "$1\r\n");
}

function safeFileName(name: string): string {
  return name.replace(/["\r\n\\]/g, "_");
}

/** Rejects header injection: addresses and subjects must be single-line. */
function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export function buildMime(input: {
  to: string;
  subject: string;
  body: string;
  attachments: ReadonlyArray<MimeAttachment>;
  boundary?: string;
}): string {
  const boundary = input.boundary ?? `opp_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
  const headers = [
    `To: ${singleLine(input.to)}`,
    `Subject: ${encodeHeader(singleLine(input.subject))}`,
    "MIME-Version: 1.0",
  ];
  const textPart = [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(utf8Base64(input.body.replace(/\r?\n/g, "\r\n"))),
  ].join("\r\n");

  if (input.attachments.length === 0) {
    return [...headers, textPart].join("\r\n");
  }

  const parts = [
    `--${boundary}\r\n${textPart}`,
    ...input.attachments.map((a) => {
      const name = encodeHeader(safeFileName(a.fileName));
      return [
        `--${boundary}`,
        `Content-Type: ${a.mimeType}; name="${name}"`,
        `Content-Disposition: attachment; filename="${name}"`,
        "Content-Transfer-Encoding: base64",
        "",
        wrap76(a.base64),
      ].join("\r\n");
    }),
    `--${boundary}--`,
  ];
  return [...headers, `Content-Type: multipart/mixed; boundary="${boundary}"`, "", ...parts].join("\r\n");
}

export function toBase64Url(value: string): string {
  return utf8Base64(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
