'use client';

import { useEffect, useRef } from 'react';
import { senderName, shortDate, subjectOf } from '../../lib/format';
import type { Message, Priority } from '../../lib/types';

interface Props {
  messages: Message[];
  selectedId: string | null;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  priorities: Record<string, { priority: Priority; reason: string }>;
  checked: ReadonlySet<string>;
  emptyText: string;
  onOpen(m: Message): void;
  onCheck(m: Message, shift: boolean): void;
  onMore(): void;
  onRetry(): void;
}

export function MessageList({ messages, selectedId, loading, loadingMore, hasMore, error, priorities, checked, emptyText, onOpen, onCheck, onMore, onRetry }: Props) {
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver((entries) => entries[0]?.isIntersecting && onMore(), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, onMore, messages.length]);

  if (loading) return <div aria-busy="true" aria-label="Loading messages">{Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton" />)}</div>;

  return (
    <div role="listbox" aria-label="Messages">
      {error && (
        <div className="banner" role="alert">
          <span>{error}</span>
          <button className="btn small" onClick={onRetry}>Retry</button>
        </div>
      )}
      {!error && messages.length === 0 && <div className="empty">{emptyText}</div>}
      {messages.map((m) => {
        const p = priorities[m.id];
        return (
          <div key={m.id} className={`row-wrap${checked.has(m.id) ? ' checked' : ''}`}>
          <input
            type="checkbox"
            className="row-check"
            aria-label={`Select message from ${senderName(m.from)}: ${subjectOf(m)}`}
            checked={checked.has(m.id)}
            onChange={() => undefined}
            onClick={(e) => onCheck(m, e.shiftKey)}
          />
          <button
            role="option"
            aria-selected={m.id === selectedId}
            className={`row${m.isRead ? '' : ' unread'}`}
            data-id={m.id}
            onClick={() => onOpen(m)}
          >
            <span className="lead" aria-hidden="true">
              {!m.isRead && <span className="dot" />}
              {m.labelIds.includes('STARRED') && <span className="star">★</span>}
            </span>
            <span className="main">
              <span className="line">
                <span className="from">{senderName(m.from)}{m.labelIds.includes('DRAFT') ? ' · draft' : ''}</span>
                <span className="when">{shortDate(m.internalDate)}</span>
              </span>
              <span className="line"><span className="subject">{subjectOf(m)}</span>{m.attachments.length > 0 && <span aria-label="Has attachments">📎</span>}</span>
              <span className="snippet" style={{ display: 'block' }}>{m.snippet}</span>
              {p && <span className={`badge ${p.priority}`} title={p.reason}>{p.priority}{p.reason ? ` · ${p.reason}` : ''}</span>}
              {!m.isRead && <span className="sr-only">Unread</span>}
            </span>
          </button>
          </div>
        );
      })}
      {loadingMore && <div className="empty" role="status">Loading…</div>}
      <div ref={sentinel} style={{ height: 1 }} />
    </div>
  );
}
