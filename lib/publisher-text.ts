/** Decode feed and article markup without executing page resources. */
export function decodePublisherText(bytes: Uint8Array, contentType: string) {
  const probe = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
  const declared = contentType.match(/(?:^|;)\s*charset\s*=\s*["']?\s*([\w.-]+)/i)?.[1]
    || probe.match(/^\s*<\?xml\b[^>]*\bencoding\s*=\s*["']([\w.-]+)/i)?.[1]
    || probe.match(/<meta\b[^>]*\bcharset\s*=\s*["']?\s*([\w.-]+)/i)?.[1];
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be'
    : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 'utf-8'
    : declared || 'utf-8';
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}
