import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

const Section = ({ title, children }) => (
  <section className="card">
    <h3>{title}</h3>
    {children}
  </section>
);

const Bullets = ({ items }) => (items?.length ? <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="muted">None</p>);

export default function CaseView({ id, user }) {
  const [data, setData] = useState(null);
  const [audit, setAudit] = useState(null);
  const [tab, setTab] = useState('overview');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const staff = user.role !== 'requester';
  const can = (role) => user.role === role || user.role === 'admin';

  const load = useCallback(() => api(`/cases/${id}`).then(setData).catch((e) => setError(e.message)), [id]);
  const running = data?.case.agent.status === 'running';

  useEffect(() => {
    load();
    const timer = setInterval(load, running ? 1500 : 5000);
    return () => clearInterval(timer);
  }, [load, running]);

  useEffect(() => {
    if (tab === 'audit') api(`/cases/${id}/audit`).then(setAudit).catch((e) => setError(e.message));
  }, [tab, id, data?.case.updatedAt]);

  const act = async (path, body, method) => {
    setError('');
    try {
      await api(`/cases/${id}${path}`, body, method);
      await load();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  };

  if (!data) return <p className="muted">{error || 'Loading...'}</p>;
  const c = data.case;
  const prd = c.prds.at(-1);
  const pending = c.approvals.filter((a) => a.status === 'pending');
  const conflicts = c.conflicts.filter((x) => x.status === 'open');
  const requirement = (rid) => c.requirements.find((r) => r.id === rid) ?? {};

  const send = async (e) => {
    e.preventDefault();
    if (await act('/messages', { text })) setText('');
  };
  const decide = (a, approve) => {
    const comment = approve ? '' : prompt('Why are you rejecting this?');
    if (comment !== null) act(`/approvals/${a.id}`, { approve, comment });
  };
  const custom = (x) => {
    const statement = prompt('Write the agreed requirement');
    if (statement) act(`/conflicts/${x.id}`, { choice: 'custom', statement });
  };
  const reopen = () => {
    const note = prompt('What is still wrong?');
    if (note !== null) act('/validate', { solved: false, note });
  };
  const correct = () => {
    const correctType = prompt('Correct type (bug, feature, enhancement, configuration, duplicate). Leave empty to keep.');
    if (correctType === null) return;
    const note = prompt('What did the agent get wrong?');
    if (note) act('/feedback', { correctType: correctType.trim() || undefined, note });
  };
  const invite = () => {
    const email = prompt('Email of the stakeholder to add', 'ops@demo.io');
    if (email) act('/participants', { email });
  };

  return (
    <div className="case">
      <div className="chat">
        <header>
          <span className="badge">{c.status.replaceAll('_', ' ')}</span>
          {c.classification && <span className="badge type">{c.classification.type} · {Math.round((c.classification.confidence ?? 0) * 100)}%</span>}
          <button className="secondary" onClick={invite}>Add stakeholder</button>
          {staff && <button className="secondary" onClick={correct}>Correct the AI</button>}
        </header>
        {c.classification && <p className="muted">Why: {c.classification.reason}</p>}
        <div className="messages">
          {data.messages.map((m) => (
            <div key={m._id} className={`message ${m.role === 'agent' ? 'agent' : 'human'}`}>
              <small>{m.authorName}</small>
              <div>{m.text}</div>
            </div>
          ))}
          {running && (
            <p className="muted">
              {c.agent.phase === 'rate_limited'
                ? `OpsAgent is rate limited (${c.agent.detail || 'retrying'})...`
                : c.agent.phase === 'retrying'
                  ? `OpsAgent is retrying (${c.agent.detail || 'temporary error'})...`
                  : 'OpsAgent is working...'}
            </p>
          )}
          {c.agent.status === 'failed' && (
            <p className="error">Run failed: {c.agent.error} <button onClick={() => act('/retry', {})}>Retry</button></p>
          )}
        </div>

        {c.status === 'pending_validation' && (
          <div className="card decision">
            <strong>Does this solve your original problem?</strong>
            <div className="row">
              <button onClick={() => act('/validate', { solved: true })}>Yes, resolved</button>
              <button className="secondary" onClick={reopen}>No, reopen</button>
            </div>
          </div>
        )}
        {['resolved', 'duplicate', 'escalated'].includes(c.status) && <button className="secondary" onClick={reopen}>Reopen</button>}
        {pending.map((a) => (
          <div className="card decision" key={a.id}>
            <strong>Approval needed ({a.role}): {a.summary}</strong>
            {can(a.role) && (
              <div className="row">
                <button onClick={() => decide(a, true)}>Approve</button>
                <button className="secondary" onClick={() => decide(a, false)}>Reject</button>
              </div>
            )}
          </div>
        ))}
        {conflicts.map((x) => (
          <div className="card decision" key={x.id}>
            <strong>Conflict: {x.topic}</strong>
            <p>A ({requirement(x.existingId).by}): {requirement(x.existingId).statement}</p>
            <p>B ({requirement(x.incomingId).by}): {requirement(x.incomingId).statement}</p>
            {can('product') && (
              <div className="row">
                <button onClick={() => act(`/conflicts/${x.id}`, { choice: 'existing' })}>Keep A</button>
                <button onClick={() => act(`/conflicts/${x.id}`, { choice: 'incoming' })}>Take B</button>
                <button className="secondary" onClick={() => custom(x)}>Write merged</button>
              </div>
            )}
          </div>
        ))}
        {error && <p className="error">{error}</p>}
        <form className="composer" onSubmit={send}>
          <textarea rows="2" value={text} onChange={(e) => setText(e.target.value)} placeholder="Reply..." />
          <button disabled={!text.trim()}>Send</button>
        </form>
      </div>

      <div className="panel">
        <div className="tabs">
          {['overview', 'prd', 'tickets', ...(staff ? ['investigation', 'audit'] : [])].map((t) => (
            <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>
          ))}
        </div>

        {tab === 'overview' && (
          <>
            <Section title="Known facts"><Bullets items={c.facts.map((f) => `${f.key}: ${f.value}`)} /></Section>
            <Section title="Requirements"><Bullets items={c.requirements.map((r) => `[${r.status}] ${r.topic}: ${r.statement} (${r.by})`)} /></Section>
            {c.resolution && <Section title="Proposed resolution"><p>{c.resolution.explanation}</p><p><b>Action:</b> {c.resolution.recommendedAction}</p></Section>}
            {c.duplicateOf && <Section title="Duplicate"><p>Linked to case {c.duplicateOf}</p></Section>}
            <Section title="Classification history">
              <Bullets items={c.classificationHistory.map((h) => `${h.from ?? 'none'} → ${h.to} by ${h.by}: ${h.reason}`)} />
            </Section>
          </>
        )}

        {tab === 'prd' && (prd ? (
          <Section title={`${prd.title} (v${prd.version} of ${c.prds.length})`}>
            <h4>Problem</h4><p>{prd.problem}</p>
            <h4>Proposed solution</h4><p>{prd.solution}</p>
            {[['Users', prd.users], ['Current capabilities and dependencies', prd.current_capabilities], ['Alternatives', prd.alternatives],
              ['Edge cases', prd.edge_cases], ['Open questions', prd.open_questions], ['Assumptions', prd.assumptions],
              ['Acceptance criteria', prd.acceptance_criteria], ['Success metrics', prd.success_metrics],
              ['Requirements in this version', prd.requirements.map((r) => `${r.topic}: ${r.statement}`)]].map(([title, items]) => (
                <div key={title}><h4>{title}</h4><Bullets items={items} /></div>
              ))}
          </Section>
        ) : <p className="muted">No PRD yet.</p>)}

        {tab === 'tickets' && (
          <>
            {c.tickets.length === 0 && <p className="muted">No tickets yet. They are created after PRD approval.</p>}
            {c.tickets.map((t) => (
              <Section title={t.title} key={t.id}>
                <p>{t.description}</p>
                {t.dependsOn.length > 0 && <p className="muted">Depends on: {t.dependsOn.join(', ')}</p>}
                {t.blocker && <p className="error">Blocker: {t.blocker}</p>}
                {staff ? (
                  <select value={t.status} onChange={(e) => {
                    const status = e.target.value;
                    const blocker = status === 'blocked' ? prompt('What is blocking it?') ?? '' : '';
                    act(`/tickets/${t.id}`, { status, blocker }, 'PATCH');
                  }}>
                    {['todo', 'in_progress', 'blocked', 'done'].map((s) => <option key={s}>{s}</option>)}
                  </select>
                ) : <span className="badge">{t.status}</span>}
              </Section>
            ))}
          </>
        )}

        {tab === 'investigation' && staff && (
          <>
            {c.escalation && (
              <Section title="Escalation">
                <p><b>{c.escalation.reason}</b></p><pre>{c.escalation.findings}</pre><p>{c.escalation.next_steps}</p>
              </Section>
            )}
            {c.pullRequest && (
              <Section title={`Pull request (${c.pullRequest.mode})`}>
                {c.pullRequest.url && <a href={c.pullRequest.url} target="_blank" rel="noreferrer">{c.pullRequest.url}</a>}
                <pre>{c.pullRequest.body}</pre>
                {can('engineer') && c.status === 'in_progress' && <button onClick={() => act('/deployed', {})}>Mark as deployed</button>}
              </Section>
            )}
            {c.attempts?.map((a) => (
              <Section title={`Fix attempt ${a.n}: ${a.passed ? 'passed' : `failed at ${a.stage}`}`} key={a.n}>
                {a.injectedFault && <p className="error">Fault injection was on for this attempt.</p>}
                <p>{a.hypothesis}</p>
                {a.edits.map((e, i) => <pre key={i}>{`${a.file}\n- ${e.find}\n+ ${e.replace}`}</pre>)}
                <details><summary>Regression test</summary><pre>{a.regressionTest}</pre></details>
                {a.output && <details><summary>Output</summary><pre>{a.output}</pre></details>}
              </Section>
            ))}
            <Section title="Evidence">
              {c.evidence?.length ? c.evidence.map((e, i) => <details key={i}><summary>{e.summary}</summary><pre>{e.result}</pre></details>) : <p className="muted">None yet</p>}
            </Section>
          </>
        )}

        {tab === 'audit' && audit && (
          <Section title={audit.integrity.valid ? `Audit trail (hash chain verified, ${audit.integrity.count} events)` : `AUDIT CHAIN BROKEN at event ${audit.integrity.brokenAt}`}>
            {audit.events.map((e) => (
              <details key={e._id}>
                <summary>{e.seq}. {e.at.slice(11, 19)} {e.actor}: {e.type} {e.data?.name ?? ''}</summary>
                <pre>{JSON.stringify(e.data, null, 2)}</pre>
              </details>
            ))}
          </Section>
        )}
      </div>
    </div>
  );
}
