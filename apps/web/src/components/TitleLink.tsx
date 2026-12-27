import { Link, type LinkProps } from 'react-router-dom';
import { usePopUpLinkState } from '../lib/pop-up';

/** Link to a title. Opens it over the current page if it has a pop-up (#589). */
export function TitleLink({ to, state, ...props }: Omit<LinkProps, 'to' | 'onClick'> & { to: string }) {
  const popUpState = usePopUpLinkState(to);
  return (
    <Link
      {...props}
      to={to}
      state={popUpState ?? (state as unknown)}
      onClick={(event) => {
        // A double click must not open it twice: closing would show it again.
        // Pressing Enter twice doesn't count up, but the address has changed.
        const isOpen = event.currentTarget.pathname === window.location.pathname;
        if (event.detail > 1 || isOpen) event.preventDefault();
        // Safari doesn't focus links on click, and the pop-up returns the
        // focus to whatever had it.
        event.currentTarget.focus({ preventScroll: true });
      }}
    />
  );
}
