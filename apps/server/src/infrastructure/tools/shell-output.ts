import { StringDecoder } from 'node:string_decoder';

/** Preserve the original JS string budgets. After filling the buffer, only the suffix rotates. */
export class ShellOutputWindow {
  private readonly decoder = new StringDecoder('utf8');
  private readonly buffer: Buffer;
  private readonly headEnd: number;
  private cursor = 0;
  private wrapped = false;
  private bytes = 0;

  constructor(private readonly limit: 24_000 | 12_000) {
    this.buffer = Buffer.alloc(limit * 2);
    this.headEnd = Math.floor(limit * 0.35);
  }

  write(chunk: Buffer) {
    this.append(this.decoder.write(chunk));
  }

  private append(text: string) {
    // The ring uses UTF-16 code units so its indices match String.slice even for non-ASCII output.
    this.bytes += Buffer.byteLength(text);
    let start = 0;
    while (start < text.length) {
      if (this.cursor === this.limit) {
        this.wrapped = true;
        this.cursor = this.headEnd;
      }
      const count = Math.min(this.limit - this.cursor, text.length - start);
      this.buffer.write(text.slice(start, start + count), 2 * this.cursor, 'utf16le');
      this.cursor += count;
      start += count;
    }
  }

  finish() {
    this.append(this.decoder.end());
    const read = (start: number, end: number) => this.buffer.toString('utf16le', start * 2, end * 2);
    if (!this.wrapped) return { text: read(0, this.cursor), truncated: false };

    // Leave space for the marker, and never show half a surrogate pair on either side.
    const head = read(0, this.headEnd).replace(/[\uD800-\uDBFF]$/, '');
    const tail = (read(this.cursor, this.limit) + read(this.headEnd, this.cursor))
      .slice(-Math.floor(this.limit * 0.6)).replace(/^[\uDC00-\uDFFF]/, '');
    const omitted = this.bytes - Buffer.byteLength(head) - Buffer.byteLength(tail);
    return { text: head + '\n\n... [' + omitted + ' UTF-8 bytes omitted] ...\n\n' + tail, truncated: true };
  }
}
