// Lightweight, zero-dependency offline-first Supabase Auth + Silent Background Cloud Sync
// Uses native fetch against Supabase Auth & PostgREST with Row-Level Security (RLS)

export const SUPABASE_URL = 'https://rgdmnnriuhoipqcjqvsx.supabase.co';
// Safe public publishable key (RLS enforces per-user isolation on every row)
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_XfUCzkdjvj3l4QwqslLMEA_OLVBpUww';

const SESSION_KEY = 'reelx_cloud_session_v1';
const DIRTY_KEY = 'reelx_cloud_dirty_v1';

let syncTimer = null;

export function isCloudConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export function getCloudSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function saveCloudSession(session) {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch (_) {}
}

export function markCloudDirty(flag = true) {
  try {
    if (flag) localStorage.setItem(DIRTY_KEY, '1');
    else localStorage.removeItem(DIRTY_KEY);
  } catch (_) {}
}

export function hasPendingCloudSync() {
  try { return localStorage.getItem(DIRTY_KEY) === '1'; } catch (_) { return false; }
}

function authHeaders(accessToken = '') {
  const h = {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    'Content-Type': 'application/json'
  };
  if (accessToken) h.Authorization = `Bearer ${accessToken}`;
  return h;
}

async function refreshSessionIfNeeded() {
  const s = getCloudSession();
  if (!s || !s.refresh_token) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (s.expires_at && s.expires_at > nowSec + 60) return s;

  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ refresh_token: s.refresh_token })
  });
  if (!res.ok) {
    if (res.status === 400 || res.status === 401) saveCloudSession(null);
    return null;
  }
  const data = await res.json();
  const next = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || s.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
    user: data.user || s.user
  };
  saveCloudSession(next);
  return next;
}

export async function cloudSignUp(email, password) {
  if (!isCloudConfigured()) throw new Error('Cloud sync key not configured yet');
  const res = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: email.trim(), password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.msg || data.error_description || data.message || 'Sign up failed');
  if (data.access_token) {
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
      user: data.user
    };
    saveCloudSession(session);
    return { session, needsEmailConfirm: false };
  }
  return { session: null, needsEmailConfirm: true };
}

export async function cloudSignIn(email, password) {
  if (!isCloudConfigured()) throw new Error('Cloud sync key not configured yet');
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: email.trim(), password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.msg || data.error_description || data.message || 'Invalid email or password');
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
    user: data.user
  };
  saveCloudSession(session);
  return session;
}

export async function cloudSignOut() {
  const s = getCloudSession();
  saveCloudSession(null);
  markCloudDirty(false);
  if (s?.access_token && isCloudConfigured()) {
    try {
      await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: authHeaders(s.access_token)
      });
    } catch (_) {}
  }
}

export async function pushCloudState(stateObj) {
  if (!isCloudConfigured() || !navigator.onLine) {
    markCloudDirty(true);
    return { ok: false, offline: true };
  }
  const session = await refreshSessionIfNeeded();
  if (!session?.access_token || !session?.user?.id) return { ok: false, signedOut: true };

  const res = await fetch(`${SUPABASE_URL}/rest/v1/reelx_user_states?on_conflict=user_id`, {
    method: 'POST',
    headers: {
      ...authHeaders(session.access_token),
      Prefer: 'resolution=merge-duplicates,return=minimal'
    },
    body: JSON.stringify({
      user_id: session.user.id,
      data: stateObj,
      updated_at: new Date().toISOString()
    })
  });
  if (!res.ok) {
    markCloudDirty(true);
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Cloud sync failed (${res.status})`);
  }
  markCloudDirty(false);
  return { ok: true, syncedAt: new Date().toISOString() };
}

export async function pullCloudState() {
  if (!isCloudConfigured() || !navigator.onLine) return null;
  const session = await refreshSessionIfNeeded();
  if (!session?.access_token || !session?.user?.id) return null;

  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/reelx_user_states?user_id=eq.${encodeURIComponent(session.user.id)}&select=data,updated_at`,
    { headers: authHeaders(session.access_token) }
  );
  if (!res.ok) throw new Error(`Cloud fetch failed (${res.status})`);
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length || !rows[0]?.data) return null;
  return { data: rows[0].data, updatedAt: rows[0].updated_at };
}

export function scheduleSilentCloudSync(getStateFn, onSynced) {
  if (!isCloudConfigured() || !getCloudSession()) return;
  markCloudDirty(true);
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try {
      const res = await pushCloudState(getStateFn());
      if (res?.ok && typeof onSynced === 'function') onSynced(res.syncedAt);
    } catch (_) {
      // Stays marked dirty and retries automatically on next edit or online reconnect
    }
  }, 1200);
}
