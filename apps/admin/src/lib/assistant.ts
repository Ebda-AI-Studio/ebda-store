/** Client of the Ebda assistant routes (`/stores/:storeId/assistant/*`, apps/api/src/routes/assistant.routes.ts). */
import { apiGet, apiPost } from './api';

export type AssistantSegment =
  | { kind: 'text'; text: string }
  | { kind: 'cap'; capabilityId: string; label: string; appPath: string }
  | { kind: 'link'; href: string; text: string }
  | { kind: 'cite'; articleId: string; title: string; url: string };
export type AssistantStatus =
  | 'answered'
  | 'refused'
  | 'not_covered'
  | 'handoff'
  | 'off'
  | 'limited';
/**
 * The panel shows plain text. Markdown the model writes ("**Coupons**", backticks, a "## " heading) would show as literal characters (live
 * 2026-12-07), and so would the same text read back from the saved history. The words stay, the markers go.
 */
export function plainText(text: string): string {
  return text
    .replace(/```[a-z]*\n?([\s\S]*?)```/gi, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/\*\*/g, '');
}
/** The label of the step a waiting merchant sees, by seconds waited (the server answers in one piece: this is progress by time, not by stage). */
export function waitStep(seconds: number): 'thinking' | 'reading' | 'writing' | 'slow' {
  return seconds < 3 ? 'thinking' : seconds < 7 ? 'reading' : seconds < 12 ? 'writing' : 'slow';
}

export type AssistantMode = 'answer-only' | 'suggest' | 'act';
export interface PreviewRowData {
  label: { ar: string; en: string };
  before?: unknown;
  after?: unknown;
  source?: 'merchant' | 'untrusted';
}
/** A change the assistant proposes. It carries an approval ID at most; the one-time token travels separately (never inside a card). */
export interface PreviewCardData {
  previewId: string;
  summary: { ar: string; en: string };
  rows: PreviewRowData[];
  policy: 'preview' | 'confirm';
  reasons: string[];
  undo: 'none' | 'reversible' | 'compensating' | 'irreversible';
  costCredits?: number;
  approvalId?: string;
}
interface ApprovalGrant {
  approvalId: string;
  token: string;
}
interface AssistantTurn {
  status: AssistantStatus;
  segments: AssistantSegment[];
  previews: PreviewCardData[];
  approvals?: ApprovalGrant[];
  turnId: string;
  /** True when the server ran the turn with the change tools off (marked text in the chat). */
  strict?: boolean;
}
export type ApplyData =
  | { status: 'applied'; appliedId: string; undoUntil: number }
  | { status: 'stale'; card: PreviewCardData; approvals?: ApprovalGrant[] };
export type ConfirmData =
  | { status: 'applied'; appliedId: string; undoUntil: number }
  | { status: 'stale'; card: PreviewCardData; approvals?: ApprovalGrant[] };
export type UndoData =
  | { status: 'undone' }
  | { status: 'stale' | 'needs_confirm'; card: PreviewCardData; approvals?: ApprovalGrant[] };
/** One change this person made with the assistant in the last 24 hours (`GET /assistant/applied`): what the card showed, when, and until when Undo works (0 = no undo). */
export interface RecentChange {
  appliedId: string;
  appliedAt: number;
  undoUntil: number;
  summary: { ar: string; en: string } | null;
  rows: PreviewRowData[];
}
interface StoredTurn {
  id: string;
  role: 'merchant' | 'assistant';
  text: string;
  at: number;
}

const base = (storeId: string) => `/api/v1/stores/${encodeURIComponent(storeId)}/assistant`;

export const getAssistantStatus = (storeId: string) =>
  apiGet<{ enabled: boolean; mode?: AssistantMode }>(`${base(storeId)}/status`);
export const getRecentChanges = (storeId: string) =>
  apiGet<{ items: RecentChange[]; now: number }>(`${base(storeId)}/applied`);
