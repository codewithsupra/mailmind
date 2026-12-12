'use client';

import { useEffect, useRef, useState } from 'react';
import { api, ApiClientError, friendlyError, uploadAttachment } from '../../lib/api';
import { fileSize, isEmail, parseRecipients } from '../../lib/format';
import type { AttachmentInfo, ComposeInit, Message } from '../../lib/types';

interface Props {
  init: ComposeInit;
  onClose(): void;
  onSent(m: Message): void;
  onSavedDraft(m: Message): void;
  onToast(text: string, error?: boolean): void;
  /** The demo mailbox takes no file uploads. */
  noAttachments?: boolean;
}

interface Pending {
  key: string;
  filename: string;
  sizeBytes: number;
  attachmentId?: string;
  error?: string;
}

export function Compose({ init, onClose, onSent, onSavedDraft, onToast, noAttachments }: Props) {
  const [to, setTo] = useState(init.to ?? '');
  const [cc, setCc] = useState(init.cc ?? '');
  const [bcc, setBcc] = useState(init.bcc ?? '');
  const [subject, setSubject] = useState(init.subject ?? '');
  const [body, setBody] = useState(init.body ?? '');
  const [showCc, setShowCc] = useState(Boolean(init.cc || init.bcc));
  const [draftId, setDraftId] = useState(init.draftId);
  const [threadId, setThreadId] = useState(init.threadId);
  const [inReplyTo, setInReplyTo] = useState(init.inReplyTo);
  const [files, setFiles] = useState<Pending[]>([]);
  const [existing] = useState<AttachmentInfo[]>(init.attachments ?? []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dirty, setDirty] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    (init.replyingTo ? bodyRef.current : first.current)?.focus();
    if (init.replyingTo && bodyRef.current) bodyRef.current.setSelectionRange(0, 0);
  }, [init.replyingTo]);

  const touch = <T,>(set: (v: T) => void) => (v: T): void => {
    setDirty(true);
    set(v);
  };

  const recipients = parseRecipients(to);
  const ccList = parseRecipients(cc);
  const bccList = parseRecipients(bcc);
  const uploading = files.some((f) => !f.attachmentId && !f.error);
  const problems: Record<string, string> = {};
  if (recipients.length === 0) problems.to = 'Add at least one recipient';
  else if (recipients.length > 50) problems.to = 'At most 50 recipients';
  else if (!recipients.every(isEmail)) problems.to = 'One of the addresses is not valid';
  if (!ccList.every(isEmail)) problems.cc = 'One of the addresses is not valid';
  if (!bccList.every(isEmail)) problems.bcc = 'One of the addresses is not valid';
  if (subject.trim() === '' || subject.length > 998) problems.subject = 'Subject is required (up to 998 characters)';
  if (body.trim() === '') problems.body = 'Write a message';
  const canSend = Object.keys(problems).length === 0 && !sending && !uploading;
  const hasContent = Boolean(to || cc || bcc || subject || body.replace(init.body ?? '', '').trim() || files.length > 0);

  const fields = () => ({
    ...(recipients.length ? { to: recipients } : {}),
    ...(ccList.length ? { cc: ccList } : {}),
    ...(bccList.length ? { bcc: bccList } : {}),
    subject: subject.replace(/[\r\n]+/g, ' ').trim(),
    text: body,
    ...(threadId ? { threadId } : {}),
    ...(threadId && inReplyTo ? { inReplyTo } : {}),
    ...(files.length > 0 ? { attachmentIds: files.flatMap((f) => (f.attachmentId ? [f.attachmentId] : [])) } : {}),
  });

  const fail = (err: unknown): void => {
    if (err instanceof ApiClientError) {
      if (err.code === 'VALIDATION_FAILED' && err.details?.fields) return setErrors(err.details.fields as Record<string, string>);
      if (err.code === 'NOT_FOUND' && threadId) return setBanner('The conversation could not be found. You can send this as a new message.');
      if (err.code === 'GMAIL_UPSTREAM_ERROR') return setBanner('Gmail did not confirm. The message may already have been sent: check your Sent folder before sending again.');
    }
    setBanner(friendlyError(err));
  };

  async function send(): Promise<void> {
    setSending(true);
    setBanner(null);
    setErrors({});
    try {
      let result: { message: Message };
      if (draftId) {
        await api('PATCH', `/drafts/${encodeURIComponent(draftId)}`, fields());
        result = await api<{ message: Message }>('POST', `/drafts/${encodeURIComponent(draftId)}/send`);
      } else {
        result = await api<{ message: Message }>('POST', '/messages/send', fields());
      }
      onToast('Sent');
      onSent(result.message);
    } catch (err) {
      fail(err);
      setSending(false);
    }
  }

  async function saveDraft(closeAfter: boolean): Promise<void> {
    setSaving(true);
    setBanner(null);
    try {
      const res = draftId
        ? await api<{ draft: { draftId: string; message: Message } }>('PATCH', `/drafts/${encodeURIComponent(draftId)}`, fields())
        : await api<{ draft: { draftId: string; message: Message } }>('POST', '/drafts', fields());
      setDraftId(res.draft.draftId);
      setDirty(false);
      onSavedDraft(res.draft.message);
      onToast('Draft saved');
      if (closeAfter) onClose();
    } catch (err) {
      fail(err);
    } finally {
      setSaving(false);
    }
  }

  function requestClose(): void {
    if (dirty && hasContent && !sending) setConfirming(true);
    else onClose();
  }

  async function attach(list: FileList | null): Promise<void> {
    for (const file of Array.from(list ?? [])) {
      const key = `${file.name}-${file.size}-${Date.now()}`;
      setDirty(true);
      setFiles((f) => [...f, { key, filename: file.name, sizeBytes: file.size }]);
      try {
        const attachmentId = await uploadAttachment(file);
        setFiles((f) => f.map((x) => (x.key === key ? { ...x, attachmentId } : x)));
      } catch (err) {
        setFiles((f) => f.map((x) => (x.key === key ? { ...x, error: friendlyError(err) } : x)));
      }
    }
  }

  const shown = { ...problems, ...errors };
  const touched = dirty;

  return (
    <section
      className="compose glass glass-high"
      role="dialog"
      aria-label="Compose message"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSend) void send();
        if (e.key === 'Escape') requestClose();
      }}
    >
      <div className="compose-head">
        <span>{draftId ? 'Draft' : init.replyingTo ? 'Reply' : 'New message'}</span>
        <button className="btn ghost small" aria-label="Close composer" onClick={requestClose}>✕</button>
      </div>
      <div className="compose-form">
        {init.replyingTo && (
          <div className="reply-line">
            Replying to {init.replyingTo}
            {threadId && <button className="btn ghost small" onClick={() => { setThreadId(undefined); setInReplyTo(undefined); setBanner(null); }}>send as new</button>}
          </div>
        )}
        {banner && <div className="banner" role="alert">{banner}</div>}
        <div>
          <input ref={first} className={`input${touched && shown.to ? ' invalid' : ''}`} aria-label="To" placeholder="To" value={to} readOnly={sending} onChange={(e) => touch(setTo)(e.target.value)} />
          {touched && shown.to && <div className="field-error">{shown.to}</div>}
        </div>
        {!showCc ? (
          <button className="btn ghost small" style={{ alignSelf: 'flex-start' }} onClick={() => setShowCc(true)}>Cc/Bcc</button>
        ) : (
          <>
            <input className={`input${shown.cc ? ' invalid' : ''}`} aria-label="Cc" placeholder="Cc" value={cc} readOnly={sending} onChange={(e) => touch(setCc)(e.target.value)} />
            <input className={`input${shown.bcc ? ' invalid' : ''}`} aria-label="Bcc" placeholder="Bcc" value={bcc} readOnly={sending} onChange={(e) => touch(setBcc)(e.target.value)} />
          </>
        )}
        <div>
          <input className={`input${touched && shown.subject ? ' invalid' : ''}`} aria-label="Subject" placeholder="Subject" value={subject} readOnly={sending} onChange={(e) => touch(setSubject)(e.target.value.replace(/[\r\n]+/g, ' '))} />
          {touched && shown.subject && <div className="field-error">{shown.subject}</div>}
        </div>
        <textarea ref={bodyRef} className="input" aria-label="Message" placeholder="Write your message…" value={body} readOnly={sending} onChange={(e) => touch(setBody)(e.target.value)} />
        {(files.length > 0 || existing.length > 0) && (
          <div className="attachments" style={{ padding: 0 }}>
            {existing.map((a) => <span key={a.id} className="pill">📎 {a.filename} <span className="muted">{fileSize(a.sizeBytes)}</span></span>)}
            {files.map((f) => (
              <span key={f.key} className="pill" title={f.error}>
                📎 {f.filename} <span className="muted">{f.error ? f.error : f.attachmentId ? fileSize(f.sizeBytes) : 'uploading…'}</span>
                <button className="btn ghost small" aria-label={`Remove ${f.filename}`} style={{ height: 18, padding: '0 4px' }} onClick={() => setFiles((x) => x.filter((y) => y.key !== f.key))}>✕</button>
              </span>
            ))}
          </div>
        )}
      </div>
      {confirming ? (
        <div className="compose-foot" role="alertdialog" aria-label="Discard draft?">
          <span>Keep this message?</span>
          <button className="btn small primary" disabled={saving} onClick={() => void saveDraft(true)}>Save draft</button>
          <button className="btn small danger" onClick={onClose}>Discard</button>
          <button className="btn small" onClick={() => setConfirming(false)}>Keep editing</button>
        </div>
      ) : (
        <div className="compose-foot">
          <button className="btn primary" disabled={!canSend} onClick={() => void send()}>{sending ? 'Sending…' : 'Send'} <kbd>⌘↵</kbd></button>
          <button className="btn" disabled={sending || saving || !hasContent} onClick={() => void saveDraft(false)}>{saving ? 'Saving…' : 'Save draft'}</button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => { void attach(e.target.files); e.target.value = ''; }} />
          <button className="btn" disabled={sending || existing.length > 0 || noAttachments} title={noAttachments ? 'File uploads are turned off in the demo' : existing.length > 0 ? 'Attachments of an existing draft cannot be changed here' : undefined} onClick={() => fileInput.current?.click()}>📎 Attach</button>
        </div>
      )}
    </section>
  );
}
