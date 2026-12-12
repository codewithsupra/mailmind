import type { Address, Message } from './types';

export const senderName = (from: Address | null): string => from?.name?.trim() || from?.email || 'Unknown sender';
export const subjectOf = (m: Pick<Message, 'subject'>): string => m.subject?.trim() || '(no subject)';
export const formatAddress = (a: Address): string => (a.name ? `${a.name} <${a.email}>` : a.email);

export function shortDate(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

export const longDate = (iso: string): string => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const isEmail = (s: string): boolean => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);

/** "a@x.com, B <b@y.com>" into bare addresses; empty input gives []. */
export function parseRecipients(input: string): string[] {
  return input
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => /<([^>]+)>/.exec(s)?.[1] ?? s);
}

export function replySubject(subject: string | null): string {
  const s = subject?.trim() ?? '';
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

export function quoted(m: Message): string {
  const who = senderName(m.from);
  const body = (m.text ?? m.snippet).split('\n').map((l) => `> ${l}`).join('\n');
  return `\n\nOn ${longDate(m.date ?? m.internalDate)}, ${who} wrote:\n${body}`;
}
