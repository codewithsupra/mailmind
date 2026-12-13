'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiClientError, friendlyError, hasSession, SIGNED_OUT_EVENT, signInUrl, signOut, startDemo } from '../../lib/api';
import { quoted, replySubject } from '../../lib/format';
import type { ComposeInit, LabelInfo, Message, Priority } from '../../lib/types';
import { Compose } from './Compose';
import { MessageList } from './MessageList';
import { AiOverlay, SettingsModal } from './Overlays';
import { Reader } from './Reader';

interface Toast { id: number; text: string; error: boolean }
type Patch = { read?: boolean; starred?: boolean; archived?: boolean; trashed?: boolean };

const FOLDERS: Array<{ id: string; name: string }> = [
  { id: 'INBOX', name: 'Inbox' },
  { id: 'STARRED', name: 'Starred' },
  { id: 'SENT', name: 'Sent' },
  { id: 'DRAFT', name: 'Drafts' },
  { id: 'TRASH', name: 'Trash' },
];

const EMPTY: Record<string, string> = {
  INBOX: 'Nothing here yet. Your mail will appear after the first sync.',
  STARRED: 'No starred messages.',
  SENT: 'Nothing sent yet.',
  DRAFT: 'No drafts.',
  TRASH: 'Trash is empty.',
};

export function MailApp() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  useEffect(() => {
    window.localStorage.removeItem('mailmind.token'); // from before sessions moved to an HttpOnly cookie
    void hasSession().then(setAuthed);
    const gone = (): void => setAuthed(false);
    window.addEventListener(SIGNED_OUT_EVENT, gone);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, gone);
  }, []);
  if (authed === null) return null;
  if (!authed) return <Landing />;
  return <Mail />;
}

function Landing() {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function tryDemo(): Promise<void> {
    setStarting(true);
    setError(null);
    try {
      await startDemo();
      window.location.reload();
    } catch (err) {
      setError(friendlyError(err));
      setStarting(false);
    }
  }
  return (
    <main className="landing">
      <div className="landing-card glass glass-high">
        <h1>Mail<span style={{ color: 'var(--accent-hover)' }}>Mind</span></h1>
        <p style={{ margin: 0 }}>An AI mail client. Your Gmail is kept in your own database, so you can search it by meaning and ask it questions, with every answer pointing back to the emails it came from.</p>
        <ul>
          <li>Read, reply, star, archive, drafts and attachments</li>
          <li>Search by meaning, summaries, reply drafts, priorities</li>
          <li>AI is opt-in and never sends anything for you</li>
        </ul>
        <button className="btn primary" style={{ justifyContent: 'center' }} disabled={starting} onClick={() => void tryDemo()}>{starting ? 'Preparing your demo mailbox…' : 'Try the demo, no sign-in'}</button>
        {error && <div className="banner" role="alert">{error}</div>}
        <span className="muted" style={{ fontSize: 12, marginTop: -8 }}>A private sample mailbox of about 200 emails. Nothing is sent anywhere, and it is deleted after 24 hours.</span>
        <a className="btn" style={{ justifyContent: 'center', textDecoration: 'none', color: 'inherit' }} href={signInUrl()}>Sign in with Google</a>
        <span className="muted" style={{ fontSize: 12 }}>MailMind asks for permission to read, send and organise your Gmail. You can revoke it any time in your Google account.</span>
      </div>
    </main>
  );
}

