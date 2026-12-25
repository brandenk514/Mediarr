/**
 * What the library-management services share (#123, #38, #42, #46; merged in
 * #398): their error, and the monitored toggle.
 */

/** Static error codes only — never derived from user input or upstream bodies. */
export class ManagementError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'ManagementError';
  }
}

/**
 * The monitored toggle for one kind of item. `write` answers false when no
 * such item exists, which becomes a 404 with the `notFound` code.
 */
export function monitoredToggle<IdField extends string>(
  idField: IdField,
  notFound: string,
  write: (id: string, monitored: boolean) => Promise<boolean>,
): (id: string, monitored: boolean) => Promise<Record<IdField, string> & { monitored: boolean }> {
  return async (id, monitored) => {
    if (!(await write(id, monitored))) {
      throw new ManagementError(404, notFound);
    }
    return { [idField]: id, monitored } as Record<IdField, string> & { monitored: boolean };
  };
}