export const applyPreview = (storeId: string, previewId: string, locale: 'ar' | 'en') =>
  apiPost<ApplyData>(`${base(storeId)}/previews/${encodeURIComponent(previewId)}/apply`, {
    locale,
  });
export const confirmApproval = (
  storeId: string,
  approvalId: string,
  token: string,
  locale: 'ar' | 'en'
) =>
  apiPost<ConfirmData>(`${base(storeId)}/approvals/${encodeURIComponent(approvalId)}/confirm`, {
    token,
    locale,
  });
export const rejectApproval = (storeId: string, approvalId: string, locale: 'ar' | 'en') =>
  apiPost<{ status: 'rejected' }>(
    `${base(storeId)}/approvals/${encodeURIComponent(approvalId)}/reject`,
    { locale }
  );
export const undoApplied = (storeId: string, appliedId: string, locale: 'ar' | 'en') =>
  apiPost<UndoData>(`${base(storeId)}/applied/${encodeURIComponent(appliedId)}/undo`, { locale });
export const postTurn = (
  storeId: string,
  body: { conversationId: string; text: string; locale: 'ar' | 'en' }
) => apiPost<AssistantTurn>(`${base(storeId)}/turn`, body);
export const getConversation = (storeId: string, id: string) =>
  apiGet<{ items: StoredTurn[] }>(`${base(storeId)}/conversations/${encodeURIComponent(id)}`);
export const sendFeedback = (storeId: string, turnId: string, thumb: 'up' | 'down') =>
  apiPost<{ ok: boolean }>(`${base(storeId)}/feedback`, { turnId, thumb });

/** A registry screen path (`/stores/[id]/domain`) as this store's real path, or null when it still has a parameter we cannot fill (`[orderId]`). */
export function hrefForPath(appPath: string, storeId: string): string | null {
  // A registry path may carry a human note after the path ("/stores/[id] dashboard"): the path is what precedes the first space.
  const p = (appPath.split(/\s/)[0] ?? '').replace('[id]', encodeURIComponent(storeId));
  return p.startsWith('/') && !p.includes('[') && !p.includes('*') ? p : null;
}

/** Only an https address ever becomes a link, with no credentials: a reply the server let through is still never trusted to carry a script or data address. */
export function safeHref(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** `v2`: chats opened before the safety record existed have no record on their turns and stay strict for good, so a deployed panel never picks their id up again (they remain readable on the server). Keep the `assistant.conversation.` prefix: sign-out clears by it. */
const KEY = (storeId: string, userId: string) => `assistant.conversation.v2.${storeId}.${userId}`;
/** The conversation id survives a reload, per STORE AND PERSON (cleared on sign-out by clearStoredSession); storage can throw (private window), then it is simply a new one. */
export function conversationIdFor(storeId: string, userId: string): string {
  try {
    const have = sessionStorage.getItem(KEY(storeId, userId));
    if (have) return have;
    const fresh = crypto.randomUUID();
    sessionStorage.setItem(KEY(storeId, userId), fresh);
    return fresh;
  } catch {
    return crypto.randomUUID();
  }
}
export function forgetConversation(storeId: string, userId: string): void {
  try {
    sessionStorage.removeItem(KEY(storeId, userId));
    sessionStorage.removeItem(`${KEY(storeId, userId)}.card`);
  } catch {
    /* nothing to forget */
  }
}
/** A card waits for an answer. Only this fact survives a reload (never the card or its token), so the chat can say that the card is gone. */
export function setCardWaiting(storeId: string, userId: string, waiting: boolean): void {
  try {
    if (waiting) sessionStorage.setItem(`${KEY(storeId, userId)}.card`, '1');
    else sessionStorage.removeItem(`${KEY(storeId, userId)}.card`);
  } catch {
    /* without storage the chat itself is new after a reload */
  }
}
export function cardWasWaiting(storeId: string, userId: string): boolean {
  try {
    return sessionStorage.getItem(`${KEY(storeId, userId)}.card`) === '1';
  } catch {
    return false;
  }
}
