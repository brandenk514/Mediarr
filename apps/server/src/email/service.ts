import {
  EMAIL_SETTINGS_DTO,
  type EmailSettingsDto,
  type EmailSettingsRequest,
  type EmailTestResult,
} from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { EmailError, sendEmail, type EmailMessage } from './mailer.js';
import type { EmailSettingsStore } from './settings.js';

/** Sending email (issue #442), for whatever in Mediarr has something to send. */
export interface EmailService {
  /** Without the password. Null while there is no mail server. */
  settings(): Promise<EmailSettingsDto | null>;
  save(request: EmailSettingsRequest): Promise<EmailSettingsDto>;
  remove(): Promise<void>;
  /** Sends a message to the sender, with settings that do not have to be saved. */
  test(request: EmailSettingsRequest): Promise<EmailTestResult>;
  /** Rejects with an EmailError, at once when `signal` is aborted. */
  send(message: EmailMessage, signal?: AbortSignal): Promise<void>;
}

export interface EmailServiceDeps {
  store: EmailSettingsStore;
  /** From CREDENTIAL_KEY; without it no password can be saved. */
  credentialKey?: string;
  /** For tests. */
  deliver?: typeof sendEmail;
}

type Password = { plain: string } | { stored: string } | null;

/** A stored password goes only to the server, and over the encryption, it was entered for. */
function isSameTarget(a: EmailSettingsDto, b: EmailSettingsDto): boolean {
  return (
    a.host === b.host &&
    a.port === b.port &&
    a.username === b.username &&
    (a.encryption === b.encryption || b.encryption !== 'none')
  );
}

export function createEmailService({
  store,
  credentialKey,
  deliver = sendEmail,
}: EmailServiceDeps): EmailService {
  function openPassword(stored: string | null): string | null {
    if (stored === null) return null;
    try {
      return decryptSecret(credentialKey ?? '', stored);
    } catch {
      // Another CREDENTIAL_KEY than back then.
      throw new EmailError('password_unreadable');
    }
  }

  /** What to sign in with for `request`: a new password, the saved one, or none. */
  async function resolvePassword(request: EmailSettingsRequest): Promise<Password> {
    if (request.username === null) return null;
    if (request.password !== undefined) return { plain: request.password };
    const saved = await store.get();
    if (saved === null || saved.password === null || !isSameTarget(saved, request)) {
      throw new CodedError(400, 'credential_required');
    }
    return { stored: saved.password };
  }

  function encrypt(password: Password): string | null {
    // eslint-disable-next-line security/detect-possible-timing-attacks -- a check for none, not a comparison of secrets
    if (password === null) return null;
    if ('stored' in password) return password.stored;
    if (!credentialKey) throw new CodedError(503, 'credential_key_required');
    return encryptSecret(credentialKey, password.plain);
  }

  return {
    async settings() {
      const saved = await store.get();
      return saved && EMAIL_SETTINGS_DTO.parse(saved);
    },

    async save(request) {
      const settings = EMAIL_SETTINGS_DTO.parse(request);
      await store.set({ ...settings, password: encrypt(await resolvePassword(request)) });
      return settings;
    },

    remove: () => store.clear(),

    async test(request) {
      const password = await resolvePassword(request);
      try {
        const plain =
          password !== null && 'plain' in password
            ? password.plain
            : openPassword(password?.stored ?? null);
        await deliver({ ...request, password: plain }, {
          to: request.sender,
          subject: 'Test message from Mediarr',
          text: 'Mediarr can send email with these settings.\n',
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof EmailError) return { ok: false, reason: error.code };
        throw error;
      }
    },

    async send(message, signal) {
      const saved = await store.get();
      if (saved === null) throw new EmailError('not_configured');
      await deliver({ ...saved, password: openPassword(saved.password) }, message, signal);
    },
  };
}
