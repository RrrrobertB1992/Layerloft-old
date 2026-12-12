import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type AuthStatus } from '@layerloft/shared';
import { useState } from 'react';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Where the owner signs in. Anyone can look at the library without it. The
 * first time, the owner sets a password here, from the computer that runs
 * Layerloft.
 */
export function SignInPage({
  auth,
  onSignIn,
  onSetUp,
  onDone,
}: {
  auth: AuthStatus;
  onSignIn: (password: string) => Promise<void>;
  onSetUp: (password: string) => Promise<void>;
  /** Called after signing in or setting the password, to go back to the library. */
  onDone: () => void;
}) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (auth.signedIn) {
    return (
      <section className="settings" aria-label="Sign in">
        <h2>Signed in</h2>
        <p className="settings-help">You can change things. Use Sign out in the header to stop.</p>
      </section>
    );
  }

  if (!auth.configured && !auth.canSetUp) {
    return (
      <section className="settings" aria-label="Set a password">
        <h2>Set a password</h2>
        <p className="settings-help">
          Layerloft has no password yet, so nothing can be changed from here. Open Layerloft on the
          computer that runs it to set the password.
        </p>
      </section>
    );
  }

  const settingUp = !auth.configured;
  const tooShort = settingUp && password.length > 0 && password.length < PASSWORD_MIN_LENGTH;
  const mismatch = settingUp && again.length > 0 && again !== password;
  const ready = settingUp
    ? password.length >= PASSWORD_MIN_LENGTH && again === password
    : password.length > 0;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await (settingUp ? onSetUp(password) : onSignIn(password));
      setPassword('');
      setAgain('');
      onDone();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings" aria-label={settingUp ? 'Set a password' : 'Sign in'}>
      <h2>{settingUp ? 'Set a password' : 'Sign in'}</h2>
      <p className="settings-help">
        {settingUp
          ? 'Anyone can look at your library. Changing anything will need this password. Until you set one, only this computer can make changes.'
          : 'Anyone can look at the library. Sign in as the owner to change things.'}
      </p>
      <form
        className="sign-in"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void submit();
        }}
      >
        <label className="field-stacked">
          Password
          <input
            type="password"
            value={password}
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete={settingUp ? 'new-password' : 'current-password'}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {settingUp && (
          <label className="field-stacked">
            Password again
            <input
              type="password"
              value={again}
              maxLength={PASSWORD_MAX_LENGTH}
              autoComplete="new-password"
              onChange={(event) => setAgain(event.target.value)}
            />
          </label>
        )}
        {tooShort && (
          <p className="settings-help">Use at least {PASSWORD_MIN_LENGTH} characters.</p>
        )}
        {mismatch && <p className="settings-error">The two passwords are not the same.</p>}
        {error !== null && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy || !ready}>
          {settingUp ? 'Set password' : 'Sign in'}
        </button>
      </form>
    </section>
  );
}
