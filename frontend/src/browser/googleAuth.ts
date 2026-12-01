// Sign-in to Google Drive with Google Identity Services (token model). The script of accounts.google.com is
// loaded only when the user clicks "Connect Google Drive". The access token (scope drive.file, about 1 hour) is
// kept in memory only: there are no refresh tokens and nothing is stored but a "was connected" flag.
// Renewal: Google only gives a new token through its pop-up, which browsers allow only inside a user gesture. So,
// from 5 minutes before the token expires (or once it has expired), the next click or key press anywhere in the app
// asks Google for a new one (prompt "" + login_hint: the pop-up closes by itself). If the pop-up is blocked or
// closed, the "expired" banner with Reconnect remains, and renewal stops until the user connects again.

import { DriveError } from "./drive";

export const CLIENT_ID: string = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? "";
export const SCOPE = "https://www.googleapis.com/auth/drive.file";
const GIS_URL = "https://accounts.google.com/gsi/client";
const FLAG = "aj.drive.connected";

interface TokenResponse { access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }
interface TokenClient { requestAccessToken(o?: { prompt?: string; login_hint?: string }): void }
interface Gis {
  accounts: { oauth2: {
    initTokenClient(c: {
      client_id: string; scope: string; callback: (r: TokenResponse) => void;
      error_callback?: (e: { type: string; message?: string }) => void;
    }): TokenClient;
    revoke(token: string, done?: () => void): void;
    hasGrantedAllScopes(r: TokenResponse, scope: string): boolean;
  } };
}
declare global { interface Window { google?: Gis } }

export type AuthState =
  | { status: "unconfigured" } | { status: "disconnected"; wasConnected: boolean } | { status: "connecting" }
  | { status: "connected"; email: string } | { status: "expired"; email: string };

let state: AuthState = !CLIENT_ID ? { status: "unconfigured" } : { status: "disconnected", wasConnected: readFlag() };
let token: { value: string; expiresAt: number } | null = null;
let email = "";
/** Renew this long before the token expires. */
export const RENEW_BEFORE = 5 * 60_000;
/** The renewal in progress (started by a gesture); getToken waits for it. */
let renewing: Promise<void> | null = null;
/** False after a failed renewal, until the user connects again. */
let autoRenew = true;
const renewedListeners = new Set<() => void>();
/** Called after a renewal started by a gesture succeeds (cloud.ts sends what was waiting). */
export function onRenewed(l: () => void) {
  renewedListeners.add(l);
  return () => { renewedListeners.delete(l); };
}
const listeners = new Set<() => void>();

function readFlag() {
  try { return localStorage.getItem(FLAG) === "1"; } catch { return false; }
}
function writeFlag(on: boolean) {
  try { if (on) localStorage.setItem(FLAG, "1"); else localStorage.removeItem(FLAG); } catch { /* storage blocked */ }
}

function set(s: AuthState) {
  state = s;
  listeners.forEach((l) => l());
}

export const authState = () => state;
export function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

let gisPromise: Promise<Gis> | null = null;
function loadGis(): Promise<Gis> {
  gisPromise ??= new Promise<Gis>((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve(window.google);
    const s = document.createElement("script");
    s.src = GIS_URL;
    s.async = true;
    s.onload = () => (window.google?.accounts?.oauth2 ? resolve(window.google) : reject(new Error("Google sign-in did not load")));
    s.onerror = () => reject(new Error("Cannot load Google sign-in. Check the connection (or an ad/tracker blocker) and try again."));
    document.head.appendChild(s);
  }).catch((e) => { gisPromise = null; throw e; });
  return gisPromise;
}

/**
 * Asks Google for an access token. Must be called from a click: Google opens a pop-up (on the first time to
 * choose the account and accept; later it closes by itself). ``onConnected`` reads the account e-mail.
 */
