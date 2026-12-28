// Focus targets for the redesigned settings dialogs (#598, behaviour from
// #392). A settings dialog hands the keyboard focus back to whatever opened
// it when it closes: the row's Edit button, or the Add button for a new row.
import { useMemo, useRef, type RefObject } from 'react';

/**
 * The Add button and the edited row's Edit button, plus the `returnFocus`
 * ref a dialog reads when it closes.
 *
 * The dialog reads `returnFocus.current` the moment it unmounts. The edited
 * row may be gone by then — deleted in another session, or a refetch that
 * landed while the form was open — and its Edit button is no longer in the
 * page, so the getter falls back to the Add button whenever the Edit button
 * is not connected. The Add button stays mounted while the dialog is open
 * (the managers no longer swap it out for the form), so it is always there
 * to take the focus back.
 */
export function useSettingsFocus(): {
  addButtonRef: RefObject<HTMLButtonElement | null>;
  editButtonRef: RefObject<HTMLButtonElement | null>;
  returnFocus: RefObject<HTMLElement | null>;
} {
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current(): HTMLElement | null {
        const edit = editButtonRef.current;
        return edit !== null && edit.isConnected ? edit : addButtonRef.current;
      },
    }),
    [addButtonRef, editButtonRef],
  );
  return { addButtonRef, editButtonRef, returnFocus };
}