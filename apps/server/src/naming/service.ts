import type { NamingFormatStore } from './store.js';

/**
 * The naming service every module runs (#111, #37, #41, #45; merged in
 * #398): config + preview only — no disk writes anywhere. Rendering is each
 * module's own pure renderer; this layer validates the stored format and
 * assembles preview rows.
 */

type InvalidFormatReason = 'empty' | 'too_long' | 'unknown_placeholder';

/** Static error codes only — never derived from user input or upstream bodies. */
export class NamingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Static parse reason for invalid formats. */
    readonly reason?: InvalidFormatReason,
    /** The offending `{...}` tokens when the reason is unknown_placeholder. */
    readonly unknownPlaceholders?: string[],
  ) {
    super(code);
    this.name = 'NamingError';
  }
}

/** A rendered file name under the id of the item it was rendered for. */
export type NamingPreview<IdField extends string> = Record<IdField, string> & {
  fileName: string;
  /** Null when the item has no folder yet: the bare file name is all there is. */
  path: string | null;
};

export interface NamingService<IdField extends string> {
  /** The stored format, or the module's default when nothing was PUT. */
  getFormat(): Promise<{ format: string }>;
  setFormat(format: string): Promise<{ format: string }>;
  /**
   * Renders one tracked item. An explicit `format` previews an in-progress
   * edit live (#112) without storing anything; it is validated exactly like
   * a stored format. Omitted → the stored format.
   */
  preview(id: string, format?: string): Promise<NamingPreview<IdField>>;
}

/** What one module's naming does differently. */
export interface NamingConfig<IdField extends string, Row> {
  idField: IdField;
  defaultFormat: string;
  parse(
    format: string,
  ):
    | { ok: true; format: string }
    | { ok: false; reason: InvalidFormatReason; unknown?: string[] };
  store: NamingFormatStore;
  getPreviewRow(id: string): Promise<Row | null>;
  /** The 404 code for an item that isn't tracked. */
  notFound: string;
  render(format: string, row: Row): string;
  /** The item's folder on disk; null until a root folder assigns one. */
  folder(row: Row): string | null;
}

export function createNamingService<IdField extends string, Row>(
  naming: NamingConfig<IdField, Row>,
): NamingService<IdField> {
  function assertValidFormat(format: string): string {
    const parsed = naming.parse(format);
    if (!parsed.ok) {
      throw new NamingError(400, 'invalid_format', parsed.reason, parsed.unknown);
    }
    return parsed.format;
  }

  async function currentFormat(): Promise<string> {
    return (await naming.store.getFormat()) ?? naming.defaultFormat;
  }

  return {
    async getFormat() {
      return { format: await currentFormat() };
    },

    async setFormat(format) {
      const valid = assertValidFormat(format);
      await naming.store.setFormat(valid);
      return { format: valid };
    },

    async preview(id, format) {
      const effectiveFormat =
        format !== undefined ? assertValidFormat(format) : await currentFormat();
      const row = await naming.getPreviewRow(id);
      if (row === null) {
        throw new NamingError(404, naming.notFound);
      }
      const fileName = naming.render(effectiveFormat, row);
      const folder = naming.folder(row);
      return {
        [naming.idField]: id,
        fileName,
        path: folder === null ? null : `${folder}/${fileName}`,
      } as NamingPreview<IdField>;
    },
  };
}