export async function connect(onConnected: () => Promise<string>): Promise<void> {
  if (!CLIENT_ID) throw new Error("Google Drive is not configured in this build of AntibiogramJ.");
  const previous = state;
  set({ status: "connecting" });
  try {
    if (renewing) {
      // The click that led here already started a renewal (see watchGestures).
      await renewing;
      if (token) return set({ status: "connected", email });
    }
    const gis = await loadGis();
    acceptToken(gis, await requestToken(gis));
    autoRenew = true;
    watchGestures();
    email = await onConnected();
    writeFlag(true);
    set({ status: "connected", email });
  } catch (e) {
    token = null;
    set(previous.status === "connecting" ? { status: "disconnected", wasConnected: readFlag() } : previous);
    throw e;
  }
}

let tokenClient: TokenClient | null = null;
let pending: { resolve: (r: TokenResponse) => void; reject: (e: Error) => void } | null = null;

/** Opens Google's pop-up. Synchronous up to requestAccessToken, so it can run inside a gesture handler. */
function requestToken(gis: Gis): Promise<TokenResponse> {
  tokenClient ??= gis.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID, scope: SCOPE,
    callback: (r) => (r.error ? pending?.reject(new Error(r.error_description || r.error)) : pending?.resolve(r)),
    error_callback: (e) => pending?.reject(new Error(
      e.type === "popup_closed" ? "The Google window was closed before finishing."
        : e.type === "popup_failed_to_open" ? "The browser blocked the Google window. Allow pop-ups for this site and click Connect again."
          : e.message || e.type)),
  });
  pending?.reject(new Error("Superseded by a new request to Google."));
  const response = new Promise<TokenResponse>((resolve, reject) => { pending = { resolve, reject }; })
    .finally(() => { pending = null; });
  tokenClient.requestAccessToken(email ? { prompt: "", login_hint: email } : {});
  return response;
}

function acceptToken(gis: Gis, response: TokenResponse) {
  if (!response.access_token || !gis.accounts.oauth2.hasGrantedAllScopes(response, SCOPE)) {
    throw new Error("Google Drive access was not granted. Tick the Google Drive permission to use these features.");
  }
  token = { value: response.access_token, expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000 };
}

/** True when the token should be renewed at the next gesture. */
export function renewalDue(now = Date.now()): boolean {
  return autoRenew && !renewing && !!email && (state.status === "connected" || state.status === "expired")
    && (!token || token.expiresAt - RENEW_BEFORE <= now);
}

/** Renews the token; must be called synchronously from a gesture (click / keydown). */
export function renewFromGesture(): Promise<void> | null {
  const gis = window.google;
  if (!renewalDue() || !gis?.accounts?.oauth2) return null;
  renewing = requestToken(gis).then((r) => {
    acceptToken(gis, r);
    set({ status: "connected", email });
    renewedListeners.forEach((l) => l());
  }).catch(() => {
    autoRenew = false; // no more pop-ups until the user clicks Reconnect
    if (!token || token.expiresAt <= Date.now()) expire();
  }).finally(() => { renewing = null; });
  return renewing;
}

let watching = false;
/** Listens (capture phase, before the app's own handlers; "click" and "keydown" grant the activation pop-ups need) for the gestures that may renew the token. */
function watchGestures() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  const onGesture = () => { void renewFromGesture(); };
  window.addEventListener("click", onGesture, true); // click, not pointerdown: a touch only activates on release
  window.addEventListener("keydown", onGesture, true);
}

/** The current access token, or a DriveError("auth") when there is none or it has expired. */
export async function getToken(): Promise<string> {
  if (renewing) await renewing;
  if (token && token.expiresAt - 60_000 > Date.now()) return token.value;
  if (token) expire();
  throw new DriveError("auth", state.status === "unconfigured" || !email
    ? "Connect to Google Drive first." : "The Google Drive session has expired. Click Reconnect.");
}

/** Called when Google rejects the token. */
export function expire() {
  token = null;
  if (state.status === "connected") set({ status: "expired", email });
}

export async function disconnect(): Promise<void> {
  const t = token?.value;
  token = null;
  email = "";
  autoRenew = true;
  writeFlag(false);
  set({ status: "disconnected", wasConnected: false });
  if (t && window.google) await new Promise<void>((r) => window.google!.accounts.oauth2.revoke(t, r));
}
