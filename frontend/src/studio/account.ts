import { useSyncExternalStore } from 'react';
import {
  confirmLogin, getLoginIdentities, getLoginProviders, getSession, linkLogin, loginUrl, signOutHere, signOutOthers, type LoginIdentity, type LoginProvider, type LoginProviderId,
} from '../api/login';
import { ApiError, onClipperAuthFailure, resetClipperAuthFailure, setActiveClipperWorkspace } from '../api/transport.js';
import { chooseWorkspaceId } from '../api/authSession';
import { cookieValue } from '../api/csrf';

/*
 * Signing in. It is never needed to edit: without the build switch, or a server that has a sign-in
 * ready, none of this shows. The site's own page opens in its own tab, so the open clip stays put.
 */
export const accountsBuilt = import.meta.env?.VITE_ACCOUNTS === 'on';

export type Me = { name: string; ways: LoginIdentity[]; /** Until when the ways in can be changed without signing in again. */ recentUntil: number };
export type News = { text: string; bad: boolean };
export type AccountState = {
  /** The sites this server can sign people in with. Empty hides everything. */
  providers: LoginProvider[];
  me: Me | null;
  /** The last thing that happened, said once. */
  news: News | null;
};
let state: AccountState = { providers: [], me: null, news: null };
const listeners = new Set<() => void>();
const set = (next: Partial<AccountState>) => { state = { ...state, ...next }; listeners.forEach((run) => run()); };
export const getAccount = () => state;
export const useAccount = (): AccountState => useSyncExternalStore((run) => { listeners.add(run); return () => { listeners.delete(run); }; }, getAccount);
export const clearNews = () => { if (state.news) set({ news: null }); };
export const tellNews = (text: string, bad = false) => set({ news: { text, bad } });

/* ---------- What a sign-in ended with ---------- */

/** Every word the server puts in the address when it sends someone back. */
export const ENDINGS = ['ok', 'new', 'linked', 'confirmed', 'canceled', 'failed', 'expired', 'busy', 'unavailable', 'closed', 'not_set_up', 'taken', 'already', 'other_account', 'signed_out'] as const;
export type Ending = (typeof ENDINGS)[number];
export type Outcome = { ending: Ending; provider: LoginProviderId | null };
const SITE: Record<LoginProviderId, string> = { google: 'Google', twitch: 'Twitch' };
export const siteName = (id: LoginProviderId | null) => (id ? SITE[id] : 'The site');

export function outcomeOf(search: string): Outcome | null {
  const from = new URLSearchParams(search);
  const ending = ENDINGS.find((word) => word === from.get('sign_in'));
  const provider = from.get('provider');
  return ending ? { ending, provider: provider === 'google' || provider === 'twitch' ? provider : null } : null;
}
export const worked = (ending: Ending) => ending === 'ok' || ending === 'linked' || ending === 'confirmed';

/** A heading and a sentence for how it ended. Nothing here claims a sign-in: the page asks the server for that. */
export function endingWords({ ending, provider }: Outcome): [string, string] {
  const site = siteName(provider);
  switch (ending) {
    case 'ok': return ['You’re signed in', `You signed in with ${site}.`];
    case 'new': return ['New to Tiltup?', `No Tiltup account uses this ${site} account yet.`];
    case 'linked': return [`${site} is added`, 'You can sign in to this account with it from now on.'];
    case 'confirmed': return ['That’s confirmed', 'You can carry on with what you were doing.'];
    case 'canceled': return ['You canceled', 'Nothing changed.'];
    case 'expired': return ['That took too long', 'The sign-in ran out, so nothing changed. Try again.'];
    case 'busy': return ['Too many tries', 'Wait a minute, then try again.'];
    case 'unavailable': return [`${site} isn’t answering`, 'Nothing changed. Try again in a few minutes.'];
    case 'closed': return ['This account is closed', 'It was deleted or turned off, so it can’t be signed in to.'];
    case 'not_set_up': return [`${site} sign-in isn’t set up here`, 'Nothing changed.'];
    case 'taken': return [`That ${site} account is taken`, 'It already has a Tiltup account of its own. Two accounts can’t be joined, so nothing changed.'];
    case 'already': return [`${site} is already added`, 'Nothing changed.'];
    case 'other_account': return [`That’s a different ${site} account`, 'Choose the one you use for this Tiltup account. Nothing changed.'];
    case 'signed_out': return ['You were signed out part way through', 'Sign in again, then try once more.'];
    default: return ['The sign-in didn’t work', `${site}’s answer couldn’t be checked, so nothing changed. Try again.`];
  }
}

