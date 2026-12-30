/** The file is there, but it is no book that the reader can show. */
export class UnreadableBookError extends Error {
  constructor(readonly code: 'damaged' | 'protected') {
    super(code);
    this.name = 'UnreadableBookError';
  }
}
