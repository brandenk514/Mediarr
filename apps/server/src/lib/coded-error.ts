/** An error that a route answers with. Static codes only. */
export class CodedError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = new.target.name;
  }
}