function Mail() {
  const [folder, setFolder] = useState('INBOX');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Message | null>(null);
  const [labels, setLabels] = useState<LabelInfo[]>([]);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [demo, setDemo] = useState(false);
  const [priorities, setPriorities] = useState<Record<string, { priority: Priority; reason: string }>>({});
  const [compose, setCompose] = useState<ComposeInit | null>(null);
  const [overlay, setOverlay] = useState<null | 'search' | 'ask' | 'digest' | 'settings'>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const toastId = useRef(0);

  const toast = useCallback((text: string, error = false) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  const query = useMemo(() => ({ limit: 25, label: folder, ...(unreadOnly ? { unread: true } : {}) }), [folder, unreadOnly]);

  const loadFirst = useCallback(async () => {
    const mine = ++seq.current;
    setChecked(new Set());
    anchor.current = null;
    setLoading(true);
    setListError(null);
    try {
      const res = await api<{ messages: Message[]; nextCursor: string | null }>('GET', '/messages', undefined, query);
      if (mine !== seq.current) return;
      setMessages(res.messages);
      setCursor(res.nextCursor);
    } catch (err) {
      if (mine === seq.current) setListError(friendlyError(err));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [query]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore || loading) return;
    const mine = seq.current;
    setLoadingMore(true);
    try {
      const res = await api<{ messages: Message[]; nextCursor: string | null }>('GET', '/messages', undefined, { ...query, cursor });
      if (mine !== seq.current) return;
      setMessages((m) => [...m, ...res.messages.filter((n) => !m.some((o) => o.id === n.id))]);
      setCursor(res.nextCursor);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'CURSOR_INVALID') void loadFirst();
      else setListError(friendlyError(err));
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, loading, query, loadFirst]);

  const refreshLabels = useCallback(() => {
    api<{ labels: LabelInfo[] }>('GET', '/labels').then((r) => setLabels(r.labels)).catch(() => undefined);
  }, []);

  useEffect(() => void loadFirst(), [loadFirst]);
  useEffect(() => {
    refreshLabels();
    api<{ settings: { aiEnabled: boolean; demo: boolean } }>('GET', '/settings')
      .then((r) => {
        setAiEnabled(r.settings.aiEnabled);
        setDemo(r.settings.demo);
      })
      .catch(() => undefined);
  }, [refreshLabels]);

  const replaceMessage = useCallback((m: Message) => {
    setMessages((list) => list.map((x) => (x.id === m.id ? m : x)));
    setSelected((s) => (s?.id === m.id ? m : s));
  }, []);

  const act = useCallback(
    async (m: Message, patch: Patch) => {
      const before = m;
      const optimistic: Message = { ...m, ...(patch.read !== undefined ? { isRead: patch.read } : {}) };
      if (patch.read !== undefined) replaceMessage(optimistic);
      try {
        const { message } = await api<{ message: Message }>('PATCH', `/messages/${encodeURIComponent(m.id)}`, patch);
        if (patch.archived || patch.trashed) {
          setMessages((l) => l.filter((x) => x.id !== m.id));
          setSelected((s) => (s?.id === m.id ? null : s));
          toast(patch.trashed ? 'Moved to trash' : 'Archived');
        } else if (patch.starred !== undefined && folder === 'STARRED' && !patch.starred) {
          setMessages((l) => l.filter((x) => x.id !== m.id));
          replaceMessage(message);
        } else {
          replaceMessage(message);
        }
        refreshLabels();
      } catch (err) {
        replaceMessage(before);
        if (err instanceof ApiClientError && err.code === 'NOT_FOUND') {
          setSelected(null);
          void loadFirst();
        } else toast(friendlyError(err), true);
      }
    },
    [folder, loadFirst, refreshLabels, replaceMessage, toast],
  );

  const check = useCallback(
    (m: Message, shift: boolean) => {
      const anchorId = anchor.current; // read now: the updater below runs after anchor moves
      setChecked((prev) => {
        const next = new Set(prev);
        const from = anchorId ? messages.findIndex((x) => x.id === anchorId) : -1;
        const to = messages.findIndex((x) => x.id === m.id);
        if (shift && from >= 0 && to >= 0) {
          const [a, b] = from < to ? [from, to] : [to, from];
          for (let i = a; i <= b; i++) next.add(messages[i]!.id);
        } else if (next.has(m.id)) next.delete(m.id);
        else next.add(m.id);
        return next;
      });
      anchor.current = m.id;
    },
    [messages],
  );

  const bulk = useCallback(
    async (kind: 'read' | 'unread' | 'star' | 'archive' | 'trash') => {
      const targets = messages.filter((m) => checked.has(m.id));
      if (targets.length === 0) return;
      const ids = targets.map((m) => m.id);
      const failed = new Set<string>();
      try {
        if (kind === 'read' || kind === 'unread') {
          for (let i = 0; i < ids.length; i += 100) {
            const res = await api<{ results: Array<{ id: string; ok: boolean }> }>('POST', `/messages/${kind}`, { ids: ids.slice(i, i + 100) });
            res.results.filter((r) => !r.ok).forEach((r) => failed.add(r.id));
          }
        } else {
          const patch: Patch = kind === 'star' ? { starred: !targets.every((m) => m.labelIds.includes('STARRED')) } : kind === 'archive' ? { archived: true } : { trashed: true };
          const settled = await Promise.allSettled(targets.map((m) => api('PATCH', `/messages/${encodeURIComponent(m.id)}`, patch)));
          settled.forEach((r, i) => r.status === 'rejected' && failed.add(ids[i]!));
        }
      } catch (err) {
        toast(friendlyError(err), true);
        return;
      }
      const done = ids.filter((id) => !failed.has(id));
      if (failed.size) toast(`${failed.size} of ${ids.length} could not be updated`, true);
      else toast(`${done.length} ${done.length === 1 ? 'message' : 'messages'} updated`);
      setChecked(new Set(failed));
      if (done.length) {
        if (kind === 'archive' || kind === 'trash') {
          setMessages((l) => l.filter((x) => !done.includes(x.id)));
          setSelected((s) => (s && done.includes(s.id) ? null : s));
        } else void loadFirst();
        refreshLabels();
      }
    },
    [messages, checked, toast, loadFirst, refreshLabels],
  );

  const open = useCallback(
    (m: Message) => {
      setSelected(m);
      if (!m.isRead) void act(m, { read: true });
    },
    [act],
  );

  const reply = useCallback((m: Message, aiText?: string) => {
    const body = `${aiText ? `${aiText}` : ''}${quoted(m)}`;
    setCompose({
      to: m.from?.email ?? '',
      subject: replySubject(m.subject),
      body: aiText ? body : `\n${body}`,
      threadId: m.threadId,
      inReplyTo: m.messageIdHeader ?? undefined,
      replyingTo: m.from?.name || m.from?.email || 'sender',
    });
  }, []);

  const editDraft = useCallback((m: Message) => {
    setCompose({
      to: m.to.map((a) => a.email).join(', '),
      cc: m.cc.map((a) => a.email).join(', '),
      bcc: m.bcc.map((a) => a.email).join(', '),
      subject: m.subject ?? '',
      body: m.text ?? m.snippet,
      draftId: m.draftId ?? undefined,
      threadId: m.threadId,
      attachments: m.attachments,
    });
  }, []);

  const triage = useCallback(async () => {
    try {
      const res = await api<{ items: Array<{ id: string; priority: Priority; reason: string }> }>('POST', '/ai/triage', {});
      setPriorities(Object.fromEntries(res.items.map((i) => [i.id, { priority: i.priority, reason: i.reason }])));
      setOverlay(null);
      setFolder('INBOX');
      setUnreadOnly(true);
      toast(res.items.length ? 'Unread mail prioritized' : 'No unread mail to prioritize');
    } catch (err) {
      toast(friendlyError(err), true);
    }
  }, [toast]);

  const setAi = useCallback(
    async (enabled: boolean) => {
      try {
        await api('PATCH', '/settings', { aiEnabled: enabled });
        setAiEnabled(enabled);
        toast(enabled ? 'AI on. Indexing your recent mail in the background.' : 'AI off. Stored fingerprints deleted.');
      } catch (err) {
        toast(friendlyError(err), true);
      }
    },
    [toast],
  );

  // Keyboard shortcuts (ignored while typing or when a dialog is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable || overlay || compose || e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          setOverlay('search');
        }
        return;
      }
      const index = selected ? messages.findIndex((m) => m.id === selected.id) : -1;
      const go = (i: number): void => {
        const m = messages[i];
        if (m) {
          open(m);
          document.querySelector(`[data-id="${CSS.escape(m.id)}"]`)?.scrollIntoView({ block: 'nearest' });
        }
      };
      if (['j', 'k', 'c', '/', 'r', 'e', '#', 'u', 'x'].includes(e.key)) e.preventDefault(); // never type the shortcut into a field it opens
      if (e.key === 'j') go(index + 1);
      else if (e.key === 'k') go(Math.max(index - 1, 0));
      else if (e.key === 'c') setCompose({});
      else if (e.key === '/') setOverlay('search');
      else if (selected && e.key === 'r') reply(selected);
      else if (selected && e.key === 'e') void act(selected, { archived: true });
      else if (selected && e.key === '#') void act(selected, { trashed: true });
      else if (selected && e.key === 'u') void act(selected, { read: false });
      else if (e.key === 'Escape' && checked.size > 0) setChecked(new Set());
      else if (selected && e.key === 'x') check(selected, false);
      else if (selected && e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [messages, selected, overlay, compose, checked, check, open, reply, act]);

  const countOf = (id: string): number | null => {
    const l = labels.find((x) => x.id === id);
    if (!l) return null;
    return id === 'DRAFT' || id === 'SENT' || id === 'TRASH' ? null : l.messagesUnread || null;
  };
  const userLabels = labels.filter((l) => l.kind === 'user');

  const title = FOLDERS.find((f) => f.id === folder)?.name ?? userLabels.find((l) => l.id === folder)?.name ?? folder;

  return (
    <div className="shell">
      {demo && (
        <div className="demo-bar" role="status">
          <span>You are in the <strong>demo mailbox</strong>: sample mail, nothing is really sent, it resets after 24 hours.</span>
          <button className="btn small primary" onClick={() => void signOut().then(() => { window.location.href = signInUrl(); })}>Use my own Gmail</button>
        </div>
      )}
    <div className="app" data-reading={selected !== null}>
      <nav className="pane glass sidebar" aria-label="Folders">
        <div className="brand">Mail<span>Mind</span></div>
        <div className="nav">
          <button className="btn primary" style={{ justifyContent: 'center', marginBottom: 6 }} onClick={() => setCompose({})}>✎ Compose <kbd>c</kbd></button>
          {FOLDERS.map((f) => (
            <button key={f.id} aria-current={folder === f.id} onClick={() => { setFolder(f.id); setSelected(null); }}>
              <span>{f.name}</span>
              {countOf(f.id) !== null && <span className="count">{countOf(f.id)}</span>}
            </button>
          ))}
          {userLabels.length > 0 && <div className="nav-sep">Labels</div>}
          {userLabels.map((l) => (
            <button key={l.id} aria-current={folder === l.id} onClick={() => { setFolder(l.id); setSelected(null); }}>
              <span>{l.name}</span>
              {l.messagesUnread > 0 && <span className="count">{l.messagesUnread}</span>}
            </button>
          ))}
        </div>
        <div className="sidebar-foot">
          <button className="btn" onClick={() => setOverlay('search')}>✦ Search & ask <kbd>/</kbd></button>
          <button className="btn ghost" onClick={() => setOverlay('settings')}>⚙ Settings</button>
        </div>
      </nav>

      <section className={`pane glass list-pane${checked.size > 0 ? ' selecting' : ''}`} aria-label={`${title} messages`}>
        <div className="pane-head" style={{ justifyContent: 'space-between' }}>
          {checked.size > 0 ? (
            <div className="bulk-bar" role="toolbar" aria-label="Bulk actions">
              <strong aria-live="polite">{checked.size} selected</strong>
              <button className="chip" onClick={() => void bulk('read')}>Mark read</button>
              <button className="chip" onClick={() => void bulk('unread')}>Mark unread</button>
              <button className="chip" onClick={() => void bulk('star')}>★ Star</button>
              <button className="chip" onClick={() => void bulk('archive')}>Archive</button>
              <button className="chip" onClick={() => void bulk('trash')}>Trash</button>
              <button className="chip" onClick={() => setChecked(new Set())} aria-label="Clear selection">✕</button>
            </div>
          ) : (<>
          <strong>{title}</strong>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="chip" aria-pressed={unreadOnly} onClick={() => setUnreadOnly((v) => !v)}>Unread</button>
            <button className="chip" onClick={() => (aiEnabled ? void triage() : setOverlay('settings'))} title="Rank unread mail by how much attention it needs">✦ Prioritize</button>
            <button className="chip" onClick={() => void loadFirst()} aria-label="Refresh">↻</button>
          </div>
          </>)}
        </div>
        <div className="pane-body">
          <MessageList
            messages={messages}
            selectedId={selected?.id ?? null}
            loading={loading}
            loadingMore={loadingMore}
            hasMore={cursor !== null}
            error={listError}
            priorities={priorities}
            checked={checked}
            emptyText={unreadOnly ? "You're all caught up." : (EMPTY[folder] ?? 'No messages with this label.')}
            onOpen={open}
            onCheck={check}
            onMore={() => void loadMore()}
            onRetry={() => void loadFirst()}
          />
        </div>
      </section>

      <section className="pane glass reader-pane" aria-label="Message">
        <div className="pane-body">
          {selected ? (
            <Reader
              message={selected}
              aiEnabled={aiEnabled}
              onBack={() => setSelected(null)}
              onReply={reply}
              onAction={(m, p) => void act(m, p)}
              onOpenMessage={(m) => open(m)}
              onEnableAi={() => setOverlay('settings')}
              onToast={toast}
              onEditDraft={editDraft}
            />
          ) : (
            <div className="empty">Select a message to read it.<br /><span style={{ fontSize: 12 }}><kbd>j</kbd> <kbd>k</kbd> move · <kbd>r</kbd> reply · <kbd>e</kbd> archive · <kbd>/</kbd> search · <kbd>c</kbd> compose</span></div>
          )}
        </div>
      </section>

      {compose && (
        <Compose
          init={compose}
          noAttachments={demo}
          onClose={() => setCompose(null)}
          onSent={() => { setCompose(null); if (folder === 'SENT' || folder === 'INBOX') void loadFirst(); refreshLabels(); }}
          onSavedDraft={() => { if (folder === 'DRAFT') void loadFirst(); refreshLabels(); }}
          onToast={toast}
        />
      )}
      {(overlay === 'search' || overlay === 'ask' || overlay === 'digest') && (
        <AiOverlay aiEnabled={aiEnabled} initial={overlay} onClose={() => setOverlay(null)} onOpen={open} onEnableAi={() => setOverlay('settings')} onTriage={() => void triage()} />
      )}
      {overlay === 'settings' && (
        <SettingsModal aiEnabled={aiEnabled} email={null} onClose={() => setOverlay(null)} onToggleAi={(v) => void setAi(v)} onSignOut={() => void signOut().then(() => window.location.reload())} />
      )}

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast${t.error ? ' error' : ''}`}>{t.text}</div>)}
      </div>
    </div>
    </div>
  );
}
