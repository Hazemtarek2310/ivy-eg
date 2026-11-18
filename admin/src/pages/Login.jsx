import { useState } from 'react';
import { post } from '../lib.js';
import { Field, Input, Banner } from '../ui.jsx';

export default function Login({ onSignedIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await post('/auth/login', { email, password, ...(needCode ? { code } : {}) });
      if (r.two_factor_required) { setNeedCode(true); setBusy(false); return; }
      await onSignedIn();
    } catch (err) { setError(err.message); setBusy(false); setShake((n) => n + 1); }
  };

  return (
    <div className="login">
      <form key={shake} className={`card ${shake ? 'shake' : ''}`} onSubmit={submit} style={{ display: 'grid', gap: 16 }} aria-labelledby="login-title">
        <div style={{ textAlign: 'center' }}>
          <div className="brand"><span className="logo lg" role="img" aria-label="IVY" /><small>Admin</small></div>
          <h1 id="login-title" style={{ fontSize: 15, fontWeight: 500, margin: 0, color: 'var(--text-2)' }}>Sign in to the admin dashboard</h1>
        </div>
        {error && <Banner tone="bad">{error}</Banner>}
        {!needCode ? (
          <>
            <Field label="Email"><Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
            <Field label="Password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          </>
        ) : (
          <Field label="Two-factor code" hint="Open your authenticator app and type the 6-digit code for IVY Admin.">
            <Input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          </Field>
        )}
        <button className="btn primary" type="submit" disabled={busy} style={{ height: 40 }}>{busy ? 'Signing in…' : needCode ? 'Verify' : 'Sign in'}</button>
      </form>
    </div>
  );
}
