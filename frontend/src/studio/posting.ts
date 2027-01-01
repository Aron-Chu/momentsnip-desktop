import { clipperRequest } from '../api/transport.js';
import { openAway } from './account';

/**
 * Sending a finished file to the person's own account. Tokens never reach this page: it only ever
 * holds an account's id and name. Off unless this build is served beside the account service.
 */
export const postingBuilt = import.meta.env?.VITE_POSTING === 'on';

export type PostSite = {
  id: 'youtube' | 'tiktok'; name: string; ready: boolean; reason: string | null; modes: Array<'post' | 'draft'>;
  schedule: 'on_site' | 'by_us'; limits: { title_chars: number; description_bytes: number; tags_chars: number };
};
export type Account = { id: string; site: PostSite['id']; name: string; status: 'connected' | 'reconnect_needed'; connected_at: number };
export type AccountOptions = { privacy: string[]; nickname?: string; comments?: boolean; duet?: boolean; stitch?: boolean; max_seconds?: number };
export type SentPost = {
  id: string; site: PostSite['id']; account_name: string; mode: 'post' | 'draft'; title: string; privacy: string; publish_at: number | null;
  state: string; sent_bytes: number; file_bytes: number; url: string | null; error: { code: string; detail?: string } | null; can_cancel: boolean;
};
export type NewPost = {
  idempotency_key: string; account_id: string; file_id: string; file_sha256: string; title: string; description: string; tags: string[]; privacy: string;
  mode: 'post' | 'draft'; publish_at: number | null; made_for_kids?: boolean; synthetic_media?: boolean;
  allow_comments?: boolean; allow_duet?: boolean; allow_stitch?: boolean; your_brand?: boolean; branded_content?: boolean;
  approved: true; rights_confirmed: true;
};

export class PostingError extends Error {
  constructor(readonly code: string, readonly status: number) { super(postingWords(code, status)); }
}

const WORDS: Record<string, string> = {
  missed_time: 'The time passed while Tiltup was off, so nothing was sent. Choose a new time.',
  approval_void: 'Something changed after you approved it, so it wasn’t sent. Check it and approve it again.',
  file_missing: 'The video is no longer here. Save it again.',
  not_allowed: 'This account can’t post right now. Check it on the site.',
  reconnect_needed: 'Connect the account again to carry on.',
  account_disconnected: 'The account was disconnected before this went out.',
  check_on_site: 'The site’s last answer was lost. Look there before posting it again.',
  finish_in_tiktok: 'It’s in your TikTok inbox. Finish it there.',
  privacy_not_offered: 'The account no longer offers that choice of who can see it.',
  choice_not_offered: 'The account no longer allows one of the choices you made.',
  too_many_failures: 'The site kept failing, so Tiltup stopped trying.',
  site_daily_limit: 'The site’s daily limit is used up. Try again tomorrow.',
  site_kept_private: 'YouTube kept it private. Check it in YouTube Studio.',
  site_rejected: 'The site turned the video down.',
  site_refused: 'The site turned the request down.',
  cancel_on_site: 'It’s already on YouTube. Cancel it in YouTube Studio.',
  already_finished: 'It has already gone out.',
  title_missing: 'Add a title first.',
  title_too_long: 'The title or caption is too long for this site.',
  description_too_long: 'The caption is too long for this site.',
  tags_too_long: 'The hashtags are too long for this site. Take a few out.',
  tag_invalid: 'One of the hashtags has a character the site won’t take.',
  angle_brackets: 'YouTube doesn’t accept < or > in the text.',
  text_invalid: 'The text has a character the site won’t take.',
  privacy_missing: 'Choose who can see it.',
  branded_not_private: 'TikTok doesn’t allow a paid partnership that only you can see.',
  schedule_needs_public: 'A set time on YouTube always ends with the video public.',
  mode_not_offered: 'This server only sends drafts to TikTok.',
  workspace_storage_full: 'There is no room left on this server for the video. Room comes back as older clips expire, or ask whoever runs the server for more.',
  posting_storage_full: 'There is no room left on this server for the video. Room comes back as sent videos are cleared, or ask whoever runs the server for more.',
  content_held: 'This video is on hold, so it can’t be posted.',
  site_busy: 'The site is busy. Try again in a few minutes.',
  site_down: 'The site isn’t answering. Try again later.',
  site_no_answer: 'The site didn’t answer. Try again later.',
  no_channel: 'That Google account has no YouTube channel yet. Make one on YouTube, then connect again.',
  permission_missing: 'Tiltup needs every box ticked on the site’s permission page. Connect again and tick them all.',
  no_lasting_access: 'The site didn’t give lasting access. Connect again.',
  access_denied: 'You didn’t give Tiltup permission, so nothing was connected.',
  connect_expired: 'That took too long, so the sign-in ran out. Connect again.',
  connect_used: 'That sign-in was already used. Connect again.',
  connect_other_browser: 'The sign-in finished in a different browser. Connect again from here.',
  connect_other_session: 'You signed in to Tiltup as someone else part way through. Connect again.',
};
export function postingWords(code: string, status = 0): string {
  if (WORDS[code]) return WORDS[code];
  if (status === 401) return 'Sign in to Tiltup first.';
  if (code === 'recent_sign_in_required') return 'Connecting a channel needs a sign-in from the last few minutes. Sign in again, then connect.';
  if (status === 403) return 'Only the owner of this workspace can do that.';
  if (status === 413) return 'The file is too big to send from here. Under Other files, make the smaller one.';
  return 'That didn’t work. Try again in a moment.';
}

