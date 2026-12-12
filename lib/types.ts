export interface Address {
  name: string | null;
  email: string;
}

export interface AttachmentInfo {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface Message {
  id: string;
  threadId: string;
  from: Address | null;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string | null;
  date: string | null;
  messageIdHeader: string | null;
  text: string | null;
  html: string | null;
  snippet: string;
  labelIds: string[];
  isRead: boolean;
  internalDate: string;
  attachments: AttachmentInfo[];
  draftId: string | null;
}

export interface LabelInfo {
  id: string;
  name: string;
  kind: 'system' | 'user';
  messagesTotal: number;
  messagesUnread: number;
}

export interface SearchResult {
  message: Message;
  score: number;
  excerpt: string;
}

export type Priority = 'high' | 'normal' | 'low';

export interface ComposeInit {
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  threadId?: string;
  inReplyTo?: string;
  replyingTo?: string;
  draftId?: string;
  attachments?: AttachmentInfo[];
}