/** What to say when a request about the account is turned down. */
export function accountWords(error: unknown): string {
  const { code = '', status = 0 } = error instanceof ApiError ? error : {};
  const known: Record<string, string> = {
    recent_sign_in_required: 'Sign in again first, so Tiltup knows it’s you.',
    provider_already_linked: 'That one is already added.',
    provider_not_ready: 'That sign-in isn’t set up on this server.',
    last_sign_in_method: 'This is your only way in. Add another one before you remove it.',
    identity_set_up_this_server: 'This one set up this Tiltup server, so it can’t be removed.',
    sign_in_busy: 'Too many tries. Wait a minute, then try again.',
    sign_up_expired: 'That took too long, so no account was made. Sign in again.',
    account_closed: 'This account is closed, so it can’t be signed in to.',
    confirm_words_needed: 'The words don’t match. Nothing was deleted.',
    object_not_found: 'That way in is already gone.',
    ...DELETE_STOPS,
  };
  if (known[code]) return known[code];
  if (status === 401) return 'You’ve been signed out. Sign in again.';
  if (status === 0) return 'Tiltup’s server didn’t answer. Check your connection and try again.';
  return 'That didn’t work, and nothing changed. Try again in a moment.';
}
/** Why an account can’t be deleted right now. */
export const DELETE_STOPS: Record<string, string> = {
  runs_this_server: 'This account runs this Tiltup server, so it can’t be deleted here.',
  several_workspaces: 'You’re in more than one workspace. Leave the others first, then come back.',
  shared_workspace: 'Other people use this workspace, and deleting your account would delete it. Hand it over or remove them first.',
  on_hold: 'Something in this account has to be kept for now, so it can’t be deleted yet.',
  channels_connected: 'Disconnect your channels first. They’re under Finish, in a clip’s editor. That also ends Tiltup’s access at each site.',
};

/* ---------- Who is signed in ---------- */

/** It changes with every new session, so it tells a page that someone signed in or out somewhere else. */
const mark = () => cookieValue(document.cookie, 'rf_csrf');
let asking: Promise<Me | null> | null = null;

/** Ask the server who this is. Every claim on screen comes from here. */
export function readMe(): Promise<Me | null> {
  asking ??= (async () => {
    // Without this cookie there is no session, and asking would only put an error in the console.
    if (!mark()) { signedOut(); return null; }
    try {
      const session = await getSession();
      resetClipperAuthFailure();
      setActiveClipperWorkspace(chooseWorkspaceId(session.workspaces, session.workspace_id, ''));
      const { items, recent_ms_left } = await getLoginIdentities();
      set({ me: { name: session.display_name, ways: items, recentUntil: Date.now() + recent_ms_left } });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      signedOut();
    }
    return state.me;
  })().finally(() => { asking = null; });
  return asking;
}
function signedOut() {
  setActiveClipperWorkspace('');
  if (state.me) set({ me: null });
}
/** Whether a change that needs a fresh sign-in would go through now. */
export const isFresh = (me: Me | null, now = Date.now()) => Boolean(me && me.recentUntil > now + 5_000);

/* ---------- Two tabs ---------- */

const CHANNEL = 'tiltup.account';
/**
 * Runs `then` when someone may have signed in or out: another tab says so, or this one is looked at
 * again and the session isn't the one it knew.
 */
