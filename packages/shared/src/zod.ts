import { z } from 'zod';

/**
 * Renders a ZodError as a single human-readable line: field path + issue code.
 *
 * Values from the failed input are deliberately NOT echoed: these messages
 * end up in logs and error responses, and the validated input often contains
 * secrets (credentials, connection strings). Name the field, not the value.
 */
export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.code}`)
    .join('; ');
}