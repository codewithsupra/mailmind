'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, downloadAttachment, friendlyError } from '../../lib/api';
import { fileSize, formatAddress, longDate, senderName, subjectOf } from '../../lib/format';
import type { Message, SearchResult } from '../../lib/types';
import { EmailFrame } from './EmailFrame';

interface Summary {
  summary: string;
  actionItems: Array<{ task: string; owner: string | null; due: string | null }>;
}

interface Props {
  message: Message;
  aiEnabled: boolean;
  onBack(): void;
  onReply(m: Message, aiText?: string): void;
  onAction(m: Message, patch: { read?: boolean; starred?: boolean; archived?: boolean; trashed?: boolean }): void;
  onOpenMessage(m: Message): void;
  onEnableAi(): void;
  onToast(text: string, error?: boolean): void;
  onEditDraft(m: Message): void;
}

export function Reader({ message, aiEnabled, onBack, onReply, onAction, onOpenMessage, onEnableAi, onToast, onEditDraft }: Props) {
  const [thread, setThread] = useState<Message[]>([message]);
  const [open, setOpen] = useState<Set<string>>(new Set([message.id]));
  const [summary, setSummary] = useState<Summary | null>(null);
  const [related, setRelated] = useState<SearchResult[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setThread([message]);
    setSummary(null);
    setRelated(null);
    setOpen(new Set([message.id]));
    api<{ messages: Message[] }>('GET', `/threads/${encodeURIComponent(message.threadId)}`)
      .then((r) => {
        if (live && r.messages.length > 0) setThread(r.messages);
      })
      .catch(() => undefined); // the stored message is already on screen
    return () => {
      live = false;
    };
  }, [message.id, message.threadId]);

  const starred = message.labelIds.includes('STARRED');
  const isDraft = message.draftId !== null;

  const ai = useCallback(
    async (kind: 'summary' | 'reply' | 'related') => {
      if (!aiEnabled) return onEnableAi();
      setBusy(kind);
      try {
        if (kind === 'summary') setSummary(await api<Summary>('POST', `/threads/${encodeURIComponent(message.threadId)}/summary`, {}));
        if (kind === 'related') setRelated((await api<{ results: SearchResult[] }>('GET', `/messages/${encodeURIComponent(message.id)}/related`, undefined, { limit: 5 })).results);
        if (kind === 'reply') onReply(message, (await api<{ draft: { text: string } }>('POST', `/messages/${encodeURIComponent(message.id)}/draft-reply`, {})).draft.text);
      } catch (err) {
        onToast(friendlyError(err), true);
      } finally {
        setBusy(null);
      }
    },
    [aiEnabled, message, onEnableAi, onReply, onToast],
  );

  return (
    <div className="reader-body">
      <button className="btn small back" onClick={onBack}>← Back</button>
      <h2 className="reader-subject">{subjectOf(message)}</h2>
      <div className="toolbar" role="toolbar" aria-label="Message actions">
        {isDraft ? <button className="btn small primary" onClick={() => onEditDraft(message)}>Edit draft</button> : <button className="btn small" onClick={() => onReply(message)}>↩ Reply <kbd>r</kbd></button>}
        <button className="btn small" aria-pressed={starred} onClick={() => onAction(message, { starred: !starred })}>{starred ? '★ Starred' : '☆ Star'}</button>
        <button className="btn small" onClick={() => onAction(message, { archived: true })}>Archive <kbd>e</kbd></button>
        <button className="btn small" onClick={() => onAction(message, { read: false })}>Mark unread <kbd>u</kbd></button>
        <button className="btn small danger" onClick={() => onAction(message, { trashed: true })}>Trash <kbd>#</kbd></button>
        <span className="muted" style={{ alignSelf: 'center' }}>·</span>
        <button className="btn small" disabled={busy !== null} onClick={() => ai('summary')}>{busy === 'summary' ? 'Summarizing…' : '✦ Summarize'}</button>
        {!isDraft && <button className="btn small" disabled={busy !== null} onClick={() => ai('reply')}>{busy === 'reply' ? 'Drafting…' : '✦ Draft reply'}</button>}
        <button className="btn small" disabled={busy !== null} onClick={() => ai('related')}>{busy === 'related' ? 'Finding…' : '✦ Related'}</button>
      </div>

      {summary && (
        <section className="panel" aria-label="AI summary">
          <h3>✦ Summary</h3>
          <div>{summary.summary}</div>
          {summary.actionItems.length > 0 && (
            <ul>{summary.actionItems.map((a, i) => <li key={i}>{a.task}{a.owner ? ` — ${a.owner}` : ''}{a.due ? ` (${a.due})` : ''}</li>)}</ul>
          )}
        </section>
      )}
      {related && (
        <section className="panel" aria-label="Related messages">
          <h3>✦ Related</h3>
          {related.length === 0 && <div className="muted">Nothing similar yet.</div>}
          {related.map((r) => (
            <button key={r.message.id} className="hit" style={{ marginTop: 6 }} onClick={() => onOpenMessage(r.message)}>
              <div><strong>{subjectOf(r.message)}</strong> <span className="score">{Math.round(r.score * 100)}%</span></div>
              <div className="muted">{senderName(r.message.from)}</div>
            </button>
          ))}
        </section>
      )}

      {thread.map((m) => {
        const expanded = open.has(m.id) || m.id === message.id;
        return (
          <article key={m.id} className="msg">
            <button className="msg-head" aria-expanded={expanded} onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; })}>
              <span><strong>{senderName(m.from)}</strong>{m.from?.name ? <span className="muted"> &lt;{m.from.email}&gt;</span> : null}</span>
              <span className="muted">{longDate(m.date ?? m.internalDate)}</span>
            </button>
            {expanded ? (
              <>
                <div className="msg-meta">
                  to {m.to.map(formatAddress).join(', ') || '—'}
                  {m.cc.length > 0 && <> · cc {m.cc.map(formatAddress).join(', ')}</>}
                </div>
                <div className="msg-body">
                  {m.html ? <EmailFrame html={m.html} /> : <pre className="msg-text">{m.text ?? m.snippet}</pre>}
                </div>
                {m.attachments.length > 0 && (
                  <div className="attachments">
                    {m.attachments.map((a) => (
                      <button key={a.id} className="pill" onClick={() => downloadAttachment(m.id, a.id, a.filename).catch((e: unknown) => onToast(friendlyError(e), true))}>
                        📎 {a.filename} <span className="muted">{fileSize(a.sizeBytes)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="msg-meta">{m.snippet}</div>
            )}
          </article>
        );
      })}
    </div>
  );
}