/** Where one post has got to, in words. */
export function stateWords(post: SentPost, now = Date.now()): string {
  if (post.error && !['retry_wait'].includes(post.state)) return postingWords(post.error.code);
  switch (post.state) {
    case 'scheduled': return 'Waiting for its time';
    case 'ready': return 'About to send';
    case 'submitting': return `Sending, ${Math.round((100 * post.sent_bytes) / Math.max(1, post.file_bytes))}%`;
    case 'retry_wait': return 'The site is busy. Tiltup will try again.';
    case 'submitted_ambiguous': return 'Checking with the site';
    case 'processing': return 'The site is getting it ready';
    case 'accepted': return post.publish_at && post.publish_at > now ? 'On YouTube, private until its time' : 'Sent';
    case 'published': return 'Posted';
    case 'canceled': return 'Canceled';
    default: return 'Needs you';
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const res = await clipperRequest(`/v1/posting${path}`, { ...init, headers });
  const body = await res.json().catch(() => null) as { error?: string; detail?: { error?: string } } | null;
  // Being signed out, or signed in too long ago, is said by the server before posting is reached, one level up.
  if (!res.ok) throw new PostingError((typeof body?.detail === 'object' ? body.detail?.error : body?.error) ?? '', res.status);
  return body as T;
}

export const readSites = () => call<{ enabled: boolean; items: PostSite[] }>('/sites');
export const readAccounts = () => call<{ items: Account[] }>('/accounts').then((r) => r.items);
export const readOptions = (id: string) => call<AccountOptions>(`/accounts/${encodeURIComponent(id)}/options`);
export const readPosts = () => call<{ items: SentPost[] }>('/posts?limit=20').then((r) => r.items);
export const cancelPost = (id: string) => call<{ post: SentPost }>(`/posts/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
export const disconnect = (id: string) => call<{ revoked_at_site: boolean; canceled_posts: number }>(`/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const sendFile = (blob: Blob) => call<{ id: string; sha256: string }>('/files', { method: 'POST', body: blob, headers: { 'Content-Type': 'video/mp4' } });
export const createPost = (post: NewPost) => call<{ post: SentPost }>('/posts', { method: 'POST', body: JSON.stringify(post) }).then((r) => r.post);

const CHANNEL = 'tiltup.posting';

/**
 * The site's own sign-in page, in its own tab so the open clip and its finished file stay here. The
 * address comes back when the browser blocked the tab, for a link that can be pressed.
 */
export const connectAccount = (site: PostSite['id']): Promise<string | null> =>
  openAway(() => call<{ authorize_url: string }>(`/accounts/${site}/connect`, { method: 'POST', body: JSON.stringify({ return_to: '/editor.html' }) }).then((r) => r.authorize_url));

/** What a site's sign-in ended with: null when it worked, otherwise why it didn't. */
export type Outcome = { failed: string | null };
export function outcomeOf(search: string): Outcome | null {
  const from = new URLSearchParams(search);
  const said = from.get('posting');
  return said === 'connected' ? { failed: null } : said === 'failed' ? { failed: from.get('reason') ?? '' } : null;
}
/** The tab a site came back to tells the one that was waiting, then closes itself. */
export function reportOutcome(): void {
  const outcome = outcomeOf(location.search);
  if (!outcome || typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event) => { if (event.data === 'heard') window.close(); };
  channel.postMessage(outcome);
}
export function onOutcome(then: (outcome: Outcome) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<Outcome | 'heard'>) => {
    if (event.data === 'heard') return;
    channel.postMessage('heard');
    then(event.data);
  };
  return () => channel.close();
}
