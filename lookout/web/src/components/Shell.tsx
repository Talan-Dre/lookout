import type { ReactNode } from 'react';
import type { User } from '../../../shared/types';
import { Link } from '../router';
import { Mark } from './Logo';

interface ShellProps {
  user?: User;
  onSignOut?: () => void;
  children: ReactNode;
}

export function Shell({ user, onSignOut, children }: ShellProps) {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <div className="wrap topbar__inner">
          <Link to="/" className="wordmark">
            <Mark />
            Lookout
          </Link>
          {user && (
            <div className="topbar__account">
              <span className="topbar__email" title={user.email}>
                {user.email}
              </span>
              <button className="btn btn--quiet btn--small" type="button" onClick={onSignOut}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <main id="main" tabIndex={-1} className="wrap main">
        {children}
      </main>
    </>
  );
}
