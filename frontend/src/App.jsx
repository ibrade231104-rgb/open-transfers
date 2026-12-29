import React, { useEffect, useState } from 'react';
import Login from './Login';
import TransferScreen from './TransferScreen';
import { fetchMeRequest } from './api';
import { clearPendingTransfer } from './pendingTransfer';

const TOKEN_KEY = 'open_space_auth_token';

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || '');
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(Boolean(sessionStorage.getItem(TOKEN_KEY)));

  useEffect(() => {
    if (!token || user) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    fetchMeRequest(token)
      .then((res) => {
        if (cancelled) return;
        if (res.status === 200 && res.body?.data) {
          setUser(res.body.data);
        } else {
          sessionStorage.removeItem(TOKEN_KEY);
          setToken('');
        }
      })
      .catch(() => {
        if (cancelled) return;
        sessionStorage.removeItem(TOKEN_KEY);
        setToken('');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, user]);

  function handleLoginSuccess(newToken, userData) {
    sessionStorage.setItem(TOKEN_KEY, newToken);
    setToken(newToken);
    setUser(userData);
  }

  function handleSignOut() {
    sessionStorage.removeItem(TOKEN_KEY);
    clearPendingTransfer();
    setToken('');
    setUser(null);
  }

  return (
    <main className="page">
      {loading ? (
        <div className="card">
          <p>Restoring session...</p>
        </div>
      ) : !token || !user ? (
        <Login onLoginSuccess={handleLoginSuccess} />
      ) : (
        <TransferScreen
          token={token}
          user={user}
          onUserUpdated={setUser}
          onSignOut={handleSignOut}
        />
      )}
    </main>
  );
}
