import React, { useState } from 'react';
import { loginRequest } from './api';

const SEEDED = [
  { label: 'Alice (₦50,000)', email: 'alice@example.test' },
  { label: 'Bob (₦10,000)', email: 'bob@example.test' },
  { label: 'Mallory (₦1,000)', email: 'mallory@example.test' },
];

export default function Login({ onLoginSuccess, loginFn = loginRequest }) {
  const [email, setEmail] = useState('alice@example.test');
  const [password, setPassword] = useState('Password123!');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;
    setError('');
    setLoading(true);
    try {
      const res = await loginFn(email, password);
      if (res.status === 200 && res.body?.data?.token) {
        onLoginSuccess(res.body.data.token, res.body.data.user);
      } else {
        setError(res.body?.error?.message || 'Sign-in failed.');
      }
    } catch {
      setError('Cannot reach backend server.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card">
      <h1>Open Space Transfer</h1>
      <p className="subtitle">Sign in with a seeded test user (simulated NGN funds only).</p>

      <div className="demo-pills">
        {SEEDED.map((u) => (
          <button
            key={u.email}
            type="button"
            className={`pill ${email === u.email ? 'pill-active' : ''}`}
            onClick={() => {
              setEmail(u.email);
              setPassword('Password123!');
              setError('');
            }}
          >
            {u.label}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="form">
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>

        <label className="field">
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>

        {error && (
          <div className="alert-error" role="alert">
            {error}
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={loading}>
          {loading ? 'Signing in...' : 'Sign In'}
        </button>
      </form>
    </div>
  );
}
