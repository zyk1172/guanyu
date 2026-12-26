// Keep a balanced clause break when the headline already has a natural hinge.
// Long clauses still wrap in the layout engine at the actual font width.
export function titleLines(title: string) {
  const clean = title.replace(/\s+/gu, ' ').trim();
  const split = [...clean.matchAll(/[，：；？！]|[,;:?!]\s+|\s[—–]\s/gu)]
    .map(match => match.index + match[0].length)
    .filter(index => index >= clean.length * 0.3 && index <= clean.length * 0.7)
    .sort((a,b) => Math.abs(a - clean.length / 2) - Math.abs(b - clean.length / 2))[0];
  return split && clean.length >= 12 ? [clean.slice(0, split).trim(), clean.slice(split).trim()] : [clean];
}

export function coverSize(title: string) {
  const units = Array.from(title).reduce((width, ch) => width + (ch.charCodeAt(0) < 128 ? 0.57 : 1), 0);
  return Math.max(12, Math.min(30, Math.floor(Math.sqrt(7200 / Math.max(1, units)))));
}

export function firstLineIndent(fontSize: number, language: string) {
  return /^(zh|ja|ko)(-|$)/.test(language) ? fontSize * 2 : 18;
}
