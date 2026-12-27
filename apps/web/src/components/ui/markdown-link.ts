/** Read the renderer's existing [label](http[s]://...) dialect; not a general URL linkifier. */
export function inlineLinkReader(text: string) {
  let labelEnd = -1;
  let ends: Map<number, number> | undefined;
  return (start: number) => {
    // One forward pass over label terminators even for a stream of unmatched '['.
    if (labelEnd <= start) {
      const next = text.indexOf(']', start + 1);
      labelEnd = next < 0 ? text.length : next;
    }
    if (labelEnd === start + 1 || text[labelEnd + 1] !== '(') return;
    const open = labelEnd + 1, dest = open + 1;
    const schemeLength = text.startsWith('https://', dest) ? 8 : text.startsWith('http://', dest) ? 7 : 0;
    if (!schemeLength) return;
    if (!ends) {
      // Pre-index matching parentheses once. Retrying after a malformed candidate
      // must not re-scan the remainder of a long, unbroken reply for every link.
      ends = new Map();
      const stack: number[] = [];
      for (let i = open; i < text.length; i++) {
        const ch = text[i]!;
        if (/\s/.test(ch)) stack.length = 0;
        else if (ch === '\\' && /[()\\]/.test(text[i + 1] ?? '')) i++;
        else if (ch === '(') stack.push(i);
        else if (ch === ')') {
          const from = stack.pop();
          if (from !== undefined && text[from - 1] === ']') ends.set(from, i);
        }
      }
    }
    const close = ends.get(open);
    if (close === undefined || close <= dest + schemeLength) return;
    return { label: text.slice(start + 1, labelEnd),
      href: text.slice(dest, close).replace(/\\([()\\])/g, '$1'), end: close + 1 };
  };
}
