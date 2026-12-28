import { pinoHttp } from 'pino-http';
import { API_PREFIX } from '@mediarr/shared';
import { isPlaybackTraffic } from '../playback/traffic.js';
import type { Logger } from './logger.js';

// The session cookie and any Authorization header carry full-strength
// credentials, and pino-http's default request serializer logs every
// header — without redaction each authenticated request line hands the
// bearer token to anyone who can read the logs (issue #99). The health
// endpoint is polled constantly and answers nothing sensitive, so it
// stays out of access logging entirely. So do the requests of a player
// (#606), which are too many; when one fails, its route logs the reason.
export function createRequestLogging(logger: Logger) {
  return pinoHttp({
    logger,
    redact: {
      paths: ['req.headers.cookie', 'req.headers.authorization'],
      censor: '[Redacted]',
    },
    autoLogging: {
      ignore: ({ url = '' }) => url === `${API_PREFIX}/health` || isPlaybackTraffic(url),
    },
  });
}