import { useId, useState, type FormEvent } from 'react';
import type { PublicConfig, User } from '../../../shared/types';
import { ApiError, api } from '../api';
import { Mark } from '../components/Logo';
import { Strip } from '../components/Strip';
import { useDocumentTitle } from '../hooks';

// A fixed sample, so the sign-in page shows what the product looks like before there is any data.
const SAMPLE = Array.from({ length: 40 }, (_, i) => ![17, 18, 29].includes(i));

interface Props {
  config: PublicConfig;
  onAuthed: (user: User) => void;
}

export function AuthPage({ config, onAuthed }: Props) {
  useDocumentTitle('Lookout');
  const ids = useId();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const signingUp = mode === 'signup';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const user = signingUp ? await api.register(email, password) : await api.login(email, password);
      onAuthed(user);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Something went wrong. Try again.');
      setBusy(false);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="auth">
      <section className="auth__intro">
        <p className="wordmark">
          <Mark size={26} />
          Lookout
        </p>
        <h1 className="auth__title">Know it’s down before your users do.</h1>
        <p className="auth__lede">
          Lookout checks your websites and servers on a schedule, keeps every result, and publishes a status page you can share.
        </p>
        <Strip outcomes={SAMPLE} decorative />
        <p className="auth__caption">Each bar is one check. Teal passed, red failed.</p>
      </section>

      <section className="auth__panel" aria-labelledby={`${ids}-heading`}>
        <h2 className="auth__heading" id={`${ids}-heading`}>
          {signingUp ? 'Create an account' : 'Sign in'}
        </h2>
        <form className="form" onSubmit={submit}>
          <div className="field">
            <label className="field__label" htmlFor={`${ids}-email`}>
              Email
            </label>
            <input
              id={`${ids}-email`}
              className="input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor={`${ids}-password`}>
              Password
            </label>
            <input
              id={`${ids}-password`}
              className="input"
              type="password"
              autoComplete={signingUp ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={signingUp ? 10 : undefined}
              required
            />
            {signingUp && <p className="field__hint">At least 10 characters.</p>}
          </div>
          {error && (
            <p className="notice notice--error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn--primary btn--block" type="submit" disabled={busy}>
            {busy ? 'One moment…' : signingUp ? 'Create account' : 'Sign in'}
          </button>
        </form>

        {config.allowRegistration ? (
          <p className="auth__switch">
            {signingUp ? 'Already have an account?' : 'New here?'}{' '}
            <button
              className="linkbutton"
              type="button"
              onClick={() => {
                setMode(signingUp ? 'signin' : 'signup');
                setError(undefined);
              }}
            >
              {signingUp ? 'Sign in' : 'Create an account'}
            </button>
          </p>
        ) : (
          <p className="auth__switch muted">Sign-ups are closed on this server.</p>
        )}
      </section>
    </main>
  );
}
