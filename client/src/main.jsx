import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, session } from './api.js';
import CaseView from './CaseView.jsx';
import { Knowledge, Metrics } from './Admin.jsx';
import './style.css';

const EXAMPLES = [
  'The collection dashboard is showing incorrect numbers.',
  'We need AI to improve agent productivity.',
  'The system is not allowing agents to call customers after 7 PM. Please fix this.',
  'Customers are not receiving WhatsApp messages.',
];

function Login({ onLogin }) {
  const [email, setEmail] = useState('ops@demo.io');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try {
      const data = await api('/login', { email, password });
      session.set(data);
      onLogin(data.user);
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form className="login card" onSubmit={submit}>
      <h1>OpsAgent</h1>
      <p className="muted">Describe a problem. It investigates and follows it to closure.</p>
      <label>Role
        <select value={email} onChange={(e) => setEmail(e.target.value)}>
          <option value="ops@demo.io">Requester: Ravi (Ops)</option>
          <option value="lead@demo.io">Requester: Meera (Collections Head)</option>
          <option value="pm@demo.io">Product: Priya</option>
          <option value="eng@demo.io">Engineer: Arjun</option>
          <option value="admin@demo.io">Admin</option>
        </select>
      </label>
      <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /></label>
      <button>Sign in</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function NewCase({ staff, onCreated }) {
  const [text, setText] = useState('');
  const [inject, setInject] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try {
      const { id } = await api('/cases', { text, injectFailure: inject });
      onCreated(id);
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form className="card new-case" onSubmit={submit}>
      <h2>What is going wrong, or what do you need?</h2>
      <textarea rows="4" value={text} onChange={(e) => setText(e.target.value)} placeholder="Describe it in your own words" />
      <div className="chips">
        {EXAMPLES.map((x) => <button type="button" className="chip" key={x} onClick={() => setText(x)}>{x}</button>)}
      </div>
      {staff && (
        <label className="inline">
          <input type="checkbox" checked={inject} onChange={(e) => setInject(e.target.checked)} />
          Fault injection: deliberately break proposed fixes (failure demo)
        </label>
      )}
      <button disabled={!text.trim()}>Open case</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function App() {
  const [user, setUser] = useState(session.user());
  const [page, setPage] = useState({ name: 'new' });
  const [cases, setCases] = useState([]);
  const [notes, setNotes] = useState([]);
  const staff = user && user.role !== 'requester';

  const refresh = useCallback(() => {
    if (!session.user()) return;
    api('/cases').then(setCases).catch(() => {});
    api('/notifications').then(setNotes).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh, user]);

  if (!user) return <Login onLogin={setUser} />;
  const logout = () => {
    session.clear();
    setUser(null);
    setPage({ name: 'new' });
  };

  return (
    <div className="layout">
      <aside>
        <h1>OpsAgent</h1>
        <p className="muted">{user.name} · {user.role}</p>
        <button onClick={() => setPage({ name: 'new' })}>+ New case</button>
        <nav>
          {cases.map((c) => (
            <button key={c.id} className={`case-link ${page.id === c.id ? 'active' : ''}`} onClick={() => setPage({ name: 'case', id: c.id })}>
              <span>{c.title}</span>
              <small>{c.type ?? 'unclassified'} · {c.status.replaceAll('_', ' ')}{c.pending ? ' · approval pending' : ''}</small>
            </button>
          ))}
        </nav>
        {notes.length > 0 && (
          <details>
            <summary>Notifications ({notes.length})</summary>
            {notes.map((n) => <button key={n._id} className="note" onClick={() => setPage({ name: 'case', id: n.caseId })}>{n.text}</button>)}
          </details>
        )}
        <div className="bottom">
          {staff && <button className="secondary" onClick={() => setPage({ name: 'knowledge' })}>Knowledge</button>}
          {staff && <button className="secondary" onClick={() => setPage({ name: 'metrics' })}>Metrics</button>}
          <button className="secondary" onClick={logout}>Sign out</button>
        </div>
      </aside>
      <main>
        {page.name === 'new' && <NewCase staff={staff} onCreated={(id) => { setPage({ name: 'case', id }); refresh(); }} />}
        {page.name === 'case' && <CaseView key={page.id} id={page.id} user={user} />}
        {page.name === 'knowledge' && <Knowledge />}
        {page.name === 'metrics' && <Metrics />}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
