import type { RequestHandler } from 'express';
import type { z } from 'zod';
import type { SessionData } from '../auth/sessions.js';
import { CodedError } from './coded-error.js';

/**
 * A route about the signed-in user: checks the input, answers with the result,
 * or 204 without one, and turns a `CodedError` into its status and code.
 */
export function sessionRoute<Input>(
  schema: z.ZodType<Input>,
  from: 'body' | 'params' | 'query',
  answer: (input: Input, session: SessionData) => Promise<unknown>,
  status = 200,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const { session } = req;
      if (session === undefined) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      // eslint-disable-next-line security/detect-object-injection -- one of three fixed names
      const input = schema.safeParse(req[from]);
      if (!input.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const body = await answer(input.data, session);
      if (body === undefined) res.status(204).end();
      else res.status(status).json(body);
    } catch (error) {
      if (error instanceof CodedError) res.status(error.status).json({ error: error.code });
      else next(error);
    }
  };
}
