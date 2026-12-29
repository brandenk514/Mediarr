/** The browser gave up on a file that the server could read (#608). */
export class UnplayableError extends Error {
  constructor() {
    super('The browser cannot play this video');
    this.name = 'UnplayableError';
  }
}
