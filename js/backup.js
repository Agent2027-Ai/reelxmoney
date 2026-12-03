const GDRIVE_FILENAME = 'reelxmoney-backup.json';
const GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

let gdriveAccessToken = null;
let autoBackupTimer = null;

export function downloadLocalBackup(state) {
  const json = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), data: state }, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `reelxmoney-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 400);
}

export function parseBackupFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        resolve(parsed.data || parsed);
      } catch (err) {
        reject(new Error('Invalid backup JSON file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsText(file);
  });
}

function loadGisScript() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve();
    if (!navigator.onLine) return reject(new Error('You are currently offline. Google Drive sync will resume when online.'));
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load Google Identity Services.'));
    document.head.appendChild(s);
  });
}

export async function connectGoogleDrive(clientId) {
  if (!clientId) throw new Error('Please enter your Google OAuth Client ID first.');
  await loadGisScript();
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId.trim(),
      scope: GDRIVE_SCOPE,
      callback: (resp) => {
        if (resp.error) return reject(new Error(resp.error));
        gdriveAccessToken = resp.access_token;
        resolve(gdriveAccessToken);
      }
    });
    client.requestAccessToken({ prompt: gdriveAccessToken ? '' : 'consent' });
  });
}

export function isDriveConnected() {
  return Boolean(gdriveAccessToken);
}

async function findDriveBackupFile() {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=name='${GDRIVE_FILENAME}'&fields=files(id,name,modifiedTime)`,
    { headers: { Authorization: `Bearer ${gdriveAccessToken}` } }
  );
  if (!res.ok) throw new Error('Drive search failed. Please reconnect Google Drive.');
  const data = await res.json();
  return data.files?.[0] || null;
}

export async function backupToGoogleDrive(state) {
  if (!navigator.onLine) throw new Error('Offline — local data is safe; Drive backup will run when online.');
  if (!gdriveAccessToken) {
    await connectGoogleDrive(state.settings.gdriveClientId);
  }

  const existing = await findDriveBackupFile();
  const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), data: state });

  const boundary = 'pocketledger_boundary';
  const metadata = existing
    ? { name: GDRIVE_FILENAME }
    : { name: GDRIVE_FILENAME, parents: ['appDataFolder'] };

  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n` +
    `${payload}\r\n--${boundary}--`;

  const url = existing
    ? `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=multipart`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart`;

  const res = await fetch(url, {
    method: existing ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${gdriveAccessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body
  });

  if (!res.ok) throw new Error('Google Drive upload failed.');
  return new Date().toISOString();
}

export async function restoreFromGoogleDrive(clientId) {
  if (!navigator.onLine) throw new Error('You must be online to restore from Google Drive.');
  if (!gdriveAccessToken) await connectGoogleDrive(clientId);

  const existing = await findDriveBackupFile();
  if (!existing) throw new Error('No PocketLedger backup found in your Google Drive.');

  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${existing.id}?alt=media`, {
    headers: { Authorization: `Bearer ${gdriveAccessToken}` }
  });
  if (!res.ok) throw new Error('Failed to download backup from Google Drive.');
  const parsed = await res.json();
  return parsed.data || parsed;
}

const FREQ_MS = {
  instant: 0,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000
};

export function scheduleAutoBackup(state, onSuccess) {
  const freq = state.settings.backupFrequency || (state.settings.gdriveAutoBackup ? 'instant' : 'manual');
  if (freq === 'manual' || !state.settings.gdriveClientId || !gdriveAccessToken || !navigator.onLine) return;

  const intervalMs = FREQ_MS[freq] ?? 0;
  if (intervalMs > 0 && state.settings.lastBackupAt) {
    const elapsed = Date.now() - new Date(state.settings.lastBackupAt).getTime();
    if (elapsed < intervalMs) return;
  }

  clearTimeout(autoBackupTimer);
  autoBackupTimer = setTimeout(async () => {
    try {
      const ts = await backupToGoogleDrive(state);
      onSuccess?.(ts);
    } catch (_) {}
  }, freq === 'instant' ? 1200 : 2500);
}
