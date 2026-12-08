import { z } from 'zod';

/**
 * Renders a ZodError as a single human-readable line so callers can log or
 * return it without depending on zod's error serialization.
 */
export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}