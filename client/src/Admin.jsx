import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

export function Knowledge() {
  const [items, setItems] = useState([]);
  const [form, setForm] = useState({ kind: 'business_rule', title: '', body: '' });
  const load = useCallback(() => api('/knowledge').then(setItems), []);
  useEffect(() => { load(); }, [load]);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const add = async (e) => {
    e.preventDefault();
    await api('/knowledge', form);
    setForm({ ...form, title: '', body: '' });
    load();
  };
  const toggle = async (k) => {
    await api(`/knowledge/${k._id}`, { status: k.status === 'active' ? 'outdated' : 'active' }, 'PATCH');
    load();
  };
  return (
    <div className="page">
      <h2>Knowledge base</h2>
      <form className="card" onSubmit={add}>
        <select value={form.kind} onChange={set('kind')}>
          {['business_rule', 'doc', 'past_case', 'prd', 'feedback'].map((k) => <option key={k}>{k}</option>)}
        </select>
        <input placeholder="Title" value={form.title} onChange={set('title')} />
        <textarea placeholder="Content" rows="3" value={form.body} onChange={set('body')} />
        <button disabled={!form.title || !form.body}>Add</button>
      </form>
      {items.map((k) => (
        <div className={`card ${k.status}`} key={k._id}>
          <span className="badge">{k.kind}</span> <b>{k.title}</b>
          <p>{k.body}</p>
          <button className="secondary" onClick={() => toggle(k)}>{k.status === 'active' ? 'Mark outdated' : 'Restore'}</button>
        </div>
      ))}
    </div>
  );
}

export function Metrics() {
  const [m, setM] = useState(null);
  const [sent, setSent] = useState(null);
  useEffect(() => { api('/metrics').then(setM); }, []);
  if (!m) return <p className="muted">Loading...</p>;
  const { byStatus, ...numbers } = m;
  return (
    <div className="page">
      <h2>Quality, latency and cost</h2>
      <div className="stats">
        {Object.entries(numbers).map(([k, v]) => <div className="card" key={k}><small>{k}</small><strong>{v}</strong></div>)}
      </div>
      <div className="card"><h3>Cases by status</h3>{Object.entries(byStatus).map(([k, v]) => <p key={k}>{k}: {v}</p>)}</div>
      <button onClick={() => api('/followups/run', { now: true }).then((r) => setSent(r.sent))}>Run follow-ups now</button>
      {sent !== null && <p>{sent} follow-ups sent.</p>}
    </div>
  );
}
