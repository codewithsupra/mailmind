import { randomBytes } from 'node:crypto';
import type { DraftInput, OutgoingAttachment } from '../../types/provider';

const CRLF = '\r\n';

/** Wraps base64 at 76 characters per line (RFC 2045). */
function wrapBase64(buffer: Buffer): string {
  const encoded = buffer.toString('base64');
  return encoded.replace(/(.{76})/g, `$1${CRLF}`).replace(new RegExp(`${CRLF}$`), '');
}

/** Encodes a header value as RFC 2047 encoded words when it is not plain printable ASCII. */
export function encodeHeaderValue(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let current = '';
  // 45 bytes of UTF-8 encode to 60 base64 characters, which keeps each encoded word under the 75-character limit.
  for (const char of value) {
    if (Buffer.byteLength(current + char, 'utf8') > 45) {
      words.push(current);
      current = '';
    }
    current += char;
  }
  if (current) words.push(current);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join(`${CRLF} `);
}

function bodyPart(contentType: string, content: string): string {
  return [
    `Content-Type: ${contentType}; charset="UTF-8"`,
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(content, 'utf8')),
  ].join(CRLF);
}

function attachmentPart(attachment: OutgoingAttachment): string {
  const name = encodeHeaderValue(attachment.filename.replace(/[\r\n"\\]/g, '_'));
  return [
    `Content-Type: ${attachment.mimeType.replace(/[\r\n]/g, '')}; name="${name}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${name}"`,
    '',
    wrapBase64(attachment.data),
  ].join(CRLF);
}

/** The text/html body as one MIME entity: its headers, a blank line, then the content. */
function bodyEntity(input: DraftInput): { headers: string[]; body: string } {
  const hasText = typeof input.text === 'string' && input.text !== '';
  const hasHtml = typeof input.html === 'string' && input.html !== '';
  if (hasText && hasHtml) {
    const boundary = `=_vibemail_${randomBytes(12).toString('hex')}`;
    return {
      headers: [`Content-Type: multipart/alternative; boundary="${boundary}"`],
      body: [
        `--${boundary}`,
        bodyPart('text/plain', input.text as string),
        `--${boundary}`,
        bodyPart('text/html', input.html as string),
        `--${boundary}--`,
        '',
      ].join(CRLF),
    };
  }
  const single = hasHtml ? bodyPart('text/html', input.html as string) : bodyPart('text/plain', input.text ?? '');
  const [contentType, encoding, , ...content] = single.split(CRLF);
  return { headers: [contentType, encoding], body: content.join(CRLF) + CRLF };
}

/**
 * Builds an RFC 2822 / MIME message. Gmail fills in From, Date and Message-ID. The body is multipart/alternative
 * when both text and html are given; attachments wrap everything in multipart/mixed. The input must already be
 * validated (no CR/LF in any header value); this function does not re-check it.
 */
export function buildMimeMessage(input: DraftInput): string {
  const headers: string[] = ['MIME-Version: 1.0'];
  if (input.to && input.to.length > 0) headers.push(`To: ${input.to.join(', ')}`);
  if (input.cc && input.cc.length > 0) headers.push(`Cc: ${input.cc.join(', ')}`);
  if (input.bcc && input.bcc.length > 0) headers.push(`Bcc: ${input.bcc.join(', ')}`);
  headers.push(`Subject: ${encodeHeaderValue(input.subject ?? '')}`);
  if (input.inReplyTo) {
    headers.push(`In-Reply-To: ${input.inReplyTo}`, `References: ${input.inReplyTo}`);
  }

  const entity = bodyEntity(input);
  const attachments = input.attachments ?? [];
  if (attachments.length === 0) {
    return `${[...headers, ...entity.headers].join(CRLF)}${CRLF}${CRLF}${entity.body}`;
  }
  const boundary = `=_vibemail_mixed_${randomBytes(12).toString('hex')}`;
  return [
    [...headers, `Content-Type: multipart/mixed; boundary="${boundary}"`].join(CRLF),
    '',
    `--${boundary}`,
    entity.headers.join(CRLF),
    '',
    entity.body,
    ...attachments.flatMap((a) => [`--${boundary}`, attachmentPart(a)]),
    `--${boundary}--`,
    '',
  ].join(CRLF);
}

/** The base64url `raw` value that messages.send expects. */
export function buildRawMessage(input: DraftInput): string {
  return Buffer.from(buildMimeMessage(input), 'utf8').toString('base64url');
}
