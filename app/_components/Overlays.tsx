'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiClientError, friendlyError, streamPost } from '../../lib/api';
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
interface Source { number: number; message: Message }
interface ChatTurn { question: string; answer: string; sources: Source[]; citations: number[]; done: boolean; error: string | null }

/** Renders [n] markers in a streamed answer as buttons that open the cited email. */
function AnswerText({ turn, onOpen }: { turn: ChatTurn; onOpen(m: Message): void }) {
  const parts = turn.answer.split(/(\[\d{1,2}\])/g);
  return (
    <div style={{ whiteSpace: 'pre-wrap' }}>
      {parts.map((part, i) => {
        const n = /^\[(\d{1,2})\]$/.exec(part)?.[1];
        const source = n ? turn.sources.find((s) => s.number === Number(n)) : undefined;
        return source ? <button key={i} className="cite" aria-label={`Open source ${n}: ${subjectOf(source.message)}`} onClick={() => onOpen(source.message)}>{n}</button> : <span key={i}>{part}</span>;
      })}
      {!turn.done && !turn.error && <span className="caret" aria-hidden="true" />}
    </div>
  );
}
interface Topic { title: string; summary: string; messageIds: string[] }

export function AiOverlay({ aiEnabled, initial, onClose, onOpen, onEnableAi, onTriage }: { aiEnabled: boolean; initial: Mode; onClose(): void; onOpen(m: Message): void; onEnableAi(): void; onTriage(): void }) {
  const [mode, setMode] = useState<Mode>(initial);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const abort = useRef<AbortController | null>(null);
  const [topics, setTopics] = useState<Topic[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), [mode]);
  useEffect(() => () => abort.current?.abort(), []);

  function patch(index: number, change: Partial<ChatTurn>): void {
    setTurns((all) => all.map((turn, i) => (i === index ? { ...turn, ...change } : turn)));
  }

  async function chat(question: string): Promise<void> {
    const history = turns.filter((t) => t.done && !t.error).slice(-4).flatMap((t) => [{ role: 'user', content: t.question }, { role: 'assistant', content: t.answer }]);
    const index = turns.length;
    setTurns((all) => [...all, { question, answer: '', sources: [], citations: [], done: false, error: null }]);
    setQ('');
    setBusy(true);
    const controller = new AbortController();
    abort.current = controller;
    let text = '';
    try {
      await streamPost('/ai/chat', { question, history }, (e) => {
        const data = e.data as Record<string, unknown>;
        if (e.event === 'sources') patch(index, { sources: data.sources as Source[] });
        if (e.event === 'token') { text += String(data.text); patch(index, { answer: text }); }
        if (e.event === 'done') patch(index, { done: true, citations: data.citations as number[] });
        if (e.event === 'error') patch(index, { done: true, error: friendlyError(new ApiClientError(String(data.code), String(data.message), 502)) });
      }, controller.signal);
      patch(index, { done: true });
    } catch (err) {
      if (controller.signal.aborted) patch(index, { done: true });
      else patch(index, { done: true, error: friendlyError(err) });
    } finally {
      setBusy(false);
    }
  }

  async function run(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      if (mode === 'search') setResults((await api<{ results: SearchResult[] }>('GET', '/search', undefined, { q: q.trim(), limit: 10 })).results);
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
            <form className="pane-head" onSubmit={(e) => { e.preventDefault(); if (!q.trim() || busy) return; if (mode === 'ask') void chat(q.trim()); else void run(); }}>
              <input ref={input} className="input" aria-label={mode === 'search' ? 'Search your mail' : 'Ask a question'} placeholder={mode === 'search' ? 'e.g. flight confirmation for next month' : 'e.g. when is the dinner with Ada?'} value={q} onChange={(e) => setQ(e.target.value)} maxLength={500} />
              <button className="btn primary" disabled={busy || !q.trim()}>{busy && mode === 'search' ? '…' : mode === 'search' ? 'Search' : 'Ask'}</button>
              {mode === 'ask' && busy && <button type="button" className="btn" onClick={() => abort.current?.abort()}>Stop</button>}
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
            {mode === 'ask' && turns.length === 0 && <div className="empty">Ask anything about your mail. Answers stream in and point to the emails they came from.</div>}
            {mode === 'ask' && turns.map((turn, i) => (
              <div key={i} className="panel">
                <div className="muted" style={{ fontSize: 12 }}>You asked</div>
                <div style={{ marginBottom: 8 }}>{turn.question}</div>
                <h3>✦ Answer</h3>
                {turn.answer === '' && !turn.error && !turn.done && <div className="muted">Reading your mail…</div>}
                <AnswerText turn={turn} onOpen={(m) => { onOpen(m); onClose(); }} />
                {turn.error && <div className="banner" role="alert">{turn.error}</div>}
                {turn.citations.length > 0 && <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>Sources</div>}
                {turn.citations.map((n) => {
                  const s = turn.sources.find((x) => x.number === n);
                  return s ? (
                    <button key={n} className="hit" onClick={() => { onOpen(s.message); onClose(); }}>
                      <strong>[{n}] {subjectOf(s.message)}</strong> <span className="muted">· {senderName(s.message.from)}</span>
                    </button>
                  ) : null;
                })}
              </div>
            ))}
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
