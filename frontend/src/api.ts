import { useSyncExternalStore } from "react";

export type Role = "viewer" | "reviewer" | "import_admin" | "account_admin";
type Session = { accessToken: string; expiresIn: number; account: { id: number; roles: Role[] } };
type SessionState = { session: Session | null; restoring: boolean; error?: string };

let state: SessionState = { session: null, restoring: true };
let renewal: Promise<Session | null> | undefined;
let signingOut = false;
const listeners = new Set<() => void>();

function publish(next: SessionState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getState() {
  return state;
}

export function useSession() {
  return useSyncExternalStore(subscribe, getState);
}

export function json(method: string, value: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

export function withQuery(path: string, parameters: Record<string, string | number | null | undefined>) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(parameters)) {
    if (value !== "" && value !== null && value !== undefined) search.set(name, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

function send(path: string, init: RequestInit = {}, token?: string) {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch("/api" + path, { ...init, credentials: "same-origin", headers });
}

async function readError(response: Response) {
  const body: { error?: { message?: string } } = await response.json().catch(() => ({}));
  return new Error(body.error?.message ?? `HealthIQ API returned status ${response.status}.`);
}

async function renew(): Promise<Session | null> {
  if (signingOut) return null;
  renewal ??= (async () => {
    const response = await send("/auth/refresh", { method: "POST" });
    if (response.status === 401) {
      publish({ session: null, restoring: false });
      return null;
    }
    if (!response.ok) throw await readError(response);
    const session = await response.json() as Session;
    publish({ session, restoring: false });
    return session;
  })().finally(() => { renewal = undefined; });
  return renewal;
}

export async function restoreSession() {
  try { await renew(); }
  catch (error) { publish({ session: null, restoring: false, error: errorMessage(error) }); }
}

export async function signIn(email: string, password: string) {
  const response = await send("/auth/login", json("POST", { email, password }));
  if (!response.ok) throw await readError(response);
  publish({ session: await response.json() as Session, restoring: false });
}

export async function signOut() {
  signingOut = true;
  try {
    await renewal?.catch(() => undefined);
    const response = await send("/auth/logout", { method: "POST" });
    if (!response.ok) throw await readError(response);
    publish({ session: null, restoring: false });
  } finally { signingOut = false; }
}

export async function acceptInvite(token: string, password: string) {
  const response = await send("/auth/invitations/accept", json("POST", { token, password }));
  if (!response.ok) throw await readError(response);
}

async function authenticatedResponse(path: string, init?: RequestInit) {
  const before = state.session;
  if (!before) throw new Error("Sign in to continue.");
  let response = await send(path, init, before.accessToken);
  if (response.status === 401 && !init?.signal?.aborted) {
    const current = state.session;
    const session = current?.accessToken === before.accessToken ? await renew() : current;
    if (session?.account.id === before.account.id) response = await send(path, init, session.accessToken);
  }
  if (!response.ok) throw await readError(response);
  return response;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authenticatedResponse(path, init);
  return await response.json() as T;
}

export async function downloadCsv(path: string, filename: string) {
  const response = await authenticatedResponse(path);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The request failed. Try again.";
}
