'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, friendlyError } from '../../lib/api';
import { senderName, subjectOf } from '../../lib/format';
import type { Message, SearchResult } from '../../lib/types';

function Modal({ label, onClose, children }: { label: string; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal glass" role="dialog" aria-modal="true" aria-label={label}>{children}</div>
    </div>
  );
}

type Mode = 'search' | 'ask' | 'digest';
interface Answer { answer: string; citations: Array<{ number: number; message: Message }> }
interface Topic { title: string; summary: string; messageIds: string[] }

export function AiOverlay({ aiEnabled, initial, onClose, onOpen, onEnableAi, onTriage }: { aiEnabled: boolean; initial: Mode; onClose(): void; onOpen(m: Message): void; onEnableAi(): void; onTriage(): void }) {
  const [mode, setMode] = useState<Mode>(initial);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [topics, setTopics] = useState<Topic[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), [mode]);

  async function run(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      if (mode === 'search') setResults((await api<{ results: SearchResult[] }>('GET', '/search', undefined, { q: q.trim(), limit: 10 })).results);
      if (mode === 'ask') setAnswer(await api<Answer>('POST', '/ai/ask', { question: q.trim() }));
      if (mode === 'digest') setTopics((await api<{ topics: Topic[] }>('POST', '/ai/digest', {})).topics);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label="AI search and assistant" onClose={onClose}>
      <div className="tabs" role="tablist">
        {(['search', 'ask', 'digest'] as const).map((m) => (
          <button key={m} role="tab" className="tab" aria-selected={mode === m} onClick={() => { setMode(m); setError(null); }}>
            {m === 'search' ? 'Search by meaning' : m === 'ask' ? 'Ask your mailbox' : 'Digest'}
          </button>
        ))}
      </div>
      {!aiEnabled ? (
        <div className="modal-body">
          <p>AI features are off. When on, your mail is turned into numeric fingerprints inside your own Supabase project, and short excerpts go to Claude only when you ask a question.</p>
          <button className="btn primary" onClick={onEnableAi}>Review and turn on</button>
        </div>
      ) : (
        <>
          {mode !== 'digest' ? (
            <form className="pane-head" onSubmit={(e) => { e.preventDefault(); if (q.trim()) void run(); }}>
              <input ref={input} className="input" aria-label={mode === 'search' ? 'Search your mail' : 'Ask a question'} placeholder={mode === 'search' ? 'e.g. flight confirmation for next month' : 'e.g. when is the dinner with Ada?'} value={q} onChange={(e) => setQ(e.target.value)} maxLength={500} />
              <button className="btn primary" disabled={busy || !q.trim()}>{busy ? '…' : mode === 'search' ? 'Search' : 'Ask'}</button>
            </form>
          ) : (
            <div className="pane-head">
              <button className="btn primary" disabled={busy} onClick={() => void run()}>{busy ? 'Reading your inbox…' : 'Digest the latest 25 inbox messages'}</button>
              <button className="btn" onClick={onTriage}>Prioritize unread</button>
            </div>
          )}
          <div className="modal-body" aria-live="polite">
            {error && <div className="banner" role="alert">{error}</div>}
            {mode === 'search' && results?.length === 0 && <div className="empty">No close matches. Newly synced mail takes a moment to be indexed.</div>}
            {mode === 'search' && results?.map((r) => (
              <button key={r.message.id} className="hit" onClick={() => { onOpen(r.message); onClose(); }}>
                <div><strong>{subjectOf(r.message)}</strong> <span className="score">{Math.round(r.score * 100)}% match</span></div>
                <div className="muted">{senderName(r.message.from)}</div>
                <div style={{ fontSize: 12, marginTop: 4 }}>{r.excerpt.slice(0, 220)}{r.excerpt.length > 220 ? '…' : ''}</div>
              </button>
            ))}
            {mode === 'ask' && answer && (
              <>
                <div className="panel"><h3>✦ Answer</h3><div style={{ whiteSpace: 'pre-wrap' }}>{answer.answer}</div></div>
                {answer.citations.length > 0 && <div className="muted" style={{ fontSize: 12 }}>Sources</div>}
                {answer.citations.map((c) => (
                  <button key={c.number} className="hit" onClick={() => { onOpen(c.message); onClose(); }}>
                    <strong>[{c.number}] {subjectOf(c.message)}</strong> <span className="muted">· {senderName(c.message.from)}</span>
                  </button>
                ))}
              </>
            )}
            {mode === 'digest' && topics?.length === 0 && <div className="empty">Nothing to digest yet.</div>}
            {mode === 'digest' && topics?.map((t) => (
              <div key={t.title} className="panel"><h3>{t.title}</h3><div>{t.summary}</div><div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{t.messageIds.length} message{t.messageIds.length === 1 ? '' : 's'}</div></div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

export function SettingsModal({ aiEnabled, email, onClose, onToggleAi, onSignOut }: { aiEnabled: boolean; email: string | null; onClose(): void; onToggleAi(next: boolean): void; onSignOut(): void }) {
  return (
    <Modal label="Settings" onClose={onClose}>
      <div className="modal-body">
        <h2 style={{ margin: 0, fontSize: 16 }}>Settings</h2>
        {email && <div className="muted">Signed in as {email}</div>}
        <div className="panel">
          <h3>AI features</h3>
          <p style={{ margin: '0 0 8px' }}>Search by meaning, summaries, reply drafts, priorities and questions about your mail. Off by default.</p>
          <ul className="muted" style={{ fontSize: 12 }}>
            <li>Turning on indexes your 200 newest messages and every new one, as numeric fingerprints in your own database.</li>
            <li>Only when you press an AI button, short excerpts of the relevant emails are sent to Claude (Anthropic) to answer.</li>
            <li>Nothing is sent or changed automatically, and drafts are never sent without you.</li>
            <li>Turning off deletes the fingerprints. Your mail stays.</li>
          </ul>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
            <input type="checkbox" checked={aiEnabled} onChange={(e) => onToggleAi(e.target.checked)} />
            {aiEnabled ? 'AI features are on' : 'Turn on AI features'}
          </label>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={onSignOut}>Sign out</button>
          <button className="btn ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