export function onSignIn(then: (outcome: Outcome | null) => void): () => void {
  let known = mark();
  const look = () => {
    if (document.visibilityState === 'hidden' || mark() === known) return;
    known = mark();
    then(null);
  };
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  if (channel) channel.onmessage = (event: MessageEvent<Outcome | 'heard'>) => {
    const said = event.data;
    if (said === 'heard' || !ENDINGS.includes(said?.ending)) return;
    channel.postMessage('heard');
    known = mark();
    then(said);
  };
  window.addEventListener('focus', look);
  document.addEventListener('visibilitychange', look);
  return () => { channel?.close(); window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look); };
}
/** The tab a site came back to tells the one with the edit in it. `heard` runs when that one answers. */
export function tellEditor(outcome: Outcome, heard: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event) => { if (event.data === 'heard') heard(); };
  channel.postMessage(outcome);
  return () => channel.close();
}

/** Look for a sign-in once, then keep up with the other tabs. */
export function startAccounts(): () => void {
  let live = true;
  void getLoginProviders().then(async ({ items }) => {
    if (!live || !Array.isArray(items)) return;
    const providers = items.filter((p) => p.id === 'google' || p.id === 'twitch');
    if (!providers.length) return;
    await readMe().catch(() => null);
    set({ providers });
  }).catch(() => { /* No server, or one without accounts: everything else works as before. */ });
  const stopChanges = onSignIn((outcome) => {
    if (!state.providers.length) return;
    const was = state.me?.name;
    void readMe().then((me) => {
      if (outcome?.ending === 'new') return; // That tab is still asking.
      if (outcome && !(worked(outcome.ending) && !me)) {
        const [title, line] = endingWords(outcome);
        tellNews(outcome.ending === 'ok' ? `Signed in as ${me!.name}.` : `${title}. ${line}`, !worked(outcome.ending) && outcome.ending !== 'canceled');
      } else if (outcome) tellNews('The sign-in didn’t finish. Try again.', true);
      else if (me && me.name !== was) tellNews(`Signed in as ${me.name}.`);
      else if (!me && was) tellNews('You’ve been signed out. Your edit is still here.');
    }).catch((error) => tellNews(accountWords(error), true));
  });
  const stopFailures = onClipperAuthFailure(signedOut);
  return () => { live = false; stopChanges(); stopFailures(); };
}

/* ---------- Going to a site ---------- */

/** The page to come back to: the editor this is, by the address it has here. */
export const editorPath = (pathname: string) => (pathname === '/editor' ? '/editor' : '/editor.html');

/**
 * Opens a sign-in page in a new tab. The tab is made before the wait, or the browser would block it.
 * When it is blocked anyway, the address comes back for a link that can be pressed.
 */
export async function openAway(find: () => string | Promise<string>): Promise<string | null> {
  const tab = window.open('about:blank', '_blank');
  try {
    if (tab) tab.opener = null;
    const url = new URL(await find(), location.href);
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname) && url.origin !== location.origin) throw new Error('That address isn’t safe to open.');
    if (!tab) return url.href;
    tab.location.replace(url.href);
    return null;
  } catch (error) {
    tab?.close();
    throw error;
  }
}
export const signIn = (provider: LoginProviderId) => openAway(() => loginUrl(provider, editorPath(location.pathname)));
export const addWay = (provider: LoginProviderId) => openAway(() => linkLogin(provider, editorPath(location.pathname)).then((r) => r.authorize_url));
export const confirmMe = (identityId: string) => openAway(() => confirmLogin(identityId, editorPath(location.pathname)).then((r) => r.authorize_url));

/** Ends this browser's session, and with `everywhere` every other one first. */
export async function signOut(everywhere = false): Promise<void> {
  if (everywhere) await signOutOthers();
  await signOutHere().catch((error) => { if (!(error instanceof ApiError) || error.status !== 401) throw error; });
  resetClipperAuthFailure();
  signedOut();
}
