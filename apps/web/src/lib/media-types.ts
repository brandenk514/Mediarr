import { ROOT_FOLDER_MODULE } from '@mediarr/shared';

/**
 * Whether Mediarr has a page for this kind of media. The server already knows
 * audiobooks (#403), but until their page exists nothing in the interface
 * should offer to set them up.
 */
export const hasPage = (moduleId: string): boolean => moduleId !== 'audiobooks';

/** The kinds of media that a folder or a download can be set up for. */
export const SHOWN_MODULES = ROOT_FOLDER_MODULE.options.filter(hasPage);
