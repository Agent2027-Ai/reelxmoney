function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function buildBackupPayload(state, filterDates = null) {
  let data = state;
  if (filterDates && (filterDates.from || filterDates.to)) {
    data = {
      ...state,
      transactions: (state.transactions || []).filter((t) => {
        if (filterDates.from && t.date < filterDates.from) return false;
        if (filterDates.to && t.date > filterDates.to) return false;
        return true;
      })
    };
  }
  return JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), data }, null, 2);
}

export function downloadLocalBackup(state, filterDates = null) {
  const json = buildBackupPayload(state, filterDates);
  const tag = filterDates?.from || filterDates?.to
    ? `${filterDates.from || 'start'}_to_${filterDates.to || 'now'}`
    : new Date().toISOString().slice(0, 10);
  const filename = `reelxmoney-backup-${tag}.json`;

  if (window.ReelxAndroid?.saveFile) {
    window.ReelxAndroid.saveFile(filename, 'application/json', utf8ToBase64(json));
    return 'android';
  }

  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 600);
  return 'web';
}

/**
 * Zero-Setup 1-Tap Cloud / Google Drive Backup via Native Share Sheet (Android/iOS)
 * Works on every phone with ZERO OAuth Client ID or developer setup!
 */
export async function shareBackupToDrive(state, filterDates = null) {
  const json = buildBackupPayload(state, filterDates);
  const filename = `reelxmoney-backup-${new Date().toISOString().slice(0, 10)}.json`;

  if (window.ReelxAndroid?.shareFile) {
    window.ReelxAndroid.shareFile(filename, 'application/json', utf8ToBase64(json), 'Reelxmoney Backup — Save to Google Drive');
    return 'android-share';
  }

  try {
    const file = new File([json], filename, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: 'Reelxmoney Backup',
        text: 'Save this backup to Google Drive or keep safely.',
        files: [file]
      });
      return 'web-share';
    }
  } catch (err) {
    if (err?.name === 'AbortError') return 'cancelled';
  }

  downloadLocalBackup(state, filterDates);
  return 'downloaded';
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
