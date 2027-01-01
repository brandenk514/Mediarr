import type { RequestHandler } from 'express';

/**
 * Server paths are for admins only (issue #604). The library DTOs carry them
 * in two fields: `path`, the folder of a title, and `filePath`. Everyone else
 * gets no folder, and only the name of a file: whether `filePath` is null
 * still says whether there is a file.
 */
export function redactPaths(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactPaths);
  }
  // Dates and the like serialize themselves.
  if (typeof value !== 'object' || value === null || 'toJSON' in value) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (key === 'path') return [key, null];
      if (key === 'filePath' && typeof entry === 'string') {
        // Paths of an older library can be from Windows, with backslashes.
        return [key, entry.split(/[\\/]/).at(-1)];
      }
      return [key, redactPaths(entry)];
    }),
  );
}

/** Applies redactPaths to every JSON answer below it, unless an admin asked. */
export const redactPathsForUsers: RequestHandler = (req, res, next) => {
  if (req.session?.role !== 'admin') {
    const json = res.json.bind(res);
    res.json = (body: unknown) => json(redactPaths(body));
  }
  next();
};
