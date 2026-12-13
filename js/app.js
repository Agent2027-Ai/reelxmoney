import {
  loadState, saveState, createEmptyState, createSampleState, normalizeState,
  computeBalances, formatMoney, reconcileAccountBalance, uid, todayISO, nowTime
} from './db.js';
import { startVoiceCapture, parseVoiceCommand, parseVoiceHybridAI, parseBankSMS } from './voice.js';
import { exportPDF, exportWord, exportExcel } from './export.js';
import { startAlarm, stopAlarm, requestNotificationPermission } from './alarm.js';
import { downloadLocalBackup, shareBackupToDrive, parseBackupFile } from './backup.js';
import { renderQrSVG, shareQrCard } from './qr.js';
import {
  isCloudConfigured, getCloudSession, hasPendingCloudSync,
  cloudSignUp, cloudSignIn, cloudSignOut,
  pushCloudState, pullCloudState, scheduleSilentCloudSync
} from './cloud.js';

let state = null;
let currentView = 'home';
let statementMode = 'daily';
let showFilters = false;
let statementFilter = { search: '', account: 'all', type: 'all', category: 'all', from: '', to: '' };
let analyticsPeriod = 'monthly'; // 'daily' | 'weekly' | 'monthly' | 'yearly'
let analyticsDate = todayISO(0);
let analyticsMonth = new Date().getMonth();
let analyticsYear = new Date().getFullYear();
let selectedCategory = null;
let calMonth = new Date().getMonth();
let calYear = new Date().getFullYear();
let selectedCalDate = todayISO(0);
let planTab = 'goals'; // 'goals' | 'bills' | 'receivables' | 'loans'
let homeHistoryDate = '';
let showHomeHistoryPicker = false;
let pendingUpiPayment = null;
let searchDebounceTimer = null;
let lastVoiceSaved = null;
let activeCameraStream = null;
let alarmCheckedToday = false;
let activeAlarmTarget = null; // { kind: 'loan' | 'reminder', id: string }
let deferredInstallPrompt = null;
let pinEntry = '';

function haptic(ms = 12) {
  try {
    if (navigator.vibrate) navigator.vibrate(ms);
  } catch (_) {}
}

function evalMiniMath(raw) {
  const cleaned = String(raw || '').replace(/[^0-9.+\-*/() ]/g, '').trim();
  if (!cleaned) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) return parseFloat(cleaned);
  // Safe arithmetic parser (+, -, *, /) without eval
  try {
    const tokens = cleaned.match(/\d+(?:\.\d+)?|[+\-*/]/g);
    if (!tokens || !tokens.length) return NaN;
    // First pass: * and /
    const stack = [];
    let i = 0;
    let cur = parseFloat(tokens[0]);
    if (Number.isNaN(cur)) return NaN;
    i = 1;
    while (i < tokens.length) {
      const op = tokens[i++];
      const next = parseFloat(tokens[i++]);
      if (Number.isNaN(next)) return NaN;
      if (op === '*') cur *= next;
      else if (op === '/') cur = next !== 0 ? cur / next : NaN;
      else {
        stack.push(cur, op);
        cur = next;
      }
    }
    stack.push(cur);
    // Second pass: + and -
    let res = stack[0];
    for (let j = 1; j < stack.length; j += 2) {
      const op = stack[j];
      const val = stack[j + 1];
      res = op === '+' ? res + val : res - val;
    }
    return Number.isFinite(res) ? Math.round(res * 100) / 100 : NaN;
  } catch (_) {
    return NaN;
  }
}

const CHART_COLORS = ['#d8b56c', '#34d399', '#e59f54', '#f87171', '#a78bfa', '#38bdf8', '#f472b6', '#a3e635', '#fb923c', '#94a3b8'];

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime12(hhmm) {
  if (!hhmm || !hhmm.includes(':')) return '';
  const [hStr, mStr] = hhmm.split(':');
  let h = parseInt(hStr, 10);
  if (Number.isNaN(h)) return hhmm;
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${mStr} ${ampm}`;
}

function maskMoney(amount, cur) {
  return state?.settings?.hideBalances ? `${cur}•••••` : formatMoney(amount, cur);
}

function toast(msg, undoFn = null) {
  const el = $('#toast');
  el.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  if (typeof undoFn === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-undo-btn';
    btn.textContent = 'Undo';
    btn.addEventListener('click', async () => {
      clearTimeout(toast._t);
      el.classList.add('hidden');
      await undoFn();
    });
    el.appendChild(btn);
  }
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), undoFn ? 5000 : 2800);
}

function luxSvg(paths, cls = 'ico-lux') {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
}

const CATEGORY_META = {
  Food: { icon: luxSvg('<path d="M7 3v6.5a2.5 2.5 0 0 0 5 0V3M9.5 3v18M17 3v18M17 3c2.4 1.5 2.4 6.5 0 8.5"/>') },
  Travel: { icon: luxSvg('<path d="M5 14l1.5-5A2 2 0 0 1 8.4 7.5h7.2a2 2 0 0 1 1.9 1.5L19 14"/><rect x="3" y="13.5" width="18" height="4.5" rx="1.5"/><circle cx="7" cy="18.5" r="1.5"/><circle cx="17" cy="18.5" r="1.5"/>') },
  Rent: { icon: luxSvg('<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>') },
  EMI: { icon: luxSvg('<path d="M12 3 3 8h18L12 3zM5 10v7M9 10v7M15 10v7M19 10v7M3 19h18"/>') },
  Bills: { icon: luxSvg('<path d="M13 2 4.5 13.5H12L11 22l8.5-11.5H12L13 2z"/>') },
  Shopping: { icon: luxSvg('<path d="M6 8h12l-1 12H7L6 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>') },
  Health: { icon: luxSvg('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M9 6V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6M12 9.5v6M9 12.5h6"/>') },
  Fees: { icon: luxSvg('<path d="M2 10l10-5 10 5-10 5-10-5z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5M22 10v6"/>') },
  Lending: { icon: luxSvg('<path d="M7 8h12l-3-3M19 8l-3 3M17 16H5l3-3M5 16l3 3"/>') },
  Salary: { icon: luxSvg('<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>') },
  Refund: { icon: luxSvg('<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5"/><path d="M4 4v4.5h4.5"/>') },
  Other: { icon: luxSvg('<path d="M20.2 13.2 13.2 20.2a1.8 1.8 0 0 1-2.5 0L3.5 13V4.5H12l8.2 8.2a.9.9 0 0 1 0 .5z"/><circle cx="8" cy="8.5" r="1.2"/>') }
};

function categoryIconMeta(cat) {
  return CATEGORY_META[cat] || CATEGORY_META.Other;
}

function computeLoggingStreak() {
  const dates = new Set(
    (state?.transactions || [])
      .filter((t) => !isAdjustmentTx(t) && t.date)
      .map((t) => t.date)
  );
  if (!dates.size) return 0;
  let streak = 0;
  let offset = dates.has(todayISO(0)) ? 0 : dates.has(todayISO(-1)) ? -1 : null;
  if (offset === null) return 0;
  while (dates.has(todayISO(offset))) {
    streak++;
    offset--;
  }
  return streak;
}

function computeSafeToSpendToday() {
  const today = todayISO(0);
  const monthPrefix = today.slice(0, 7);
  const totalBudget = Object.values(state.budgets || {}).reduce((s, v) => s + (Number(v) || 0), 0);
  if (totalBudget <= 0) return null;
  const monthDebits = state.transactions
    .filter((t) => t.type === 'debit' && !isAdjustmentTx(t) && t.date.startsWith(monthPrefix))
    .reduce((s, t) => s + Number(t.amount), 0);
  const now = new Date();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(1, daysInMonth - now.getDate() + 1);
  const remaining = totalBudget - monthDebits;
  return {
    remaining,
    perDay: Math.max(0, Math.round(remaining / daysLeft)),
    daysLeft,
    overBy: remaining < 0 ? Math.abs(remaining) : 0
  };
}

function computeWeeklyPulse() {
  const thisStart = todayISO(-6);
  const prevStart = todayISO(-13);
  const prevEnd = todayISO(-7);
  const today = todayISO(0);
  const debits = (state?.transactions || []).filter((t) => t.type === 'debit' && !isAdjustmentTx(t));
  const thisWeek = debits.filter((t) => t.date >= thisStart && t.date <= today);
  const prevWeek = debits.filter((t) => t.date >= prevStart && t.date <= prevEnd);
  const thisTotal = thisWeek.reduce((s, t) => s + Number(t.amount), 0);
  const prevTotal = prevWeek.reduce((s, t) => s + Number(t.amount), 0);
  const byCat = {};
  for (const t of thisWeek) byCat[t.category] = (byCat[t.category] || 0) + Number(t.amount);
  const top = Object.entries(byCat).sort((a, b) => b[1] - a[1])[0];
  let diffPct = null;
  if (prevTotal > 0) diffPct = Math.round(((thisTotal - prevTotal) / prevTotal) * 100);
  return { thisTotal, prevTotal, diffPct, topCat: top?.[0] || '', topAmt: top?.[1] || 0 };
}

function getFrequentExpenses(limit = 5) {
  const map = new Map();
  for (const tx of (state?.transactions || [])) {
    if (isAdjustmentTx(tx) || tx.type !== 'debit') continue;
    const key = `${(tx.note || tx.category).trim().toLowerCase()}|${tx.category}|${tx.amount}`;
    const prev = map.get(key);
    if (prev) {
      prev.count += 1;
      if ((tx.createdAt || 0) > prev.lastUsed) prev.lastUsed = tx.createdAt || 0;
    } else {
      map.set(key, {
        label: tx.note || tx.category,
        category: tx.category,
        amount: Number(tx.amount),
        account: tx.account,
        type: 'debit',
        count: 1,
        lastUsed: tx.createdAt || 0
      });
    }
  }
  return [...map.values()]
    .sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed)
    .slice(0, limit);
}

function checkBudgetAlert(category, cur) {
  const limit = Number(state?.budgets?.[category] || 0);
  if (!limit || limit <= 0) return '';
  const monthPrefix = todayISO(0).slice(0, 7);
  const spent = state.transactions
    .filter((t) => t.type === 'debit' && !isAdjustmentTx(t) && t.category === category && t.date.startsWith(monthPrefix))
    .reduce((s, t) => s + Number(t.amount), 0);
  const pct = Math.round((spent / limit) * 100);
  if (pct >= 100) return ` · ⚠️ ${category} budget exceeded (${pct}% of ${formatMoney(limit, cur)})`;
  if (pct >= 80) return ` · ⚠️ ${category} budget at ${pct}%`;
  return '';
}

function checkEveningNudge() {
  if (!state?.settings?.eveningReminder) return;
  const h = new Date().getHours();
  if (h < 21) return;
  const today = todayISO(0);
  const key = `reelx_nudge_${today}`;
  if (localStorage.getItem(key)) return;
  const loggedToday = state.transactions.some((t) => t.date === today && !isAdjustmentTx(t));
  if (!loggedToday) {
    localStorage.setItem(key, '1');
    toast("Evening check-in: Log today's spends in 10s with AI Mic!");
  }
}

function isAdjustmentTx(tx) {
  return Boolean(tx?.isAdjustment || /Balance Verif|Avl Bal Sync|Post-Payment Balance Check/i.test(tx?.note || ''));
}

function updateProfileAvatar() {
  const av = $('#profileAvatarBtn');
  if (!av || !state) return;
  const nm = state.settings.userName || state.settings.userEmail || 'R';
  av.textContent = (nm[0] || 'R').toUpperCase();
}

function getAccountBalance(accId) {
  const bal = computeBalances(state);
  if (accId === 'upi') return bal.upi;
  if (accId === 'cash') return bal.cash;
  if (bal.banks[accId] !== undefined) return bal.banks[accId];
  return bal.bankTotal;
}

function accountLabel(accId) {
  if (!accId) return 'UPI';
  if (accId === 'upi') return 'UPI';
  if (accId === 'cash') return 'Cash';
  if (accId === 'bank') return state?.bankAccounts?.[0]?.name || 'Bank';
  const b = state?.bankAccounts?.find((x) => x.id === accId);
  return b ? b.name : accId.toUpperCase();
}

function accountOptionsHtml(selected = 'upi') {
  const banks = (state?.bankAccounts || []).map((b) =>
    `<option value="${esc(b.id)}" ${selected === b.id ? 'selected' : ''}>${esc(b.name)}${b.last4 ? ` (XX${esc(b.last4)})` : ''}</option>`
  ).join('');
  return `
    <option value="upi" ${selected === 'upi' ? 'selected' : ''}>UPI</option>
    ${banks || `<option value="bank" ${selected === 'bank' ? 'selected' : ''}>Bank</option>`}
    <option value="cash" ${selected === 'cash' ? 'selected' : ''}>Cash</option>`;
}

async function persist() {
  await saveState(state);
  if (state.settings.emailVerified && state.settings.userEmail) {
    try {
      localStorage.setItem(`reelx_email_sync_${state.settings.userEmail}`, JSON.stringify(state));
    } catch (_) {}
  }
  try {
    if (window.ReelxAndroid?.syncWidgetNumbers) {
      const bal = computeBalances(state);
      window.ReelxAndroid.syncWidgetNumbers(
        Number(bal.total) || 0,
        Number(bal.bankTotal) || 0,
        Number(bal.upi) || 0,
        Number(bal.cash) || 0,
        state.settings.currency || '₹'
      );
    }
  } catch (_) {}
  scheduleSilentCloudSync(() => state, async (syncedAt) => {
    state.settings.lastBackupAt = syncedAt;
    await saveState(state);
  });
}

function addMonthsISO(iso, months = 1) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1 + months, d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function daysBetween(aISO, bISO) {
  return Math.round((new Date(bISO + 'T00:00:00') - new Date(aISO + 'T00:00:00')) / 86400000);
}

/* ==================== IMAGE COMPRESSION FOR RECEIPTS ==================== */
function compressReceiptImage(file, maxDim = 720, quality = 0.65) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Could not read image'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('Failed to load file'));
    reader.readAsDataURL(file);
  });
}

/* ==================== PIN LOCK ==================== */
function updateLockUI() {
  const hasPin = Boolean(state?.settings?.pinCode);
  $('#lockNowBtn')?.classList.toggle('hidden', !hasPin);
}

function showPinLock() {
  if (!state?.settings?.pinCode) return;
  pinEntry = '';
  renderPinDots();
  $('#pinPrompt').textContent = 'Enter your 4-digit PIN';
  $('#pinOverlay').classList.remove('hidden');
}

function renderPinDots() {
  const dots = $$('#pinDots span');
  dots.forEach((d, i) => d.classList.toggle('filled', i < pinEntry.length));
}

function handlePinTap(val) {
  haptic(10);
  if (val === 'clear') {
    pinEntry = '';
  } else if (val === 'back') {
    pinEntry = pinEntry.slice(0, -1);
  } else if (pinEntry.length < 4) {
    pinEntry += val;
  }
  renderPinDots();
  if (pinEntry.length === 4) {
    if (pinEntry === state.settings.pinCode) {
      $('#pinOverlay').classList.add('hidden');
      pinEntry = '';
      renderPinDots();
    } else {
      $('#pinPrompt').textContent = 'Incorrect PIN — try again';
      pinEntry = '';
      setTimeout(renderPinDots, 250);
    }
  }
}

/* ==================== THEME & ALARMS ==================== */
function applyTheme() {
  const theme = state.settings.theme || 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  $('#themeToggleBtn').textContent = theme === 'dark' ? 'Light Mode' : 'Dark Mode';
}

function getDueLoansForAlert() {
  const today = todayISO(0);
  return (state.loans || []).filter((l) => {
    const remMonths = Math.max(0, Number(l.totalMonths) - Number(l.paidMonths));
    if (remMonths <= 0 || l.alertEnabled === false || !l.nextDueDate) return false;
    const daysBefore = Number.isFinite(Number(l.alertDaysBefore)) ? Math.max(0, Number(l.alertDaysBefore)) : 3;
    return daysBetween(today, l.nextDueDate) <= daysBefore;
  });
}

function getDueBillsForAlert() {
  const today = todayISO(0);
  return (state.reminders || []).filter((r) => {
    if (r.status === 'paid' || r.alarmEnabled === false || !r.dueDate) return false;
    const daysBefore = Number.isFinite(Number(r.alertDaysBefore)) ? Math.max(0, Number(r.alertDaysBefore)) : 3;
    return daysBetween(today, r.dueDate) <= daysBefore;
  });
}

function getDueReceivablesForAlert() {
  const today = todayISO(0);
  return (state.receivables || []).filter((r) => {
    const rem = Math.max(0, Number(r.totalAmount) - Number(r.receivedAmount));
    if (r.status === 'received' || rem <= 0 || r.alertEnabled === false || !r.expectedDate) return false;
    const daysBefore = Number.isFinite(Number(r.alertDaysBefore)) ? Math.max(0, Number(r.alertDaysBefore)) : 3;
    return daysBetween(today, r.expectedDate) <= daysBefore;
  });
}

function updateDueBadge() {
  const dueCount = getDueBillsForAlert().length + getDueLoansForAlert().length + getDueReceivablesForAlert().length;
  const badge = $('#dueBadge');
  if (dueCount > 0) {
    badge.textContent = dueCount;
    badge.style.display = 'inline-block';
  } else {
    badge.style.display = 'none';
  }
}

function formatDueWhen(dateISO) {
  const d = daysBetween(todayISO(0), dateISO);
  if (d < 0) return `OVERDUE by ${Math.abs(d)}d`;
  if (d === 0) return 'DUE TODAY';
  return `due in ${d} day${d > 1 ? 's' : ''}`;
}

function checkDueAlarms() {
  if (alarmCheckedToday) return;
  const dueLoans = getDueLoansForAlert();
  const dueBills = getDueBillsForAlert();
  const dueRecs = getDueReceivablesForAlert();
  let msg = '';
  let btnLabel = 'Pay Now';
  activeAlarmTarget = null;
  if (dueLoans.length) {
    const first = dueLoans[0];
    activeAlarmTarget = { kind: 'loan', id: first.id };
    msg = `Loan EMI Alert (${formatDueWhen(first.nextDueDate)}): ${first.name} (${formatMoney(first.emiAmount, state.settings.currency)}) · ${first.nextDueDate}`;
  } else if (dueBills.length) {
    const first = dueBills[0];
    activeAlarmTarget = { kind: 'reminder', id: first.id };
    msg = `Bill Alert (${formatDueWhen(first.dueDate)}): ${first.title} (${formatMoney(first.amount, state.settings.currency)}) · ${first.dueDate}`;
  } else if (dueRecs.length) {
    const first = dueRecs[0];
    const rem = Math.max(0, Number(first.totalAmount) - Number(first.receivedAmount));
    activeAlarmTarget = { kind: 'receivable', id: first.id };
    btnLabel = 'Confirm Receipt';
    msg = `Owed to You (${formatDueWhen(first.expectedDate)}): ${first.source} (${formatMoney(rem, state.settings.currency)}) · ${first.expectedDate}`;
  }
  if (msg) {
    alarmCheckedToday = true;
    startAlarm(msg, (text) => {
      $('#alarmBannerText').textContent = text;
      const payBtn = $('#payAlarmNowBtn');
      if (payBtn) {
        payBtn.textContent = btnLabel;
        payBtn.classList.toggle('hidden', !activeAlarmTarget);
      }
      $('#alarmBanner').classList.remove('hidden');
    });
  }
}

/* ==================== RUNNING BALANCE LEDGER ==================== */
function getLedgerRows(filter = null) {
  const sortedAsc = [...state.transactions].sort((a, b) =>
    (a.date + (a.time || '00:00')).localeCompare(b.date + (b.time || '00:00')) || (a.createdAt - b.createdAt)
  );

  const accFilter = filter?.account && filter.account !== 'all' ? filter.account : null;
  const banksOpening = (state.bankAccounts || []).reduce((s, b) => s + (Number(b.openingBalance) || 0), 0);
  const matchedAcc = accFilter ? (state.bankAccounts || []).find((b) => b.id === accFilter) : null;
  let running = accFilter
    ? (matchedAcc ? (Number(matchedAcc.openingBalance) || 0) : (Number(state.openingBalances?.[accFilter]) || 0))
    : (banksOpening + (state.bankAccounts?.length ? 0 : (Number(state.openingBalances.bank) || 0)) + (Number(state.openingBalances.upi) || 0) + (Number(state.openingBalances.cash) || 0));

  const enriched = [];
  for (const tx of sortedAsc) {
    const amt = Number(tx.amount) || 0;
    const txAcc = (tx.account === 'bank' && state.bankAccounts?.length) ? state.bankAccounts[0].id : tx.account;
    if (accFilter) {
      if (tx.type === 'debit' && txAcc === accFilter) running -= amt;
      else if (tx.type === 'credit' && txAcc === accFilter) running += amt;
      else continue;
    } else {
      if (tx.type === 'debit') running -= amt;
      else if (tx.type === 'credit') running += amt;
    }
    enriched.push({ ...tx, runningBalance: running, accountLabel: accountLabel(tx.account) });
  }

  let rows = enriched.reverse();
  if (filter) {
    if (filter.type && filter.type !== 'all') rows = rows.filter((r) => r.type === filter.type);
    if (filter.category && filter.category !== 'all') rows = rows.filter((r) => r.category === filter.category);
    if (filter.from) rows = rows.filter((r) => r.date >= filter.from);
    if (filter.to) rows = rows.filter((r) => r.date <= filter.to);
    if (filter.search) {
      const q = filter.search.toLowerCase();
      rows = rows.filter((r) =>
        (r.category || '').toLowerCase().includes(q) ||
        (r.note || '').toLowerCase().includes(q) ||
        (r.account || '').toLowerCase().includes(q) ||
        (r.accountLabel || '').toLowerCase().includes(q) ||
        String(r.amount).includes(q)
      );
    }
  }
  return rows;
}

/* ==================== SHARED WALLET LIST ==================== */
function renderEmptyState(message = 'No transactions yet.') {
  return `
    <div class="empty-state">
      <div class="empty-state-msg">${esc(message)}</div>
      <div class="empty-state-actions">
        <button type="button" class="btn btn-primary btn-sm" data-empty-add>+ Add Entry</button>
        <button type="button" class="btn btn-secondary btn-sm" data-empty-mic>🎙 AI Mic</button>
      </div>
    </div>`;
}

function renderTxList(rows, showBalance = true) {
  const cur = state.settings.currency;
  if (!rows.length) return renderEmptyState('No transactions here yet — log one in seconds.');
  return `
    <div class="tx-list">
      ${rows.map((r) => {
        const cls = r.type === 'debit' ? 'amt-debit' : r.type === 'credit' ? 'amt-credit' : '';
        const sign = r.type === 'debit' ? '-' : r.type === 'credit' ? '+' : '⇄ ';
        const mode = accountLabel(r.account);
        const meta = categoryIconMeta(r.category);
        return `
          <div class="tx-item" data-open-tx="${r.id}" title="Click to edit or delete">
            <div class="tx-left">
              <div class="tx-dot">${meta.icon}</div>
              <div style="min-width:0;">
                <div class="tx-title">${esc(r.note || r.category)}</div>
                <div class="tx-meta">
                  <span>${esc(r.category)}</span>
                  <span>·</span>
                  <span>${esc(mode)}</span>
                  <span>·</span>
                  <span>${r.date}${r.time ? ` · ${formatTime12(r.time)}` : ''}</span>
                  ${r.receipt ? '<span class="pill">Receipt</span>' : ''}
                </div>
              </div>
            </div>
            <div class="tx-right">
              <div class="${cls}">${sign}${formatMoney(r.amount, cur)}</div>
              ${showBalance ? `<div class="tx-bal">Bal ${maskMoney(r.runningBalance, cur)}</div>` : ''}
            </div>
          </div>`;
      }).join('')}
    </div>`;
}

function bindTxRowClicks(root) {
  $$('[data-open-tx]', root).forEach((el) => {
    el.addEventListener('click', () => {
      const tx = state.transactions.find((t) => t.id === el.dataset.openTx);
      if (tx) openTxModal(tx);
    });
  });
  $$('[data-empty-add]', root).forEach((el) => el.addEventListener('click', () => openTxModal()));
  $$('[data-empty-mic]', root).forEach((el) => el.addEventListener('click', () => triggerDirectVoiceSave($('#voiceBtn'), null)));
}

/* ==================== VIEW ROUTER ==================== */
const VIEW_TITLES = {
  home: 'Home',
  statement: 'Statement',
  analytics: 'Spend',
  calendar: 'Calendar',
  loans: 'Plan',
  settings: 'Settings'
};

const VIEW_ORDER = ['home', 'statement', 'analytics', 'calendar', 'loans', 'settings'];

function setView(view) {
  const prevIdx = VIEW_ORDER.indexOf(currentView);
  const nextIdx = VIEW_ORDER.indexOf(view);
  currentView = view;
  $('#viewTitle').textContent = VIEW_TITLES[view] || 'Reelxmoney';
  $$('[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));

  const content = $('#appContent');
  content.classList.remove('slide-left', 'slide-right');
  void content.offsetWidth; // trigger smooth GPU slide
  content.classList.add(nextIdx >= prevIdx ? 'slide-right' : 'slide-left');
  render();
}

function render() {
  updateDueBadge();
  updateLockUI();
  const root = $('#appContent');
  if (currentView === 'home') renderHome(root);
  else if (currentView === 'statement') renderStatement(root);
  else if (currentView === 'analytics') renderAnalytics(root);
  else if (currentView === 'calendar') renderCalendar(root);
  else if (currentView === 'loans') renderPlan(root);
  else if (currentView === 'settings') renderSettings(root);
}

/* ==================== 1. MINIMAL HOME VIEW ==================== */
function greetingText() {
  const h = new Date().getHours();
  if (h < 12) return 'Good Morning';
  if (h < 17) return 'Good Afternoon';
  return 'Good Evening';
}

function buildRingSVG(pct, size = 78, stroke = 8, color = 'var(--primary)') {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const dash = (clamped / 100) * c;
  return `
    <div class="ring-wrap" style="width:${size}px;height:${size}px;">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="${stroke}"/>
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round"
          stroke-dasharray="${dash.toFixed(1)} ${(c - dash).toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      </svg>
      <div class="ring-val">${clamped}%</div>
    </div>`;
}

function renderHome(root) {
  const bal = computeBalances(state);
  const cur = state.settings.currency;
  const today = todayISO(0);
  const hidden = Boolean(state.settings.hideBalances);

  const todayDebits = state.transactions
    .filter((t) => t.date === today && t.type === 'debit' && !isAdjustmentTx(t))
    .reduce((s, t) => s + Number(t.amount), 0);

  const monthPrefix = today.slice(0, 7);
  const monthDebits = state.transactions
    .filter((t) => t.type === 'debit' && !isAdjustmentTx(t) && t.date.startsWith(monthPrefix))
    .reduce((s, t) => s + Number(t.amount), 0);
  const totalBudget = Object.values(state.budgets || {}).reduce((s, v) => s + (Number(v) || 0), 0);
  const budgetPct = totalBudget > 0 ? Math.round((monthDebits / totalBudget) * 100) : 0;
  const ringColor = budgetPct >= 100 ? 'var(--debit)' : budgetPct >= 80 ? 'var(--warn)' : 'var(--primary)';

  const recent = homeHistoryDate
    ? getLedgerRows({ from: homeHistoryDate, to: homeHistoryDate })
    : getLedgerRows().slice(0, 10);
  const histDebit = recent.filter((r) => r.type === 'debit').reduce((s, r) => s + Number(r.amount), 0);
  const histCredit = recent.filter((r) => r.type === 'credit').reduce((s, r) => s + Number(r.amount), 0);

  const displayName = state.settings.userName || (state.settings.userEmail ? state.settings.userEmail.split('@')[0] : 'there');
  const streak = computeLoggingStreak();
  const safeToday = computeSafeToSpendToday();

  const stackedBanks = (state.bankAccounts || []).map((b, i) => `
    <div class="phys-card phys-bank tone-${i % 3}" data-bank-qr="${esc(b.upiId)}" title="Tap to show ${esc(b.name)} Receive QR">
      <div>
        <span class="phys-bank-name">${esc(b.name)}</span>
        ${b.last4 ? `<span class="phys-bank-num">•••• ${esc(b.last4)}</span>` : ''}
      </div>
      <div class="phys-bank-bal">${maskMoney(bal.banks[b.id] || 0, cur)}</div>
    </div>`).join('');

  const chipSvg = `<svg width="28" height="21" viewBox="0 0 26 20" fill="none" style="color:#d8b56c;flex-shrink:0;">
    <rect x="1" y="1" width="24" height="18" rx="3.5" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.2"/>
    <path d="M9 1v18M17 1v18M1 7h8M17 7h8M1 13h8M17 13h8" stroke="currentColor" stroke-opacity="0.45" stroke-width="1"/>
  </svg>`;

  root.innerHTML = `
    <div class="greeting-row">
      <div>
        <div class="greeting-hi">${greetingText()}, ${esc(displayName)}</div>
        <div class="greeting-sub">Here's your live financial snapshot.</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        ${streak > 0 ? `<span class="streak-pill" title="Daily tracking streak">🔥 ${streak}d</span>` : ''}
        <button class="btn btn-secondary btn-sm" id="homeCalQuickBtn">Calendar</button>
      </div>
    </div>

    <section class="wallet-stack">
      ${stackedBanks}
      <div class="phys-card phys-vault">
        <div class="vault-head">
          <div>
            <div class="vault-lbl">
              <span>Total Combined Balance</span>
              <span class="vault-actions">
                <button class="privacy-btn" id="togglePrivacyBtn">${hidden ? 'Show' : 'Hide'}</button>
                <button class="privacy-btn" id="verifyBalQuickBtn">Verify</button>
              </span>
            </div>
            <div class="vault-total">${maskMoney(bal.total, cur)}</div>
          </div>
          ${chipSvg}
        </div>
        <div class="vault-foot">
          <span>UPI <b>${maskMoney(bal.upi, cur)}</b> &nbsp;·&nbsp; Cash <b>${maskMoney(bal.cash, cur)}</b></span>
          <span style="color:#fda4af;font-weight:700;">Today -${maskMoney(todayDebits, cur)}</span>
        </div>
      </div>
    </section>

    <section class="card ring-card">
      ${buildRingSVG(totalBudget > 0 ? budgetPct : 0, 78, 8, ringColor)}
      <div style="flex:1;min-width:0;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="card-title">Monthly Budget Progress</div>
          <button class="btn-ghost btn-sm" id="homeGoAnalytics">Analytics →</button>
        </div>
        <div class="card-sub" style="margin-top:3px;">
          ${totalBudget > 0
            ? `Spent <b class="amt-debit">${formatMoney(monthDebits, cur)}</b> of <b>${formatMoney(totalBudget, cur)}</b> this month`
            : `Spent <b class="amt-debit">${formatMoney(monthDebits, cur)}</b> this month · Tap Analytics to set category budgets`}
        </div>
        ${safeToday ? `
          <div class="safe-pill ${safeToday.overBy > 0 ? 'over' : ''}">
            ${safeToday.overBy > 0
              ? `Over monthly budget by ${formatMoney(safeToday.overBy, cur)}`
              : `Safe to spend today: <b>${formatMoney(safeToday.perDay, cur)}/day</b> (${safeToday.daysLeft}d left)`}
          </div>` : ''}
      </div>
    </section>

    <div class="action-strip">
      <button class="action-pill" id="qaScan">
        <div class="act-badge indigo"><svg class="ico" viewBox="0 0 24 24"><path d="M4 8V6a2 2 0 0 1 2-2h2m8 0h2a2 2 0 0 1 2 2v2m0 8v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10"/></svg></div>
        Scan &amp; Pay
      </button>
      <button class="action-pill" id="qaReceive">
        <div class="act-badge mint"><svg class="ico" viewBox="0 0 24 24"><path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 3h2m2 0h2m-6 3h6m-4-6h4"/></svg></div>
        Receive QR
      </button>
      <button class="action-pill" id="qaSplit">
        <div class="act-badge amber"><svg class="ico" viewBox="0 0 24 24"><path d="M5 12h14M12 6h.01M12 18h.01" stroke-width="2.2"/></svg></div>
        Split Bill
      </button>
      <button class="action-pill" id="qaHistory">
        <div class="act-badge rose"><svg class="ico" viewBox="0 0 24 24"><path d="M12 8v4l3 2m6-2a9 9 0 1 1-2.6-6.4L21 8"/></svg></div>
        History
      </button>
    </div>

    <section class="card" id="homeRecentCard">
      <div class="card-header">
        <div>
          <div class="card-title">${homeHistoryDate ? `History · ${homeHistoryDate}` : 'Recent Activity'}</div>
          <div class="card-sub">${homeHistoryDate
            ? `${recent.length} entry(s) · Money Out <b class="amt-debit">${formatMoney(histDebit, cur)}</b> · Money In <b class="amt-credit">${formatMoney(histCredit, cur)}</b>`
            : 'Tap any entry to edit or view receipt'}</div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          ${(showHomeHistoryPicker || homeHistoryDate) ? `
            <input id="homeHistDateInput" type="date" class="form-input" value="${homeHistoryDate || todayISO(0)}" style="width:auto;padding:5px 9px;font-size:12.5px;">
            ${homeHistoryDate ? '<button class="btn-ghost btn-sm" id="clearHomeHistBtn">Show All</button>' : ''}
          ` : ''}
          <button class="btn-ghost btn-sm" id="goStmtBtn">Statement →</button>
        </div>
      </div>
      ${renderTxList(recent, true)}
    </section>
  `;

  $('#togglePrivacyBtn').addEventListener('click', async () => {
    state.settings.hideBalances = !state.settings.hideBalances;
    await persist();
    render();
  });
  $('#verifyBalQuickBtn').addEventListener('click', () => openVerifyBalanceModal());
  $('#homeCalQuickBtn').addEventListener('click', () => setView('calendar'));
  $('#homeGoAnalytics').addEventListener('click', () => setView('analytics'));
  $$('[data-bank-qr]').forEach((el) => el.addEventListener('click', async () => {
    state.settings.userUpiId = el.dataset.bankQr;
    await persist();
    openUpiModal('receive');
  }));
  $('#qaScan').addEventListener('click', () => openUpiModal('scan'));
  $('#qaReceive').addEventListener('click', () => openUpiModal('receive'));
  $('#qaSplit').addEventListener('click', () => openSplitBillModal());
  $('#qaHistory').addEventListener('click', () => {
    showHomeHistoryPicker = true;
    if (!homeHistoryDate) homeHistoryDate = todayISO(0);
    renderHome(root);
    $('#homeRecentCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#homeHistDateInput')?.addEventListener('change', (e) => {
    const v = e.target.value;
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    homeHistoryDate = v;
    renderHome(root);
  });
  $('#clearHomeHistBtn')?.addEventListener('click', () => { homeHistoryDate = ''; showHomeHistoryPicker = false; renderHome(root); });
  $('#goStmtBtn')?.addEventListener('click', () => setView('statement'));
  bindTxRowClicks(root);
}

/* ==================== 2. CLEAN STATEMENT VIEW ==================== */
function renderStatement(root) {
  const cur = state.settings.currency;
  const rows = getLedgerRows(statementFilter);
  const totalDebit = rows.filter((r) => r.type === 'debit').reduce((s, r) => s + Number(r.amount), 0);
  const totalCredit = rows.filter((r) => r.type === 'credit').reduce((s, r) => s + Number(r.amount), 0);

  const byDay = new Map();
  for (const r of rows) {
    if (!byDay.has(r.date)) byDay.set(r.date, []);
    byDay.get(r.date).push(r);
  }

  const activeFilters = [
    statementFilter.account !== 'all',
    statementFilter.type !== 'all',
    statementFilter.category !== 'all',
    Boolean(statementFilter.from),
    Boolean(statementFilter.to)
  ].filter(Boolean).length;

  root.innerHTML = `
    <section class="card no-print">
      <div class="search-row">
        <input id="fSearch" class="form-input" type="text" placeholder="Search note, bank, amount..." value="${esc(statementFilter.search)}" style="flex:1;min-width:140px;">
        ${statementFilter.search ? '<button class="btn btn-ghost btn-sm" id="clearSearchBtn" title="Clear search">✕</button>' : ''}
        <button class="btn btn-secondary btn-sm" id="toggleFiltersBtn">Filters${activeFilters ? ` (${activeFilters})` : ''}</button>
        <div class="dropdown">
          <button class="btn btn-secondary btn-sm" id="exportMenuBtn">Export ▾</button>
          <div class="dropdown-menu hidden" id="exportMenu">
            <button class="dropdown-item" id="expPdfBtn">Download PDF</button>
            <button class="dropdown-item" id="expWordBtn">Download Word (.doc)</button>
            <button class="dropdown-item" id="expExcelBtn">Download Excel (.xls)</button>
            <button class="dropdown-item" id="printStmtBtn">Print Statement</button>
          </div>
        </div>
      </div>

      ${showFilters ? `
      <div class="filter-drawer">
        <select id="fAccount" class="form-input">
          <option value="all" ${statementFilter.account === 'all' ? 'selected' : ''}>All Accounts</option>
          ${(state.bankAccounts || []).map((b) => `<option value="${esc(b.id)}" ${statementFilter.account === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
          <option value="upi" ${statementFilter.account === 'upi' ? 'selected' : ''}>UPI</option>
          <option value="cash" ${statementFilter.account === 'cash' ? 'selected' : ''}>Cash</option>
        </select>
        <select id="fType" class="form-input">
          <option value="all" ${statementFilter.type === 'all' ? 'selected' : ''}>All Types</option>
          <option value="debit" ${statementFilter.type === 'debit' ? 'selected' : ''}>Money Out (Expense)</option>
          <option value="credit" ${statementFilter.type === 'credit' ? 'selected' : ''}>Money In (Income)</option>
        </select>
        <select id="fCat" class="form-input">
          <option value="all">All Categories</option>
          ${state.categories.map((c) => `<option value="${esc(c)}" ${statementFilter.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <input id="fFrom" class="form-input" type="date" value="${statementFilter.from}" title="From Date">
        <input id="fTo" class="form-input" type="date" value="${statementFilter.to}" title="To Date">
        <button class="btn btn-ghost btn-sm" id="clearFiltersBtn">Clear</button>
      </div>` : ''}

      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;flex-wrap:wrap;gap:10px;">
        <div class="card-sub">
          Money Out: <b class="amt-debit">${formatMoney(totalDebit, cur)}</b> ·
          Money In: <b class="amt-credit">${formatMoney(totalCredit, cur)}</b> ·
          ${rows.length} entries
        </div>
        <div class="tabs">
          <button class="tab-btn ${statementMode === 'daily' ? 'active' : ''}" data-smode="daily">Daily</button>
          <button class="tab-btn ${statementMode === 'table' ? 'active' : ''}" data-smode="table">Passbook</button>
        </div>
      </div>
    </section>

    <section class="card">
      ${statementMode === 'table' ? renderPassbookTable(rows) : renderDailyGrouped(byDay)}
    </section>
  `;

  $('#fSearch').addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    statementFilter.search = e.target.value;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      renderStatement(root);
      const inp = $('#fSearch');
      if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (_) {} }
    }, 140);
  });
  $('#clearSearchBtn')?.addEventListener('click', () => { statementFilter.search = ''; renderStatement(root); });
  $('#toggleFiltersBtn').addEventListener('click', () => { showFilters = !showFilters; renderStatement(root); });
  $('#fAccount')?.addEventListener('change', (e) => { statementFilter.account = e.target.value; renderStatement(root); });
  $('#fType')?.addEventListener('change', (e) => { statementFilter.type = e.target.value; renderStatement(root); });
  $('#fCat')?.addEventListener('change', (e) => { statementFilter.category = e.target.value; renderStatement(root); });
  $('#fFrom')?.addEventListener('change', (e) => { statementFilter.from = e.target.value; renderStatement(root); });
  $('#fTo')?.addEventListener('change', (e) => { statementFilter.to = e.target.value; renderStatement(root); });
  $('#clearFiltersBtn')?.addEventListener('click', () => {
    statementFilter = { search: '', account: 'all', type: 'all', category: 'all', from: '', to: '' };
    renderStatement(root);
  });

  $$('[data-smode]').forEach((b) => b.addEventListener('click', () => { statementMode = b.dataset.smode; renderStatement(root); }));

  const menu = $('#exportMenu');
  $('#exportMenuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    menu.classList.toggle('hidden');
  });
  document.addEventListener('click', () => menu.classList.add('hidden'), { once: true });

  const exportMeta = {
    currency: cur,
    periodLabel: statementFilter.from || statementFilter.to ? `${statementFilter.from || 'Start'} to ${statementFilter.to || 'Today'}` : 'All Dates',
    accountLabel: statementFilter.account === 'all' ? 'All Accounts' : accountLabel(statementFilter.account),
    fileDate: todayISO(0)
  };
  $('#expPdfBtn').addEventListener('click', () => { exportPDF(rows, exportMeta); toast('PDF Statement downloaded'); });
  $('#expWordBtn').addEventListener('click', () => { exportWord(rows, exportMeta); toast('Word Statement downloaded'); });
  $('#expExcelBtn').addEventListener('click', () => { exportExcel(rows, exportMeta); toast('Excel Statement downloaded'); });
  $('#printStmtBtn').addEventListener('click', () => window.print());
  bindTxRowClicks(root);
}

function renderPassbookTable(rows) {
  const cur = state.settings.currency;
  if (!rows.length) return renderEmptyState('No matching transactions found.');
  return `
    <div class="table-wrap">
      <table class="statement">
        <thead>
          <tr><th>Date</th><th>Particulars</th><th class="col-mode">Mode</th><th class="text-right col-desktop-only">Debit</th><th class="text-right col-desktop-only">Credit</th><th class="text-right col-mobile-amt">Amount</th><th class="text-right">Balance</th></tr>
        </thead>
        <tbody>
          ${rows.map((r) => {
            const mode = accountLabel(r.account);
            const signCls = r.type === 'debit' ? 'amt-debit' : 'amt-credit';
            const signChar = r.type === 'debit' ? '-' : '+';
            return `<tr data-open-tx="${r.id}" style="cursor:pointer;">
              <td style="white-space:nowrap;">${r.date.slice(5)}${r.time ? `<div class="card-sub">${formatTime12(r.time)}</div>` : ''}</td>
              <td><b>${esc(r.category)}</b> <span class="mobile-mode-tag">· ${esc(mode)}</span>${r.note ? `<div class="card-sub">${esc(r.note)}</div>` : ''}</td>
              <td class="col-mode"><span class="pill">${esc(mode)}</span></td>
              <td class="text-right amt-debit col-desktop-only">${r.type === 'debit' ? formatMoney(r.amount, cur) : ''}</td>
              <td class="text-right amt-credit col-desktop-only">${r.type === 'credit' ? formatMoney(r.amount, cur) : ''}</td>
              <td class="text-right ${signCls} col-mobile-amt" style="white-space:nowrap;">${signChar}${formatMoney(r.amount, cur)}</td>
              <td class="text-right" style="font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;">${formatMoney(r.runningBalance, cur)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderDailyGrouped(byDay) {
  const cur = state.settings.currency;
  if (!byDay.size) return renderEmptyState('No matching transactions found.');

  return [...byDay.entries()].map(([date, list]) => {
    const daySpend = list.filter((r) => r.type === 'debit').reduce((s, r) => s + Number(r.amount), 0);
    const dayCredit = list.filter((r) => r.type === 'credit').reduce((s, r) => s + Number(r.amount), 0);
    const catTotals = {};
    for (const r of list) {
      if (r.type === 'debit') catTotals[r.category] = (catTotals[r.category] || 0) + Number(r.amount);
    }
    const chips = Object.entries(catTotals)
      .sort((a, b) => b[1] - a[1])
      .map(([cat, amt]) => `<span class="pill pill-debit">${esc(cat)} ${formatMoney(amt, cur)}</span>`)
      .join('');

    return `
      <div class="day-group">
        <div class="day-group-head">
          <div style="font-weight:700;font-size:13.5px;">${date}</div>
          <div style="display:flex;gap:12px;font-size:13px;">
            <span>Spent <b class="amt-debit">${formatMoney(daySpend, cur)}</b></span>
            ${dayCredit > 0 ? `<span>In <b class="amt-credit">+${formatMoney(dayCredit, cur)}</b></span>` : ''}
          </div>
        </div>
        ${chips ? `<div class="day-cat-chips">${chips}</div>` : ''}
        <div style="padding:0 10px;">${renderTxList(list, true)}</div>
      </div>`;
  }).join('');
}

/* ==================== 3. SPEND ANALYTICS (DONUT + DAILY TREND BAR + BUDGETS + DRILLDOWN) ==================== */
function buildDonutSVG(catList, totalSpend, cur) {
  if (!catList.length || totalSpend <= 0) return '<p class="card-sub">No spending in this period.</p>';
  const r = 50;
  const c = 2 * Math.PI * r;
  let offset = 0;

  const circles = catList.map(([cat, data], i) => {
    const dash = (data.total / totalSpend) * c;
    const color = CHART_COLORS[i % CHART_COLORS.length];
    const seg = `<circle cx="68" cy="68" r="${r}" fill="none" stroke="${color}" stroke-width="18" stroke-dasharray="${dash.toFixed(2)} ${(c - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 68 68)"><title>${esc(cat)}: ${formatMoney(data.total, cur)}</title></circle>`;
    offset += dash;
    return seg;
  }).join('');

  const legend = catList.slice(0, 5).map(([cat, data], i) => {
    const color = CHART_COLORS[i % CHART_COLORS.length];
    const pct = Math.round((data.total / totalSpend) * 100);
    return `
      <div class="legend-item">
        <span style="display:flex;align-items:center;gap:6px;"><span class="legend-dot" style="background:${color};"></span>${esc(cat)}</span>
        <span style="font-weight:600;">${pct}%</span>
      </div>`;
  }).join('');

  return `
    <div class="donut-wrap">
      <svg width="136" height="136" viewBox="0 0 136 136" aria-label="Category spend donut chart">
        <circle cx="68" cy="68" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="18"/>
        ${circles}
        <text x="68" y="64" text-anchor="middle" fill="var(--muted)" font-size="9.5" font-weight="600">SPENT</text>
        <text x="68" y="80" text-anchor="middle" fill="var(--text)" font-size="12.5" font-weight="800">${esc(formatMoney(totalSpend, cur))}</text>
      </svg>
      <div class="donut-legend">${legend}</div>
    </div>`;
}

function buildTrendBarSVG(debits, cur) {
  const byDay = {};
  for (const d of debits) byDay[d.date] = (byDay[d.date] || 0) + Number(d.amount);
  const days = Object.keys(byDay).sort().slice(-10);
  if (!days.length) return '<p class="card-sub">No daily trend yet.</p>';

  const maxVal = Math.max(...days.map((d) => byDay[d]), 1);
  const w = 340;
  const h = 140;
  const padX = 18;
  const topY = 16;
  const baseY = 108;

  const pts = days.map((d, i) => {
    const x = days.length === 1 ? w / 2 : padX + (i / (days.length - 1)) * (w - padX * 2);
    const y = baseY - (byDay[d] / maxVal) * (baseY - topY);
    return { x, y, d, val: byDay[d] };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`;

  const dots = pts.map((p) => `
    <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="var(--surface)" stroke="var(--primary)" stroke-width="2.5">
      <title>${p.d}: ${formatMoney(p.val, cur)}</title>
    </circle>
    <text x="${p.x.toFixed(1)}" y="128" text-anchor="middle" fill="var(--muted)" font-size="10">${p.d.slice(8)}</text>`).join('');

  return `
    <div>
      <div class="card-sub" style="margin-bottom:6px;">Spending Trend (peak ${formatMoney(maxVal, cur)})</div>
      <svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" aria-label="Spending trend area chart">
        <defs>
          <linearGradient id="rxAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#d8b56c" stop-opacity="0.34"/>
            <stop offset="100%" stop-color="#d8b56c" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        <line x1="${padX}" y1="${baseY}" x2="${w - padX}" y2="${baseY}" stroke="var(--border)" stroke-width="1"/>
        ${pts.length > 1 ? `<path d="${areaPath}" fill="url(#rxAreaGrad)"/><path d="${linePath}" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
        ${dots}
      </svg>
    </div>`;
}

function renderAnalytics(root) {
  const cur = state.settings.currency;
  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const years = [];
  for (let y = 2020; y <= 2032; y++) years.push(y);

  let periodLabel = '';
  let debits = [];
  let pickerHtml = '';

  if (analyticsPeriod === 'daily') {
    periodLabel = analyticsDate === todayISO(0) ? `Today (${analyticsDate})` : analyticsDate;
    debits = state.transactions.filter((t) => t.type === 'debit' && !isAdjustmentTx(t) && t.date === analyticsDate);
    pickerHtml = `<input id="anDatePick" type="date" class="form-input" value="${analyticsDate}" style="width:auto;padding:5px 10px;font-size:13px;">`;
  } else if (analyticsPeriod === 'weekly') {
    const endDt = new Date(analyticsDate + 'T00:00:00');
    const startDt = new Date(endDt);
    startDt.setDate(endDt.getDate() - 6);
    const startDay = `${startDt.getFullYear()}-${String(startDt.getMonth() + 1).padStart(2, '0')}-${String(startDt.getDate()).padStart(2, '0')}`;
    periodLabel = `Week: ${startDay} to ${analyticsDate}`;
    debits = state.transactions.filter((t) => t.type === 'debit' && !isAdjustmentTx(t) && t.date >= startDay && t.date <= analyticsDate);
    pickerHtml = `<input id="anDatePick" type="date" class="form-input" value="${analyticsDate}" title="Pick week ending date" style="width:auto;padding:5px 10px;font-size:13px;">`;
  } else if (analyticsPeriod === 'monthly') {
    const monthPrefix = `${analyticsYear}-${String(analyticsMonth + 1).padStart(2, '0')}`;
    periodLabel = `${months[analyticsMonth]} ${analyticsYear}`;
    debits = state.transactions.filter((t) => t.type === 'debit' && !isAdjustmentTx(t) && t.date.startsWith(monthPrefix));
    pickerHtml = `
      <select id="anMonthSel" class="form-input" style="width:auto;padding:5px 10px;font-size:13px;">
        ${months.map((m, i) => `<option value="${i}" ${i === analyticsMonth ? 'selected' : ''}>${m}</option>`).join('')}
      </select>
      <select id="anYearSel" class="form-input" style="width:auto;padding:5px 10px;font-size:13px;">
        ${years.map((y) => `<option value="${y}" ${y === analyticsYear ? 'selected' : ''}>${y}</option>`).join('')}
      </select>`;
  } else {
    const yrPrefix = String(analyticsYear);
    periodLabel = `Year ${analyticsYear}`;
    debits = state.transactions.filter((t) => t.type === 'debit' && !isAdjustmentTx(t) && t.date.startsWith(yrPrefix));
    pickerHtml = `
      <select id="anYearSel" class="form-input" style="width:auto;padding:5px 10px;font-size:13px;">
        ${years.map((y) => `<option value="${y}" ${y === analyticsYear ? 'selected' : ''}>${y}</option>`).join('')}
      </select>`;
  }

  const totalSpend = debits.reduce((s, t) => s + Number(t.amount), 0);
  const catMap = {};
  for (const t of debits) {
    if (!catMap[t.category]) catMap[t.category] = { total: 0, count: 0, items: [] };
    catMap[t.category].total += Number(t.amount);
    catMap[t.category].count += 1;
    catMap[t.category].items.push(t);
  }
  const catList = Object.entries(catMap).sort((a, b) => b[1].total - a[1].total);
  if (selectedCategory && !catMap[selectedCategory]) selectedCategory = catList[0]?.[0] || null;
  if (!selectedCategory && catList.length) selectedCategory = catList[0][0];

  let drillHtml = '<p class="card-sub">Select a category to view each day\'s spend.</p>';
  if (selectedCategory && catMap[selectedCategory]) {
    const items = [...catMap[selectedCategory].items].sort((a, b) => b.date.localeCompare(a.date));
    const dayMap = new Map();
    for (const it of items) {
      if (!dayMap.has(it.date)) dayMap.set(it.date, { total: 0, entries: [] });
      dayMap.get(it.date).total += Number(it.amount);
      dayMap.get(it.date).entries.push(it);
    }
    drillHtml = `
      <div style="margin-bottom:12px;">
        <div class="card-title">${esc(selectedCategory)} — Daily Breakdown</div>
        <div class="card-sub">Total <b class="amt-debit">${formatMoney(catMap[selectedCategory].total, cur)}</b> across ${dayMap.size} day(s)</div>
      </div>
      ${[...dayMap.entries()].map(([d, info]) => `
        <div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;font-weight:700;font-size:13.5px;margin-bottom:4px;">
            <span>${d}</span>
            <span class="amt-debit">-${formatMoney(info.total, cur)}</span>
          </div>
          ${info.entries.map((e) => `
            <div style="display:flex;justify-content:space-between;font-size:12.5px;color:var(--muted);padding:2px 0;">
              <span>${esc(e.note || e.category)} · ${esc(accountLabel(e.account))}${e.time ? ` · ${formatTime12(e.time)}` : ''}</span>
              <span>${formatMoney(e.amount, cur)}</span>
            </div>`).join('')}
        </div>`).join('')}
    `;
  }

  const pulse = computeWeeklyPulse();
  const pulseDiffText = pulse.diffPct === null
    ? 'Keep logging daily to unlock week-over-week trends'
    : pulse.diffPct <= 0
      ? `<b style="color:var(--credit);">${Math.abs(pulse.diffPct)}% less</b> than last week`
      : `<b style="color:var(--debit);">${pulse.diffPct}% more</b> than last week`;

  root.innerHTML = `
    <section class="pulse-banner">
      <div>
        <div style="font-size:12px;font-weight:700;color:var(--primary);text-transform:uppercase;letter-spacing:0.04em;">Weekly Money Pulse</div>
        <div style="font-size:13.5px;margin-top:2px;">
          Last 7 days: <b>${formatMoney(pulse.thisTotal, cur)}</b> · ${pulseDiffText}${pulse.topCat ? ` · Top: <b>${esc(pulse.topCat)}</b>` : ''}
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">${periodLabel}</div>
          <div class="card-sub">Total Spend: <b class="amt-debit">${formatMoney(totalSpend, cur)}</b></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          ${pickerHtml}
          <div class="tabs">
            <button class="tab-btn ${analyticsPeriod === 'daily' ? 'active' : ''}" data-period="daily">Daily</button>
            <button class="tab-btn ${analyticsPeriod === 'weekly' ? 'active' : ''}" data-period="weekly">Weekly</button>
            <button class="tab-btn ${analyticsPeriod === 'monthly' ? 'active' : ''}" data-period="monthly">Monthly</button>
            <button class="tab-btn ${analyticsPeriod === 'yearly' ? 'active' : ''}" data-period="yearly">Yearly</button>
          </div>
          <button class="btn btn-secondary btn-sm" id="setBudgetsBtn">Budgets</button>
        </div>
      </div>
      <div class="grid-2" style="align-items:center;">
        <div>${buildDonutSVG(catList, totalSpend, cur)}</div>
        <div>${buildTrendBarSVG(debits, cur)}</div>
      </div>
    </section>

    <div class="grid-2">
      <section class="card" style="display:flex;flex-direction:column;gap:8px;">
        <div class="card-title">Categories</div>
        ${catList.length ? catList.map(([cat, data], i) => {
          const pct = totalSpend ? Math.round((data.total / totalSpend) * 100) : 0;
          const budget = analyticsPeriod === 'monthly' ? Number(state.budgets?.[cat] || 0) : 0;
          const bPct = budget > 0 ? Math.round((data.total / budget) * 100) : pct;
          const barCls = budget > 0 ? (bPct >= 100 ? 'over' : bPct >= 80 ? 'warn' : '') : '';
          return `
            <div class="cat-row ${selectedCategory === cat ? 'selected' : ''}" data-cat="${esc(cat)}">
              <div class="cat-row-top">
                <span style="display:flex;align-items:center;gap:8px;">
                  <span class="tx-dot" style="width:28px;height:28px;">${categoryIconMeta(cat).icon}</span>
                  ${esc(cat)} <span class="card-sub">(${data.count})</span>
                </span>
                <span class="amt-debit">${formatMoney(data.total, cur)}</span>
              </div>
              <div class="bar-track"><div class="bar-fill ${barCls}" style="width:${Math.min(100, bPct)}%"></div></div>
              ${budget > 0 ? `<div style="display:flex;justify-content:space-between;font-size:11.5px;color:${bPct >= 100 ? 'var(--debit)' : bPct >= 80 ? 'var(--warn)' : 'var(--muted)'};">
                <span>Budget ${formatMoney(budget, cur)}</span>
                <span><b>${bPct}% used</b>${bPct >= 100 ? ' · Over' : ''}</span>
              </div>` : ''}
            </div>`;
        }).join('') : '<p class="card-sub">No expenses in this period.</p>'}
      </section>

      <section class="card">${drillHtml}</section>
    </div>
  `;

  $('#anDatePick')?.addEventListener('change', (e) => { if (e.target.value) { analyticsDate = e.target.value; renderAnalytics(root); } });
  $('#anMonthSel')?.addEventListener('change', (e) => { analyticsMonth = parseInt(e.target.value, 10); renderAnalytics(root); });
  $('#anYearSel')?.addEventListener('change', (e) => { analyticsYear = parseInt(e.target.value, 10); renderAnalytics(root); });
  $('#setBudgetsBtn').addEventListener('click', openBudgetsModal);
  $$('[data-period]').forEach((b) => b.addEventListener('click', () => { analyticsPeriod = b.dataset.period; renderAnalytics(root); }));
  $$('[data-cat]').forEach((el) => el.addEventListener('click', () => { selectedCategory = el.dataset.cat; renderAnalytics(root); }));
}

/* ==================== 4. CALENDAR VIEW ==================== */
function renderCalendar(root) {
  const cur = state.settings.currency;
  const firstDay = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const monthName = new Date(calYear, calMonth, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  const today = todayISO(0);

  const dayStats = {};
  for (const tx of state.transactions) {
    if (!dayStats[tx.date]) dayStats[tx.date] = { debit: 0, credit: 0 };
    if (tx.type === 'debit') dayStats[tx.date].debit += Number(tx.amount);
    if (tx.type === 'credit') dayStats[tx.date].credit += Number(tx.amount);
  }
  const remDates = new Set(state.reminders.filter((r) => r.status !== 'paid').map((r) => r.dueDate));

  let cells = '';
  for (let i = 0; i < firstDay; i++) cells += '<div class="cal-cell empty"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const st = dayStats[iso];
    const hasRem = remDates.has(iso);
    cells += `
      <div class="cal-cell ${iso === today ? 'today' : ''} ${iso === selectedCalDate ? 'selected' : ''}" data-cdate="${iso}">
        <div class="cal-num"><span>${d}</span>${hasRem ? '<span style="color:var(--warn);">•</span>' : ''}</div>
        ${st?.debit ? `<div class="cal-amt amt-debit">-${formatMoney(st.debit, cur)}</div>` : ''}
        ${st?.credit ? `<div class="cal-amt amt-credit">+${formatMoney(st.credit, cur)}</div>` : ''}
      </div>`;
  }

  const dayTxs = getLedgerRows({ from: selectedCalDate, to: selectedCalDate });
  const dayRems = state.reminders.filter((r) => r.dueDate === selectedCalDate);

  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const years = [];
  for (let y = 2020; y <= 2032; y++) years.push(y);

  const pulse = computeWeeklyPulse();
  const pulseDiffText = pulse.diffPct === null
    ? 'Keep logging daily to unlock week-over-week trends'
    : pulse.diffPct <= 0
      ? `<b style="color:var(--credit);">${Math.abs(pulse.diffPct)}% less</b> than last week`
      : `<b style="color:var(--debit);">${pulse.diffPct}% more</b> than last week`;

  root.innerHTML = `
    <section class="pulse-banner">
      <div>
        <div style="font-size:12px;font-weight:700;color:var(--primary);text-transform:uppercase;letter-spacing:0.04em;">Weekly Money Pulse</div>
        <div style="font-size:13.5px;margin-top:2px;">
          Last 7 days: <b>${formatMoney(pulse.thisTotal, cur)}</b> · ${pulseDiffText}${pulse.topCat ? ` · Top: <b>${esc(pulse.topCat)}</b>` : ''}
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <select id="calMonthSel" class="form-input" style="width:auto;padding:6px 10px;font-size:13px;">
            ${months.map((m, idx) => `<option value="${idx}" ${idx === calMonth ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
          <select id="calYearSel" class="form-input" style="width:auto;padding:6px 10px;font-size:13px;">
            ${years.map((y) => `<option value="${y}" ${y === calYear ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
          <input id="calJumpDate" type="date" class="form-input" value="${selectedCalDate}" title="Jump to any date" style="width:auto;padding:6px 10px;font-size:13px;">
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-secondary btn-sm" id="calPrev">◀</button>
          <button class="btn btn-secondary btn-sm" id="calToday">Today</button>
          <button class="btn btn-secondary btn-sm" id="calNext">▶</button>
        </div>
      </div>
      <div class="cal-grid">
        ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
        ${cells}
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">${selectedCalDate}</div>
          <div class="card-sub">${dayTxs.length} transaction(s) · ${dayRems.length} reminder(s)</div>
        </div>
        <button class="btn btn-primary btn-sm" id="addOnDateBtn">+ Add</button>
      </div>
      ${dayRems.length ? `<div style="margin-bottom:10px;display:flex;gap:6px;flex-wrap:wrap;">${dayRems.map((r) => `<span class="pill pill-warn">${esc(r.title)}: ${formatMoney(r.amount, cur)}</span>`).join('')}</div>` : ''}
      ${dayTxs.length ? dayTxs.map((r) => `
        <div class="tl-item ${r.type}" data-open-tx="${r.id}">
          <div>
            <div style="font-weight:700;font-size:14px;">${esc(r.note || r.category)}</div>
            <div class="card-sub">${r.time ? formatTime12(r.time) + ' · ' : ''}${esc(r.category)} · ${esc(accountLabel(r.account))}</div>
          </div>
          <div class="${r.type === 'debit' ? 'amt-debit' : 'amt-credit'}">${r.type === 'debit' ? '-' : '+'}${formatMoney(r.amount, cur)}</div>
        </div>`).join('') : '<p class="card-sub">No transactions on this date.</p>'}
    </section>
  `;

  $('#calMonthSel').addEventListener('change', (e) => { calMonth = parseInt(e.target.value, 10); renderCalendar(root); });
  $('#calYearSel').addEventListener('change', (e) => { calYear = parseInt(e.target.value, 10); renderCalendar(root); });
  $('#calJumpDate').addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    const [y, m] = val.split('-').map(Number);
    calYear = y;
    calMonth = m - 1;
    selectedCalDate = val;
    renderCalendar(root);
  });
  $('#calPrev').addEventListener('click', () => { calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; } renderCalendar(root); });
  $('#calNext').addEventListener('click', () => { calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; } renderCalendar(root); });
  $('#calToday').addEventListener('click', () => { const n = new Date(); calMonth = n.getMonth(); calYear = n.getFullYear(); selectedCalDate = todayISO(0); renderCalendar(root); });
  $$('[data-cdate]').forEach((el) => el.addEventListener('click', () => { selectedCalDate = el.dataset.cdate; renderCalendar(root); }));
  $('#addOnDateBtn').addEventListener('click', () => openTxModal({ date: selectedCalDate }));
  bindTxRowClicks(root);
}

/* ==================== 5. TABBED PLAN VIEW (BILLS | TO RECEIVE | LOANS | GOALS) ==================== */
function renderPlan(root) {
  const cur = state.settings.currency;

  let bodyHtml = '';
  if (planTab === 'bills') {
    bodyHtml = `
      <div class="card-header">
        <div>
          <div class="card-title">Bills &amp; Payment Alarms</div>
          <div class="card-sub">Upcoming EMI, Rent, and recurring debits</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-secondary btn-sm" id="testAlarmBtn">Test Alarm</button>
          <button class="btn btn-primary btn-sm" id="addRemBtn">+ Add Bill</button>
        </div>
      </div>
      ${state.reminders.length ? state.reminders.map((r) => {
        const alertOn = r.alarmEnabled !== false;
        const alertDays = Number.isFinite(Number(r.alertDaysBefore)) ? Math.max(0, Number(r.alertDaysBefore)) : 3;
        const daysUntil = r.dueDate ? daysBetween(todayISO(0), r.dueDate) : 999;
        const inWindow = r.status !== 'paid' && alertOn && daysUntil <= alertDays;
        const dueBadge = inWindow
          ? `<span class="pill ${daysUntil <= 0 ? 'pill-debit' : 'pill-warn'}">${daysUntil < 0 ? `Overdue ${Math.abs(daysUntil)}d` : daysUntil === 0 ? 'Due Today' : `Due in ${daysUntil}d`}</span>`
          : '';
        return `
        <div class="plan-card" style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-weight:700;font-size:14.5px;">${esc(r.title)} <span class="pill">${esc(r.category)}</span> ${dueBadge}</div>
              <div class="card-sub">Due ${r.dueDate} · ${r.recurrence} · ${esc(accountLabel(r.account))}</div>
            </div>
            <span class="amt-debit">${formatMoney(r.amount, cur)}</span>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--border);">
            <span class="card-sub" style="font-size:12px;">
              ${alertOn ? `🔔 Alerts from <b>${alertDays}d before</b> till due day` : '🔕 Bill alert off'}
            </span>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-secondary btn-sm" data-bill-alert="${r.id}">🔔 Set Alert</button>
              ${r.status !== 'paid' ? `<button class="btn btn-success btn-sm" data-pay-rem="${r.id}">Pay</button>` : '<span class="pill pill-credit">Paid</span>'}
              <button class="btn-ghost btn-sm" data-del-rem="${r.id}">Remove</button>
            </div>
          </div>
        </div>`;
      }).join('') : '<p class="card-sub">No upcoming bills added.</p>'}
    `;
  } else if (planTab === 'receivables') {
    bodyHtml = `
      <div class="card-header">
        <div>
          <div class="card-title">Money to Receive</div>
          <div class="card-sub">Track lent money, split bills, and partial payments</div>
        </div>
        <button class="btn btn-primary btn-sm" id="addRecBtn">+ Add</button>
      </div>
      ${state.receivables.length ? state.receivables.map((r) => {
        const rem = Math.max(0, Number(r.totalAmount) - Number(r.receivedAmount));
        const pillCls = r.status === 'received' ? 'pill-credit' : r.status === 'partial' ? 'pill-warn' : 'pill-debit';
        const alertOn = r.alertEnabled !== false;
        const alertDays = Number.isFinite(Number(r.alertDaysBefore)) ? Math.max(0, Number(r.alertDaysBefore)) : 3;
        const daysUntil = r.expectedDate ? daysBetween(todayISO(0), r.expectedDate) : 999;
        const inWindow = r.status !== 'received' && rem > 0 && alertOn && daysUntil <= alertDays;
        const dueBadge = inWindow
          ? `<span class="pill ${daysUntil <= 0 ? 'pill-debit' : 'pill-warn'}">${daysUntil < 0 ? `Overdue ${Math.abs(daysUntil)}d` : daysUntil === 0 ? 'Due Today' : `Due in ${daysUntil}d`}</span>`
          : '';
        return `
          <div class="plan-card" style="margin-bottom:10px;">
            <div style="display:flex;flex-direction:column;gap:4px;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:700;font-size:14.5px;">
                <span>${esc(r.source)}</span>
                <span class="pill ${pillCls}">${r.status.toUpperCase()}</span>
                ${dueBadge}
              </div>
              <div class="card-sub">Expected till ${r.expectedDate}</div>
              ${r.note ? `<div class="card-sub" style="opacity:0.9;">${esc(r.note)}</div>` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:2px;">
              <div style="font-size:13px;color:var(--muted);">Received <b>${formatMoney(r.receivedAmount, cur)}</b> / ${formatMoney(r.totalAmount, cur)}</div>
              <div style="font-size:14px;font-weight:800;color:${rem > 0 ? 'var(--warn)' : 'var(--credit)'};">Left ${formatMoney(rem, cur)}</div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border);">
              <span class="card-sub" style="font-size:12px;">
                ${alertOn ? `🔔 Alerts from <b>${alertDays}d before</b> till expected day` : '🔕 Alert off'}
              </span>
              <div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap;">
                <button class="btn btn-secondary btn-sm" data-rec-alert="${r.id}">🔔 Set Alert</button>
                ${r.status !== 'received' ? `<button class="btn btn-secondary btn-sm" data-remind-rec="${r.id}">💬 Remind</button>` : ''}
                ${r.status !== 'received' ? `<button class="btn btn-success btn-sm" data-confirm-rec="${r.id}">Confirm Receipt</button>` : ''}
                <button class="btn-ghost btn-sm" data-del-rec="${r.id}">Remove</button>
              </div>
            </div>
          </div>`;
      }).join('') : '<p class="card-sub">No receivables yet.</p>'}
    `;
  } else if (planTab === 'loans') {
    bodyHtml = `
      <div class="card-header">
        <div>
          <div class="card-title">Active Loans</div>
          <div class="card-sub">Remaining duration and total remaining balance</div>
        </div>
        <button class="btn btn-primary btn-sm" id="addLoanBtn">+ Add Loan</button>
      </div>
      <div class="grid-2">
        ${state.loans.length ? state.loans.map((l) => {
          const remMonths = Math.max(0, Number(l.totalMonths) - Number(l.paidMonths));
          const remAmt = remMonths * Number(l.emiAmount);
          const pct = l.totalMonths ? Math.round((l.paidMonths / l.totalMonths) * 100) : 0;
          const alertOn = l.alertEnabled !== false;
          const alertDays = Number.isFinite(Number(l.alertDaysBefore)) ? Math.max(0, Number(l.alertDaysBefore)) : 3;
          const daysUntil = l.nextDueDate ? daysBetween(todayISO(0), l.nextDueDate) : 999;
          const inWindow = remMonths > 0 && alertOn && daysUntil <= alertDays;
          const dueBadge = inWindow
            ? `<span class="pill ${daysUntil <= 0 ? 'pill-debit' : 'pill-warn'}">${daysUntil < 0 ? `Overdue ${Math.abs(daysUntil)}d` : daysUntil === 0 ? 'Due Today' : `Due in ${daysUntil}d`}</span>`
            : '';
          return `
            <div class="plan-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <div style="font-weight:700;">${esc(l.name)}</div>
                <div style="display:flex;gap:5px;flex-wrap:wrap;">
                  ${dueBadge}
                  <span class="pill">${l.paidMonths}/${l.totalMonths} EMIs</span>
                </div>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;">
                <div><span class="card-sub">Time Left</span><div style="font-weight:700;">${remMonths} months</div></div>
                <div><span class="card-sub">Remaining</span><div class="amt-debit">${formatMoney(remAmt, cur)}</div></div>
                <div><span class="card-sub">EMI</span><div style="font-weight:700;">${formatMoney(l.emiAmount, cur)}</div></div>
                <div><span class="card-sub">Next Due</span><div style="font-weight:700;">${l.nextDueDate}</div></div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--border);">
                <span class="card-sub" style="font-size:12px;">
                  ${alertOn ? `🔔 Alerts from <b>${alertDays}d before</b> till due day` : '🔕 EMI alert off'}
                </span>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button class="btn btn-secondary btn-sm" data-loan-alert="${l.id}">🔔 Set Alert</button>
                  ${remMonths > 0 ? `<button class="btn btn-primary btn-sm" data-pay-loan="${l.id}">Pay EMI</button>` : '<span class="pill pill-credit">Paid Off</span>'}
                  <button class="btn-ghost btn-sm" data-del-loan="${l.id}">Remove</button>
                </div>
              </div>
            </div>`;
        }).join('') : '<p class="card-sub">No active loans.</p>'}
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="card-header">
        <div>
          <div class="card-title">Savings Goals</div>
          <div class="card-sub">Track emergency fund and personal milestones</div>
        </div>
        <button class="btn btn-primary btn-sm" id="addGoalBtn">+ Add Goal</button>
      </div>
      <div class="grid-2">
        ${state.goals.length ? state.goals.map((g) => {
          const pct = g.targetAmount ? Math.min(100, Math.round((g.savedAmount / g.targetAmount) * 100)) : 0;
          const rem = Math.max(0, Number(g.targetAmount) - Number(g.savedAmount));
          return `
            <div class="plan-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <div style="font-weight:700;">${esc(g.name)}</div>
                <span class="pill pill-credit">${pct}%</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
              <div style="display:flex;justify-content:space-between;font-size:13px;">
                <span>Saved <b class="amt-credit">${formatMoney(g.savedAmount, cur)}</b></span>
                <span class="card-sub">Target ${formatMoney(g.targetAmount, cur)}</span>
              </div>
              <div class="card-sub">${rem > 0 ? `${formatMoney(rem, cur)} to go · Target ${g.targetDate}` : 'Goal reached!'}</div>
              <div style="display:flex;gap:8px;justify-content:flex-end;">
                <button class="btn btn-primary btn-sm" data-add-goal-amt="${g.id}">+ Add Savings</button>
                <button class="btn-ghost btn-sm" data-del-goal="${g.id}">Remove</button>
              </div>
            </div>`;
        }).join('') : '<p class="card-sub">No savings goals yet.</p>'}
      </div>
    `;
  }

  root.innerHTML = `
    <section class="plan-banner">
      <div>
        <div style="font-size:18px;font-weight:800;">Build Financial Freedom</div>
        <div style="font-size:12.5px;opacity:0.82;margin-top:3px;">Track savings goals, upcoming bills, loans &amp; money owed to you.</div>
      </div>
      <div class="tabs" style="background:rgba(255,255,255,0.14);">
        <button class="tab-btn ${planTab === 'goals' ? 'active' : ''}" data-ptab="goals" style="${planTab !== 'goals' ? 'color:#e0e7ff;' : ''}">Goals</button>
        <button class="tab-btn ${planTab === 'bills' ? 'active' : ''}" data-ptab="bills" style="${planTab !== 'bills' ? 'color:#e0e7ff;' : ''}">Bills</button>
        <button class="tab-btn ${planTab === 'receivables' ? 'active' : ''}" data-ptab="receivables" style="${planTab !== 'receivables' ? 'color:#e0e7ff;' : ''}">Owed to You</button>
        <button class="tab-btn ${planTab === 'loans' ? 'active' : ''}" data-ptab="loans" style="${planTab !== 'loans' ? 'color:#e0e7ff;' : ''}">Loans</button>
      </div>
    </section>
    <section class="card">${bodyHtml}</section>
  `;

  $$('[data-ptab]').forEach((b) => b.addEventListener('click', () => { planTab = b.dataset.ptab; renderPlan(root); }));
  $('#testAlarmBtn')?.addEventListener('click', () => {
    startAlarm('Test Payment Alarm — reelxmoney Reminder Active', (msg) => {
      $('#alarmBannerText').textContent = msg;
      $('#alarmBanner').classList.remove('hidden');
    });
  });
  $('#addRemBtn')?.addEventListener('click', openReminderModal);
  $('#addRecBtn')?.addEventListener('click', openReceivableModal);
  $('#addLoanBtn')?.addEventListener('click', openLoanModal);
  $('#addGoalBtn')?.addEventListener('click', openGoalModal);

  $$('[data-bill-alert]').forEach((b) => b.addEventListener('click', () => openBillAlertModal(b.dataset.billAlert)));
  $$('[data-pay-rem]').forEach((b) => b.addEventListener('click', () => payReminder(b.dataset.payRem)));
  $$('[data-del-rem]').forEach((b) => b.addEventListener('click', async () => {
    state.reminders = state.reminders.filter((r) => r.id !== b.dataset.delRem);
    await persist(); render();
  }));
  $$('[data-rec-alert]').forEach((b) => b.addEventListener('click', () => openReceivableAlertModal(b.dataset.recAlert)));
  $$('[data-remind-rec]').forEach((b) => b.addEventListener('click', async () => {
    const rec = state.receivables.find((x) => x.id === b.dataset.remindRec);
    if (!rec) return;
    haptic(12);
    const rem = Math.max(0, Number(rec.totalAmount) - Number(rec.receivedAmount));
    const myUpi = state.settings.userUpiId || state.bankAccounts?.[0]?.upiId || '';
    const msg = `Hi! Friendly reminder for ${formatMoney(rem, cur)} (${rec.source}).${myUpi ? ` You can UPI to ${myUpi}.` : ''} Thanks!`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Payment Reminder', text: msg });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    toast('Opening reminder share...');
  }));
  $$('[data-confirm-rec]').forEach((b) => b.addEventListener('click', () => openReceiptConfirmModal(b.dataset.confirmRec)));
  $$('[data-del-rec]').forEach((b) => b.addEventListener('click', async () => {
    state.receivables = state.receivables.filter((r) => r.id !== b.dataset.delRec);
    await persist(); render();
  }));
  $$('[data-loan-alert]').forEach((b) => b.addEventListener('click', () => openLoanAlertModal(b.dataset.loanAlert)));
  $$('[data-pay-loan]').forEach((b) => b.addEventListener('click', () => payLoanEMI(b.dataset.payLoan)));
  $$('[data-del-loan]').forEach((b) => b.addEventListener('click', async () => {
    state.loans = state.loans.filter((l) => l.id !== b.dataset.delLoan);
    await persist(); render();
  }));
  $$('[data-add-goal-amt]').forEach((b) => b.addEventListener('click', () => openGoalDepositModal(b.dataset.addGoalAmt)));
  $$('[data-del-goal]').forEach((b) => b.addEventListener('click', async () => {
    state.goals = state.goals.filter((g) => g.id !== b.dataset.delGoal);
    await persist(); render();
  }));
}

async function payReminder(id) {
  const rem = state.reminders.find((r) => r.id === id);
  if (!rem) return;
  state.transactions.push({
    id: uid(), date: todayISO(0), time: nowTime(), type: 'debit',
    amount: Number(rem.amount), category: rem.category, account: rem.account,
    note: `Paid: ${rem.title}`, createdAt: Date.now()
  });
  if (rem.recurrence === 'monthly') rem.dueDate = addMonthsISO(rem.dueDate, 1);
  else rem.status = 'paid';
  await persist();
  toast(`Paid ${rem.title}`);
  render();
}

async function payLoanEMI(id) {
  const loan = state.loans.find((l) => l.id === id);
  if (!loan || loan.paidMonths >= loan.totalMonths) return;
  loan.paidMonths += 1;
  loan.nextDueDate = addMonthsISO(loan.nextDueDate, 1);
  state.transactions.push({
    id: uid(), date: todayISO(0), time: nowTime(), type: 'debit',
    amount: Number(loan.emiAmount), category: 'EMI', account: loan.account || 'bank',
    note: `EMI #${loan.paidMonths}/${loan.totalMonths} — ${loan.name}`, createdAt: Date.now()
  });
  await persist();
  toast(`EMI paid · ${loan.totalMonths - loan.paidMonths} months left`);
  render();
}

/* ==================== 6. SETTINGS (BALANCES, PIN LOCK, CATEGORIES, DRIVE & LOCAL BACKUP) ==================== */
let exportFromDate = '';
let exportToDate = '';

function renderSettings(root) {
  const s = state.settings;
  const bal = computeBalances(state);
  const cur = s.currency;
  const baseUrl = location.origin.includes('localhost')
    ? 'https://agent2027-ai.github.io/reelxmoney/'
    : `${location.origin}${location.pathname}`;
  const autoSmsUrl = `${baseUrl}?auto=1&sms=`;
  const profileName = s.userName || (s.userEmail ? s.userEmail.split('@')[0] : 'Reelxmoney User');
  const initial = (profileName[0] || 'R').toUpperCase();

  root.innerHTML = `
    <section class="profile-hero">
      <div class="profile-top">
        <div class="profile-avatar">${esc(initial)}</div>
        <div style="flex:1;min-width:160px;">
          <div style="font-size:18px;font-weight:800;">${esc(profileName)}</div>
          <div style="font-size:12.5px;opacity:0.78;overflow-wrap:anywhere;">${esc(s.userEmail || 'Auto-Balance & Offline Sync Active')} ${s.emailVerified ? '· ✓ Verified' : ''}</div>
        </div>
        <button class="privacy-btn" id="verifyBalSettingsBtn" style="padding:7px 12px;font-size:12px;">Verify Balances</button>
      </div>
      <div class="profile-stats">
        <div><div class="pstat-v">${state.transactions.length}</div><div class="pstat-l">Entries</div></div>
        <div><div class="pstat-v">🔥 ${computeLoggingStreak()}d</div><div class="pstat-l">Streak</div></div>
        <div><div class="pstat-v">${state.bankAccounts.length}</div><div class="pstat-l">Banks</div></div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Quick Guide &amp; Daily Habit</div>
          <div class="card-sub">Everything works 100% offline — zero setup needed</div>
        </div>
        <button class="btn btn-secondary btn-sm" id="openSetupWizardBtn">30s Setup</button>
      </div>
      <div class="guide-grid">
        <div class="guide-item"><b>🎙 AI Mic</b><span>Tap mic &amp; say "250 coffee UPI and 50 auto cash"</span></div>
        <div class="guide-item"><b>📩 Share Bank SMS</b><span>In Messages app → Share SMS → Reelxmoney</span></div>
        <div class="guide-item"><b>📱 Home Widgets</b><span>Long-press phone home → Widgets → Reelxmoney</span></div>
        <div class="guide-item"><b>☁️ 1-Tap Backup</b><span>Tap Save Backup to Drive anytime (no login key)</span></div>
      </div>
      <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;padding-top:10px;border-top:1px solid var(--border);font-size:13px;cursor:pointer;">
        <span><b>9:00 PM Daily Nudge</b> <span class="card-sub">· Remind if nothing logged today</span></span>
        <input type="checkbox" id="eveningNudgeChk" ${s.eveningReminder !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
      </label>
    </section>

    <div class="grid-2">
      <section class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Smart AI Voice</div>
            <div class="card-sub">Pre-configured &amp; 100% offline — understands Hinglish, multiple items &amp; bank names with zero setup</div>
          </div>
          <span class="pill pill-credit">✓ Ready</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" id="testAiVoiceBtn">Test AI Voice Parser</button>
          <button class="btn btn-secondary btn-sm" id="settingsSpeakBtn">Tap &amp; Speak Now</button>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Auto Cloud Sync (Local + Online)</div>
            <div class="card-sub">Saves locally offline &amp; silently syncs to your private cloud account</div>
          </div>
          ${(() => {
            const cs = getCloudSession();
            if (cs?.user?.email) return '<span class="pill pill-credit">✓ Auto-Sync ON</span>';
            if (!isCloudConfigured()) return '<span class="pill pill-warn">Pending Key</span>';
            return '<span class="pill pill-warn">Sign In</span>';
          })()}
        </div>
        ${(() => {
          const cs = getCloudSession();
          if (cs?.user?.email) {
            return `
              <div class="form-grid" style="gap:8px;">
                <div class="card-sub">Signed in as <b>${esc(cs.user.email)}</b>${hasPendingCloudSync() ? ' · Syncing when online...' : ' · Up to date'}</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button class="btn btn-primary btn-sm" type="button" id="cloudSyncNowBtn">Sync Now</button>
                  <button class="btn btn-secondary btn-sm" type="button" id="cloudPullBtn">Restore Cloud</button>
                  <button class="btn btn-danger btn-sm" type="button" id="cloudSignOutBtn">Sign Out</button>
                </div>
              </div>`;
          }
          return `
            <form id="cloudAuthForm" class="form-grid" style="gap:8px;">
              <div class="form-row">
                <input class="form-input" id="cloudNameInput" placeholder="Your Name" value="${esc(s.userName || '')}">
                <input class="form-input" id="cloudEmailInput" type="email" placeholder="you@gmail.com" value="${esc(s.userEmail || '')}" required>
              </div>
              <input class="form-input" id="cloudPassInput" type="password" minlength="6" placeholder="Password (min 6 chars)" required>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-primary btn-sm" type="submit" id="cloudSignInBtn" style="flex:1;">Sign In</button>
                <button class="btn btn-secondary btn-sm" type="button" id="cloudSignUpBtn" style="flex:1;">Create Account</button>
              </div>
            </form>`;
        })()}
      </section>
    </div>

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Backup to Google Drive &amp; Export by Date</div>
          <div class="card-sub">Auto-saves locally on every entry · 1-tap Google Drive backup (zero setup) &amp; custom date-range exports</div>
        </div>
        <span class="pill pill-credit">Auto-Local ON</span>
      </div>

      <div class="form-grid" style="gap:10px;">
        <div class="form-row">
          <div class="field">
            <label>From Date (leave blank for all)</label>
            <input class="form-input" id="expFromDate" type="date" value="${exportFromDate}">
          </div>
          <div class="field">
            <label>To Date (leave blank for all)</label>
            <input class="form-input" id="expToDate" type="date" value="${exportToDate}">
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-ghost btn-sm" id="expPresetToday">Today</button>
          <button class="btn btn-ghost btn-sm" id="expPresetMonth">This Month</button>
          <button class="btn btn-ghost btn-sm" id="expPresetAll">All Dates</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" id="shareDriveBackupBtn">Save Backup to Google Drive</button>
          <button class="btn btn-secondary btn-sm" id="localExportPdfBtn">Export PDF</button>
          <button class="btn btn-secondary btn-sm" id="localExportExcelBtn">Export Excel</button>
          <button class="btn btn-secondary btn-sm" id="localExportWordBtn">Export Word</button>
          <button class="btn btn-secondary btn-sm" id="localExportBtn">Export JSON</button>
        </div>
        <div class="card-sub">
          Last Local Auto-Save: <b>${s.lastLocalSaveAt ? new Date(s.lastLocalSaveAt).toLocaleString() : 'Up to date'}</b> ·
          Last Cloud Backup: <b>${s.lastBackupAt ? new Date(s.lastBackupAt).toLocaleString() : 'Tap Save Backup to Drive'}</b>
        </div>
      </div>

      <hr style="border:none;border-top:1px solid var(--border);margin:14px 0;">

      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
          Restore JSON Backup
          <input type="file" id="localImportInput" accept=".json" style="display:none;">
        </label>
        <button class="btn btn-secondary btn-sm" id="loadDemoBtn">Demo Data</button>
        <button class="btn btn-danger btn-sm" id="clearAllBtn">Reset All</button>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Linked Bank Accounts (Combined: ${formatMoney(bal.bankTotal, cur)})</div>
          <div class="card-sub">Balances update automatically on every entry · Tap Verify anytime to match your bank app</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
        ${state.bankAccounts.length ? state.bankAccounts.map((b) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--border);border-radius:12px;gap:8px;flex-wrap:wrap;">
            <div>
              <div style="font-weight:700;font-size:14px;">${esc(b.name)}${b.last4 ? ` · XX${esc(b.last4)}` : ''}</div>
              <div class="card-sub">${esc(b.upiId)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span style="font-weight:800;color:var(--primary);">${formatMoney(bal.banks[b.id] || 0, cur)}</span>
              <button class="btn btn-secondary btn-sm" data-verify-acc="${b.id}">Verify</button>
              <button class="btn-ghost btn-sm" data-edit-bank="${b.id}">Edit</button>
              <button class="btn-ghost btn-sm" data-del-bank="${b.id}" style="color:var(--debit);">Remove</button>
            </div>
          </div>`).join('') : '<p class="card-sub">No bank accounts linked yet.</p>'}
      </div>
      <form id="addBankForm" class="form-grid" style="gap:8px;">
        <div class="form-row">
          <input class="form-input" id="nbName" placeholder="Bank Name (e.g. HDFC Bank)" required>
          <input class="form-input" id="nbBalance" type="number" step="0.01" placeholder="Opening Balance (${cur})" required>
        </div>
        <div class="form-row">
          <input class="form-input" id="nbUpi" placeholder="Linked UPI ID (e.g. name@okhdfcbank)" required>
          <div style="display:flex;gap:8px;">
            <input class="form-input" id="nbLast4" placeholder="Last 4 digits" maxlength="4" style="flex:1;">
            <button class="btn btn-primary btn-sm" type="submit">Add Bank</button>
          </div>
        </div>
      </form>
    </section>

    <div class="grid-2">
      <section class="card">
        <div class="card-header">
          <div>
            <div class="card-title">SMS / Instant Auto-Update</div>
            <div class="card-sub">Auto-logs transactions &amp; syncs Avl Bal from Bank SMS</div>
          </div>
          <span class="pill ${s.msgPermissionGranted ? 'pill-credit' : 'pill-warn'}">${s.msgPermissionGranted ? 'Enabled' : 'Off'}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" id="grantMsgPermBtn">${s.msgPermissionGranted ? 'Active' : 'Enable Alerts'}</button>
          <button class="btn btn-secondary btn-sm" id="testAutoSmsBtn">Test SMS + Avl Bal</button>
          <button class="btn btn-secondary btn-sm" id="copyAutoUrlBtn">Copy Shortcut URL</button>
        </div>
      </section>

      <section class="card">
        <div class="card-title" style="margin-bottom:8px;">Appearance, Currency &amp; PIN Lock</div>
        <div class="seg-group" style="width:100%;display:grid;grid-template-columns:1fr 1fr;margin-bottom:10px;">
          <button class="seg-btn ${s.theme !== 'dark' ? 'active' : ''}" id="setLightBtn">Light Mode</button>
          <button class="seg-btn ${s.theme === 'dark' ? 'active' : ''}" id="setDarkBtn">Dark Mode</button>
        </div>
        <div class="field" style="margin-bottom:10px;">
          <label>Currency Symbol</label>
          <select class="form-input" id="currencySel">
            ${[['₹', '₹ Indian Rupee (INR)'], ['$', '$ US Dollar (USD)'], ['€', '€ Euro (EUR)'], ['£', '£ British Pound (GBP)'], ['AED ', 'AED UAE Dirham']].map(([val, lbl]) =>
              `<option value="${val}" ${cur === val ? 'selected' : ''}>${lbl}</option>`
            ).join('')}
          </select>
        </div>
        <form id="pinForm" class="form-grid" style="gap:8px;">
          <input class="form-input" id="pinInput" type="password" inputmode="numeric" maxlength="4" pattern="\\d{4}" placeholder="${s.pinCode ? 'Change 4-digit PIN (ON)' : 'Set 4-digit PIN (e.g. 1234)'}">
          <div style="display:flex;gap:8px;">
            <button class="btn btn-primary btn-sm" type="submit">${s.pinCode ? 'Update PIN' : 'Enable PIN'}</button>
            ${s.pinCode ? '<button class="btn btn-danger btn-sm" type="button" id="disablePinBtn">Remove PIN</button>' : ''}
          </div>
        </form>
      </section>
    </div>

    <div class="grid-2">
      <section class="card">
        <div class="card-title" style="margin-bottom:10px;">UPI &amp; Cash Opening Balances</div>
        <form id="openingForm" class="form-grid">
          <div class="field"><label>UPI Wallet (${cur})</label><input class="form-input" id="obUpi" type="number" step="0.01" value="${state.openingBalances.upi}"></div>
          <div class="field"><label>Cash in Hand (${cur})</label><input class="form-input" id="obCash" type="number" step="0.01" value="${state.openingBalances.cash}"></div>
          <button class="btn btn-primary btn-sm" type="submit">Update UPI &amp; Cash</button>
        </form>
      </section>

      <section class="card">
        <div class="card-title" style="margin-bottom:10px;">Categories</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
          ${state.categories.map((c) => `<span class="pill">${esc(c)} <button data-del-cat="${esc(c)}" style="margin-left:4px;color:var(--debit);">×</button></span>`).join('')}
        </div>
        <form id="addCatForm" style="display:flex;gap:8px;">
          <input class="form-input" id="newCatInput" placeholder="New category" required>
          <button class="btn btn-secondary btn-sm" type="submit">Add</button>
        </form>
      </section>
    </div>
  `;

  $('#verifyBalSettingsBtn').addEventListener('click', () => openVerifyBalanceModal());
  $('#openSetupWizardBtn')?.addEventListener('click', () => openOnboardingModal());
  $('#eveningNudgeChk')?.addEventListener('change', async (e) => {
    state.settings.eveningReminder = e.target.checked;
    await persist();
    toast(e.target.checked ? '9:00 PM daily nudge enabled' : 'Daily nudge turned off');
  });
  $$('[data-verify-acc]').forEach((b) => b.addEventListener('click', () => openVerifyBalanceModal(b.dataset.verifyAcc)));

  $('#settingsSpeakBtn').addEventListener('click', () => triggerDirectVoiceSave($('#settingsSpeakBtn'), null));
  $('#testAiVoiceBtn').addEventListener('click', async () => {
    const sample = 'Spent two hundred coffee via UPI and fifty auto cash';
    const items = await parseVoiceHybridAI(sample, state.categories, state.bankAccounts);
    if (!items.length) return toast('AI parser returned no entries');
    for (const it of items) {
      state.transactions.push({
        id: uid(), date: it.date || todayISO(0), time: nowTime(), type: it.type,
        amount: parseFloat(it.amount), category: it.category, account: it.account,
        note: it.note, createdAt: Date.now()
      });
    }
    await persist();
    toast(`AI parsed & saved ${items.length} entries (₹200 + ₹50)`);
    render();
  });

  $('#cloudAuthForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nm = $('#cloudNameInput').value.trim();
    const email = $('#cloudEmailInput').value.trim();
    const pass = $('#cloudPassInput').value;
    if (!email || !pass) return toast('Enter email and password');
    try {
      toast('Signing in...');
      await cloudSignIn(email, pass);
      if (nm) state.settings.userName = nm;
      state.settings.userEmail = email;
      state.settings.emailVerified = true;
      const remote = await pullCloudState();
      if (remote?.data && (remote.data.transactions?.length || remote.data.bankAccounts?.length)) {
        state = normalizeState(remote.data);
        state.settings.userEmail = email;
        state.settings.emailVerified = true;
        if (nm && !state.settings.userName) state.settings.userName = nm;
        state.settings.lastBackupAt = remote.updatedAt || new Date().toISOString();
        await saveState(state);
        applyTheme();
        updateLockUI();
        updateProfileAvatar();
        toast('Signed in & restored cloud data!');
      } else {
        await pushCloudState(state);
        state.settings.lastBackupAt = new Date().toISOString();
        await saveState(state);
        updateProfileAvatar();
        toast('Signed in — Auto Cloud Sync is ON!');
      }
      render();
    } catch (err) {
      toast(err.message || 'Sign in failed');
    }
  });

  $('#cloudSignUpBtn')?.addEventListener('click', async () => {
    const nm = $('#cloudNameInput').value.trim();
    const email = $('#cloudEmailInput').value.trim();
    const pass = $('#cloudPassInput').value;
    if (!email || !email.includes('@')) return toast('Enter a valid email address');
    if (!pass || pass.length < 6) return toast('Password must be at least 6 characters');
    try {
      toast('Creating account...');
      const res = await cloudSignUp(email, pass);
      if (nm) state.settings.userName = nm;
      state.settings.userEmail = email;
      if (res.session) {
        state.settings.emailVerified = true;
        await pushCloudState(state);
        state.settings.lastBackupAt = new Date().toISOString();
        await saveState(state);
        updateProfileAvatar();
        toast('Account created — Auto Cloud Sync is ON!');
        render();
      } else {
        await saveState(state);
        toast('Check your email to confirm, then tap Sign In');
      }
    } catch (err) {
      toast(err.message || 'Sign up failed');
    }
  });

  $('#cloudSyncNowBtn')?.addEventListener('click', async () => {
    try {
      const res = await pushCloudState(state);
      if (res?.ok) {
        state.settings.lastBackupAt = res.syncedAt;
        await saveState(state);
        toast('Synced to cloud!');
        renderSettings(root);
      } else {
        toast('Offline — will auto-sync when internet returns');
      }
    } catch (err) {
      toast(err.message || 'Cloud sync failed');
    }
  });

  $('#cloudPullBtn')?.addEventListener('click', async () => {
    if (!confirm('Replace local data with your latest cloud backup?')) return;
    try {
      const remote = await pullCloudState();
      if (!remote?.data) return toast('No cloud backup found yet');
      state = normalizeState(remote.data);
      state.settings.lastBackupAt = remote.updatedAt || new Date().toISOString();
      await saveState(state);
      applyTheme();
      updateLockUI();
      updateProfileAvatar();
      toast('Restored latest cloud backup');
      render();
    } catch (err) {
      toast(err.message || 'Cloud restore failed');
    }
  });

  $('#cloudSignOutBtn')?.addEventListener('click', async () => {
    await cloudSignOut();
    toast('Signed out (local data kept safely on device)');
    renderSettings(root);
  });

  $('#expFromDate').addEventListener('change', (e) => { exportFromDate = e.target.value; });
  $('#expToDate').addEventListener('change', (e) => { exportToDate = e.target.value; });
  $('#expPresetToday').addEventListener('click', () => { exportFromDate = todayISO(0); exportToDate = todayISO(0); renderSettings(root); });
  $('#expPresetMonth').addEventListener('click', () => { const t = todayISO(0); exportFromDate = t.slice(0, 8) + '01'; exportToDate = t; renderSettings(root); });
  $('#expPresetAll').addEventListener('click', () => { exportFromDate = ''; exportToDate = ''; renderSettings(root); });

  const getExportRange = () => {
    const f = { from: exportFromDate || '', to: exportToDate || '' };
    if (f.from && f.to && f.from > f.to) {
      toast('Invalid range: From Date must be before To Date');
      return null;
    }
    const rows = getLedgerRows(f);
    const periodLabel = f.from || f.to ? `${f.from || 'Start'} to ${f.to || 'Today'}` : 'All Dates';
    return { f, rows, meta: { currency: cur, periodLabel, accountLabel: 'All Accounts', fileDate: f.from || todayISO(0) } };
  };

  $('#shareDriveBackupBtn').addEventListener('click', async () => {
    const range = getExportRange();
    if (!range) return;
    const res = await shareBackupToDrive(state, range.f);
    if (res !== 'cancelled') {
      state.settings.lastBackupAt = new Date().toISOString();
      await persist();
    }
    if (res === 'downloaded') toast('Backup downloaded — upload to Google Drive anytime');
    else if (res !== 'cancelled') toast('Pick Google Drive in share menu to save!');
    renderSettings(root);
  });

  $('#localExportPdfBtn').addEventListener('click', () => {
    const range = getExportRange();
    if (!range) return;
    if (!range.rows.length) return toast('No transactions in selected date range');
    exportPDF(range.rows, range.meta);
    toast(`PDF exported (${range.meta.periodLabel})`);
  });
  $('#localExportExcelBtn').addEventListener('click', () => {
    const range = getExportRange();
    if (!range) return;
    if (!range.rows.length) return toast('No transactions in selected date range');
    exportExcel(range.rows, range.meta);
    toast(`Excel exported (${range.meta.periodLabel})`);
  });
  $('#localExportWordBtn').addEventListener('click', () => {
    const range = getExportRange();
    if (!range) return;
    if (!range.rows.length) return toast('No transactions in selected date range');
    exportWord(range.rows, range.meta);
    toast(`Word exported (${range.meta.periodLabel})`);
  });
  $('#localExportBtn').addEventListener('click', () => {
    const range = getExportRange();
    if (!range) return;
    downloadLocalBackup(state, range.f);
    toast(`JSON exported (${range.meta.periodLabel})`);
  });

  $('#grantMsgPermBtn').addEventListener('click', async () => {
    await requestNotificationPermission();
    state.settings.msgPermissionGranted = true;
    await persist();
    toast('Alerts enabled');
    renderSettings(root);
  });

  $('#setLightBtn').addEventListener('click', async () => { state.settings.theme = 'light'; applyTheme(); await persist(); renderSettings(root); });
  $('#setDarkBtn').addEventListener('click', async () => { state.settings.theme = 'dark'; applyTheme(); await persist(); renderSettings(root); });

  $('#copyAutoUrlBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(autoSmsUrl); toast('Shortcut URL copied'); }
    catch (_) { toast(autoSmsUrl); }
  });
  $('#testAutoSmsBtn').addEventListener('click', async () => {
    const sample = 'Rs.180.00 debited from HDFC Bank A/c XX1234 via UPI to CHAI POINT. Avl Bal: Rs. 30,320.00';
    await autoLogFromSmsText(sample, true);
  });

  $('#openingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.openingBalances.upi = parseFloat($('#obUpi').value) || 0;
    state.openingBalances.cash = parseFloat($('#obCash').value) || 0;
    await persist();
    toast('UPI & Cash balances saved');
  });

  $('#currencySel')?.addEventListener('change', async (e) => {
    haptic(10);
    state.settings.currency = e.target.value;
    await persist();
    toast(`Currency switched to ${e.target.value.trim()}`);
    render();
  });

  $('#pinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('#pinInput').value.trim();
    if (!/^\d{4}$/.test(pin)) return toast('Please enter exactly 4 digits');
    state.settings.pinCode = pin;
    await persist();
    updateLockUI();
    toast('4-digit PIN enabled');
    renderSettings(root);
  });

  $('#disablePinBtn')?.addEventListener('click', async () => {
    state.settings.pinCode = '';
    await persist();
    updateLockUI();
    toast('PIN lock removed');
    renderSettings(root);
  });

  $('#addBankForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#nbName').value.trim();
    const openingBalance = parseFloat($('#nbBalance').value) || 0;
    const upiId = $('#nbUpi').value.trim();
    const last4 = $('#nbLast4').value.trim();
    if (!upiId.includes('@')) return toast('Enter a valid UPI ID (e.g. name@okhdfcbank)');
    state.bankAccounts.push({ id: uid(), name, upiId, last4, openingBalance });
    if (!state.settings.userUpiId) state.settings.userUpiId = upiId;
    await persist();
    toast(`${name} linked (${formatMoney(openingBalance, cur)})`);
    renderSettings(root);
  });

  $$('[data-edit-bank]').forEach((b) => b.addEventListener('click', () => openEditBankModal(b.dataset.editBank)));

  $$('[data-del-bank]').forEach((b) => b.addEventListener('click', async () => {
    state.bankAccounts = state.bankAccounts.filter((x) => x.id !== b.dataset.delBank);
    await persist();
    renderSettings(root);
  }));

  $('#addCatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = $('#newCatInput').value.trim();
    if (val && !state.categories.includes(val)) {
      state.categories.push(val);
      await persist();
      renderSettings(root);
    }
  });

  $$('[data-del-cat]').forEach((b) => b.addEventListener('click', async () => {
    if (state.categories.length <= 1) return;
    state.categories = state.categories.filter((c) => c !== b.dataset.delCat);
    await persist();
    renderSettings(root);
  }));

  $('#localImportInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state = normalizeState(await parseBackupFile(file));
      await persist();
      applyTheme();
      updateLockUI();
      updateProfileAvatar();
      toast('Backup restored');
      render();
    } catch (err) { toast(err.message); }
  });

  $('#loadDemoBtn').addEventListener('click', async () => {
    if (!confirm('Replace current data with sample demo data?')) return;
    state = normalizeState(createSampleState());
    await persist();
    applyTheme();
    updateLockUI();
    updateProfileAvatar();
    toast('Demo data loaded');
    render();
  });
  $('#clearAllBtn').addEventListener('click', async () => {
    if (!confirm('Erase all transactions, loans, goals, and reminders?')) return;
    state = createEmptyState();
    await persist();
    applyTheme();
    updateLockUI();
    updateProfileAvatar();
    toast('All data cleared');
    render();
  });
}

/* ==================== UNIFIED ADD / EDIT / SMS / SPLIT MODAL ==================== */
function stopCamera() {
  if (activeCameraStream) {
    activeCameraStream.getTracks().forEach((t) => t.stop());
    activeCameraStream = null;
  }
}

function openModal(html) {
  stopCamera();
  $('#modalBox').innerHTML = html;
  $('#modalBackdrop').classList.remove('hidden');
  $('#closeModalBtn')?.addEventListener('click', closeModal);
}
function closeModal() {
  stopCamera();
  $('#modalBackdrop').classList.add('hidden');
}

function openVoiceFallbackModal(errMsg = '') {
  openModal(`
    <div class="modal-head">
      <div class="card-title">Smart AI Voice / Quick Text</div>
      <button class="btn-icon" id="closeModalBtn">✕</button>
    </div>
    <form id="voiceFallbackForm" class="form-grid">
      <div class="card-sub">${esc(errMsg || 'Mic unavailable here')} — type naturally and our offline AI will parse &amp; save automatically:</div>
      <div class="field">
        <label>What did you spend or receive?</label>
        <input class="form-input" id="vfInput" placeholder="e.g. Spent two hundred fifty coffee UPI and fifty auto cash" required>
      </div>
      <button class="btn btn-primary" type="submit">Parse &amp; Save with AI</button>
    </form>
  `);
  $('#vfInput')?.focus();
  $('#voiceFallbackForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const txt = $('#vfInput').value.trim();
    if (!txt) return;
    const items = await parseVoiceHybridAI(txt, state.categories, state.bankAccounts);
    if (!items.length) {
      closeModal();
      return openTxModal({ ...parseVoiceCommand(txt, state.categories, state.bankAccounts), fromVoice: true });
    }
    for (const parsed of items) {
      const amt = parseFloat(parsed.amount);
      if (!amt || amt <= 0) continue;
      state.transactions.push({
        id: uid(), date: parsed.date || todayISO(0), time: nowTime(), type: parsed.type,
        amount: amt, category: parsed.category, account: parsed.account, note: parsed.note, createdAt: Date.now()
      });
    }
    await persist();
    closeModal();
    toast(items.length === 1
      ? `AI saved: ${formatMoney(items[0].amount, state.settings.currency)} (${items[0].category} · ${accountLabel(items[0].account)})`
      : `AI saved ${items.length} entries!`);
    render();
  });
}

function openEditBankModal(bankId) {
  const b = (state.bankAccounts || []).find((x) => x.id === bankId);
  if (!b) return;
  openModal(`
    <div class="modal-head">
      <div class="card-title">Edit Linked Bank</div>
      <button class="btn-icon" id="closeModalBtn">✕</button>
    </div>
    <form id="editBankForm" class="form-grid">
      <div class="field"><label>Bank Name</label><input class="form-input" id="ebName" value="${esc(b.name)}" required></div>
      <div class="field"><label>Linked UPI ID</label><input class="form-input" id="ebUpi" value="${esc(b.upiId)}" required></div>
      <div class="form-row">
        <div class="field"><label>Last 4 Digits</label><input class="form-input" id="ebLast4" maxlength="4" value="${esc(b.last4 || '')}"></div>
        <div class="field"><label>Opening Balance (${state.settings.currency})</label><input class="form-input" id="ebBal" type="number" step="0.01" value="${Number(b.openingBalance) || 0}" required></div>
      </div>
      <button class="btn btn-primary" type="submit">Save Changes</button>
    </form>
  `);
  $('#editBankForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const upi = $('#ebUpi').value.trim();
    if (!upi.includes('@')) return toast('Enter a valid UPI ID');
    b.name = $('#ebName').value.trim();
    b.upiId = upi;
    b.last4 = $('#ebLast4').value.trim();
    b.openingBalance = parseFloat($('#ebBal').value) || 0;
    await persist();
    closeModal();
    toast(`${b.name} updated`);
    render();
  });
}

/* ==================== DIRECT VOICE AUTO-SAVE & AUTO SMS LOGGER ==================== */
function triggerDirectVoiceSave(btn, statusEl) {
  startVoiceCapture({
    onStart: () => {
      btn?.classList.add('listening');
      if (statusEl) statusEl.textContent = 'Listening... speak 1 or more transactions';
    },
    onResult: async (transcript) => {
      toast('AI understanding speech...');
      const items = await parseVoiceHybridAI(transcript, state.categories, state.bankAccounts);
      if (!items.length) {
        toast(`Heard "${transcript}" — couldn't find amount, opening form`);
        return openTxModal({ ...parseVoiceCommand(transcript, state.categories, state.bankAccounts), fromVoice: true });
      }
      const addedIds = [];
      let budgetWarn = '';
      for (const parsed of items) {
        const amt = parseFloat(parsed.amount);
        if (!amt || amt <= 0) continue;
        const entry = {
          id: uid(),
          date: parsed.date || todayISO(0),
          time: nowTime(),
          type: parsed.type,
          amount: amt,
          category: parsed.category,
          account: parsed.account,
          note: parsed.note,
          createdAt: Date.now()
        };
        state.transactions.push(entry);
        addedIds.push(entry.id);
        lastVoiceSaved = entry;
        if (entry.type === 'debit' && !budgetWarn) budgetWarn = checkBudgetAlert(entry.category, state.settings.currency);
      }
      await persist();
      const undoVoice = async () => {
        state.transactions = state.transactions.filter((t) => !addedIds.includes(t.id));
        await persist();
        render();
        toast('Voice entry undone');
      };
      if (items.length === 1) {
        const it = items[0];
        toast(`AI saved: ${formatMoney(it.amount, state.settings.currency)} (${it.category} · ${accountLabel(it.account)})${budgetWarn}`, undoVoice);
      } else {
        toast(`AI saved ${items.length} transactions from voice!${budgetWarn}`, undoVoice);
      }
      render();
    },
    onError: (err) => {
      if (statusEl) statusEl.textContent = err;
      openVoiceFallbackModal(err);
    },
    onEnd: () => btn?.classList.remove('listening')
  });
}

async function autoLogFromSmsText(smsText, autoSave = false) {
  const parsed = parseBankSMS(smsText, state.categories, state.bankAccounts);
  const amt = parseFloat(parsed.amount);
  if (autoSave && amt > 0) {
    state.transactions.push({
      id: uid(),
      date: parsed.date || todayISO(0),
      time: nowTime(),
      type: parsed.type,
      amount: amt,
      category: parsed.category,
      account: parsed.account,
      note: parsed.note,
      createdAt: Date.now()
    });
    let verifiedNote = '';
    if (parsed.availableBalance !== null && parsed.availableBalance !== undefined) {
      reconcileAccountBalance(state, parsed.account, parsed.availableBalance, 'SMS Avl Bal Sync');
      verifiedNote = ` · Balance verified ${formatMoney(parsed.availableBalance, state.settings.currency)}`;
    }
    await persist();
    toast(`Auto-logged ${formatMoney(amt, state.settings.currency)} (${parsed.category} · ${accountLabel(parsed.account)})${verifiedNote}`);
    render();
  } else {
    openTxModal({ ...parsed, fromSms: true });
  }
}

const BANK_BALANCE_NUMBERS = [
  { key: 'hdfc', name: 'HDFC Bank', phone: '18002703333', match: /hdfc/i },
  { key: 'sbi', name: 'SBI (State Bank)', phone: '09223766666', match: /\bsbi\b|state\s*bank/i },
  { key: 'icici', name: 'ICICI Bank', phone: '9594612612', match: /icici/i },
  { key: 'axis', name: 'Axis Bank', phone: '18004195959', match: /axis/i },
  { key: 'kotak', name: 'Kotak Mahindra', phone: '18002740110', match: /kotak/i },
  { key: 'pnb', name: 'Punjab National Bank', phone: '18001802223', match: /\bpnb\b|punjab\s*national/i },
  { key: 'bob', name: 'Bank of Baroda', phone: '8468001111', match: /\bbob\b|baroda/i },
  { key: 'canara', name: 'Canara Bank', phone: '09015483483', match: /canara/i },
  { key: 'union', name: 'Union Bank', phone: '09223008586', match: /union\s*bank/i },
  { key: 'idfc', name: 'IDFC First Bank', phone: '18002700720', match: /idfc/i },
  { key: 'yes', name: 'Yes Bank', phone: '09223920000', match: /yes\s*bank|yesb/i },
  { key: 'indusind', name: 'IndusInd Bank', phone: '18002741000', match: /indus/i },
  { key: 'federal', name: 'Federal Bank', phone: '8431900900', match: /federal/i },
  { key: 'indian', name: 'Indian Bank', phone: '9677633000', match: /indian\s*bank/i },
  { key: 'boi', name: 'Bank of India', phone: '09015135135', match: /\bboi\b|bank\s*of\s*india/i }
];

function detectBankBalanceShortcut(accId) {
  const bank = (state.bankAccounts || []).find((b) => b.id === accId);
  const hay = bank ? `${bank.name} ${bank.upiId || ''}` : accountLabel(accId);
  return BANK_BALANCE_NUMBERS.find((b) => b.match.test(hay)) || BANK_BALANCE_NUMBERS[0];
}

function openVerifyBalanceModal(defaultAcc = '') {
  const cur = state.settings.currency;
  const bal = computeBalances(state);
  const firstAcc = defaultAcc || state.bankAccounts?.[0]?.id || 'upi';

  const getAccBal = (id) => {
    if (id === 'upi') return bal.upi;
    if (id === 'cash') return bal.cash;
    return bal.banks[id] !== undefined ? bal.banks[id] : bal.bankTotal;
  };

  const detected = detectBankBalanceShortcut(firstAcc);

  openModal(`
    <div class="modal-head">
      <div class="card-title">Verify &amp; Sync Real Balance</div>
      <button class="btn-icon" id="closeModalBtn">✕</button>
    </div>
    <form id="verifyBalForm" class="form-grid">
      <div class="card-sub">Check your live bank balance via official missed call or *99#, then enter or paste SMS below.</div>
      <div class="field">
        <label>Select Account</label>
        <select class="form-input" id="vbAcc">${accountOptionsHtml(firstAcc)}</select>
      </div>
      <div class="card-sub" id="vbCurrentLbl">Current app balance: <b>${formatMoney(getAccBal(firstAcc), cur)}</b></div>

      <div style="padding:10px 12px;border-radius:12px;background:var(--primary-soft);border:1px solid var(--border);display:grid;gap:8px;">
        <div style="font-size:12px;font-weight:700;color:var(--primary);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span>Check Live Bank Balance (Free)</span>
          <select class="form-input" id="vbBankPicker" style="width:auto;padding:4px 8px;font-size:12px;min-height:0;">
            ${BANK_BALANCE_NUMBERS.map((b) => `<option value="${b.key}" ${b.key === detected.key ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a class="btn btn-primary btn-sm" id="vbMissedCallBtn" href="tel:${detected.phone}" style="flex:1;text-align:center;text-decoration:none;">📞 Missed Call (${detected.phone})</a>
          <a class="btn btn-secondary btn-sm" href="tel:*99%23" style="text-align:center;text-decoration:none;">📱 Dial *99#</a>
        </div>
        <div style="font-size:11px;color:var(--muted);">Calls from your bank-registered SIM return an official balance SMS in ~5 sec. *99# works offline for all UPI banks.</div>
      </div>

      <div class="field">
        <label style="display:flex;justify-content:space-between;align-items:center;">
          <span>Actual Real Balance (${cur})</span>
          <button type="button" class="btn-ghost btn-sm" id="vbPasteSmsToggle" style="padding:2px 8px;font-size:11px;">Paste Balance SMS</button>
        </label>
        <input class="form-input" id="vbActual" type="number" step="0.01" required value="${getAccBal(firstAcc)}">
      </div>

      <div id="vbSmsWrap" class="hidden" style="display:grid;gap:6px;">
        <textarea class="form-input" id="vbSmsText" rows="2" placeholder="Paste bank balance SMS (e.g. Avl Bal: Rs 42,350.00)"></textarea>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="vbClipboardSmsBtn" style="flex:1;">📋 Paste &amp; Fill</button>
          <button type="button" class="btn btn-secondary btn-sm" id="vbExtractSmsBtn" style="flex:1;">Extract Balance</button>
        </div>
      </div>

      <button class="btn btn-primary" type="submit">Verify &amp; Update Balance</button>
    </form>
  `);

  const syncMissedCallBtn = (bankKey) => {
    const info = BANK_BALANCE_NUMBERS.find((b) => b.key === bankKey) || BANK_BALANCE_NUMBERS[0];
    const btn = $('#vbMissedCallBtn');
    if (btn) {
      btn.href = `tel:${info.phone}`;
      btn.textContent = `📞 Missed Call (${info.phone})`;
    }
  };

  $('#vbBankPicker').addEventListener('change', (e) => syncMissedCallBtn(e.target.value));

  $('#vbAcc').addEventListener('change', (e) => {
    const v = getAccBal(e.target.value);
    $('#vbCurrentLbl').innerHTML = `Current app balance: <b>${formatMoney(v, cur)}</b>`;
    $('#vbActual').value = v;
    const autoBank = detectBankBalanceShortcut(e.target.value);
    $('#vbBankPicker').value = autoBank.key;
    syncMissedCallBtn(autoBank.key);
  });

  $('#vbPasteSmsToggle').addEventListener('click', () => {
    const wrap = $('#vbSmsWrap');
    wrap.classList.toggle('hidden');
    if (!wrap.classList.contains('hidden')) $('#vbSmsText').focus();
  });

  const extractSmsBalance = (raw) => {
    if (!raw) return toast('Paste your bank balance SMS first');
    const parsed = parseBankSMS(raw, state.categories, state.bankAccounts);
    let extracted = parsed.availableBalance;
    if (extracted === null || extracted === undefined) {
      const m = raw.match(/(?:bal(?:ance)?|avl\.?\s*bal|available)[:\s-]*(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i)
        || raw.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
      if (m) extracted = parseFloat(m[1].replace(/,/g, ''));
    }
    if (extracted === null || extracted === undefined || Number.isNaN(extracted)) {
      return toast('Could not find balance in SMS — enter manually');
    }
    $('#vbActual').value = extracted;
    $('#vbSmsWrap').classList.add('hidden');
    toast(`Extracted balance: ${formatMoney(extracted, cur)}`);
  };

  $('#vbClipboardSmsBtn').addEventListener('click', async () => {
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) return toast('Clipboard is empty — copy a bank SMS first');
      $('#vbSmsText').value = clip;
      extractSmsBalance(clip);
    } catch (_) {
      toast('Tap inside the box and paste your SMS');
      $('#vbSmsText').focus();
    }
  });

  $('#vbExtractSmsBtn').addEventListener('click', () => extractSmsBalance($('#vbSmsText').value.trim()));

  $('#verifyBalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const acc = $('#vbAcc').value;
    const actual = parseFloat($('#vbActual').value);
    if (Number.isNaN(actual)) return;
    const res = reconcileAccountBalance(state, acc, actual, 'Manual Balance Verification');
    await persist();
    closeModal();
    toast(res.changed
      ? `${accountLabel(acc)} reconciled (${res.diff > 0 ? '+' : ''}${formatMoney(res.diff, cur)})`
      : `${accountLabel(acc)} balance verified — exact match!`);
    render();
  });
}

function openPostPaymentVerifyModal(pay) {
  const cur = state.settings.currency;
  const hasAmt = Number(pay.amount) > 0;
  openModal(`
    <div class="modal-head">
      <div class="card-title">Re-Verify UPI Payment</div>
      <button class="btn-icon" id="closeModalBtn">✕</button>
    </div>
    <div class="form-grid">
      <div style="font-size:15px;font-weight:700;">Did your ${hasAmt ? formatMoney(pay.amount, cur) + ' ' : ''}payment to ${esc(pay.pn)} succeed?</div>
      <div class="card-sub">Confirm so your balance stays 100% accurate with your bank.</div>
      <div class="form-row">
        <div class="field">
          <label>Amount Paid (${cur})</label>
          <input class="form-input" id="ppAmt" type="number" step="0.01" min="0.01" value="${hasAmt ? Number(pay.amount) : ''}" placeholder="Enter amount paid" required>
        </div>
        <div class="field">
          <label>Paid From Account</label>
          <select class="form-input" id="ppAcc">${accountOptionsHtml('upi')}</select>
        </div>
      </div>
      <div class="field">
        <label>Optional: New Exact Balance from Bank SMS (${cur})</label>
        <input class="form-input" id="ppNewBal" type="number" step="0.01" placeholder="Leave blank to auto-deduct">
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" style="flex:1;" id="ppConfirmBtn">Yes, Save Payment</button>
        <button class="btn btn-secondary" id="ppCancelBtn">No / Failed</button>
      </div>
    </div>
  `);

  $('#ppCancelBtn').addEventListener('click', () => { closeModal(); toast('Payment not deducted'); });
  $('#ppConfirmBtn').addEventListener('click', async () => {
    const acc = $('#ppAcc').value;
    const paidAmt = parseFloat($('#ppAmt').value);
    if (!paidAmt || paidAmt <= 0) return toast('Enter the amount you paid');
    state.transactions.push({
      id: uid(), date: todayISO(0), time: nowTime(), type: 'debit',
      amount: paidAmt, category: 'Other', account: acc,
      note: `UPI Pay: ${pay.pn}`, verified: true, createdAt: Date.now()
    });
    const newBalRaw = $('#ppNewBal').value.trim();
    if (newBalRaw !== '') {
      reconcileAccountBalance(state, acc, parseFloat(newBalRaw), 'Post-Payment Balance Check');
    }
    state.settings.lastVerifiedAt = new Date().toISOString();
    await persist();
    closeModal();
    toast(`Payment verified · ${formatMoney(paidAmt, cur)} deducted`);
    render();
  });
}

const FALLBACK_UPI_APPS = [
  { id: 'gpay', name: 'Google Pay (GPay)', pkg: 'com.google.android.apps.nbu.paisa.user', scheme: 'tez://upi/pay' },
  { id: 'phonepe', name: 'PhonePe', pkg: 'com.phonepe.app', scheme: 'phonepe://pay' },
  { id: 'paytm', name: 'Paytm', pkg: 'net.one97.paytm', scheme: 'paytmmp://pay' },
  { id: 'bhim', name: 'BHIM UPI', pkg: 'in.org.npci.upiapp', scheme: 'bhim://pay' },
  { id: 'cred', name: 'CRED', pkg: 'com.dreamplug.androidapp', scheme: 'credpay://upi/pay' },
  { id: 'amazon', name: 'Amazon Pay', pkg: 'in.amazon.mShop.android.shopping', scheme: 'upi://pay' }
];

function getDeviceUpiApps() {
  try {
    if (window.ReelxAndroid?.getInstalledUpiApps) {
      const parsed = JSON.parse(window.ReelxAndroid.getInstalledUpiApps() || '[]');
      if (Array.isArray(parsed) && parsed.length) {
        return { isNative: true, apps: parsed };
      }
    }
  } catch (_) {}
  return { isNative: false, apps: FALLBACK_UPI_APPS };
}

/* ==================== UPI SCAN & PAY + RECEIVE QR MODAL ==================== */
function openUpiModal(initialTab = 'scan') {
  let tab = initialTab;
  let directPayMode = true;
  let scannedRawUri = '';
  let scannedPa = '';
  let scannedPn = '';
  let scannedAm = '';
  let scannedTn = '';

  const { isNative, apps: deviceApps } = getDeviceUpiApps();

  const parseUpiUri = (raw) => {
    const clean = String(raw || '').trim();
    try {
      const u = new URL(clean);
      if (u.protocol === 'upi:') {
        scannedRawUri = clean;
        scannedPa = u.searchParams.get('pa') || '';
        scannedPn = u.searchParams.get('pn') || '';
        scannedAm = u.searchParams.get('am') || '';
        return Boolean(scannedPa);
      }
    } catch (_) {}
    if (clean.includes('@') && !clean.includes(' ')) {
      scannedRawUri = '';
      scannedPa = clean;
      return true;
    }
    return false;
  };

  const launchUpiPayment = (pa, pn, am, rawUri = '') => {
    if (!pa) return toast('Enter or scan a UPI ID first');
    haptic(15);
    const cleanPn = pn || 'Merchant';
    const numAm = parseFloat(am);
    pendingUpiPayment = {
      pa,
      pn: cleanPn,
      amount: numAm > 0 ? numAm : 0,
      startedAt: Date.now()
    };
    const standardUri = rawUri && rawUri.toLowerCase().startsWith('upi://pay')
      ? rawUri
      : `upi://pay?pa=${encodeURIComponent(pa)}&pn=${encodeURIComponent(cleanPn)}&cu=INR${numAm > 0 ? `&am=${encodeURIComponent(numAm)}` : ''}`;

    const mode = state.settings.upiPayMode === 'single' ? 'single' : 'ask';
    const chosenPkg = mode === 'single' ? (state.settings.preferredUpiPkg || deviceApps[0]?.pkg || '') : '';
    const chosenApp = deviceApps.find((a) => a.pkg === chosenPkg);
    closeModal();

    if (window.ReelxAndroid?.openUpiPay) {
      window.ReelxAndroid.openUpiPay(standardUri, mode === 'single' ? chosenPkg : '');
    } else {
      const scheme = chosenApp?.scheme || 'upi://pay';
      const targetUrl = mode === 'ask' || scheme === 'upi://pay'
        ? standardUri
        : standardUri.replace(/^upi:\/\/pay/i, scheme);
      window.location.href = targetUrl;
    }
    toast(`Opening ${mode === 'single' && chosenApp ? chosenApp.name : 'UPI app chooser'} for ${cleanPn}...`);
  };

  const renderUpiBody = () => {
    const cur = state.settings.currency;
    const myUpi = state.settings.userUpiId || '';
    const myName = state.settings.userUpiName || 'reelxmoney User';
    const payMode = state.settings.upiPayMode === 'single' ? 'single' : 'ask';
    const selectedPkg = state.settings.preferredUpiPkg || deviceApps[0]?.pkg || '';

    let body = '';
    if (tab === 'scan') {
      body = `
        <div class="form-grid">
          <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:12px;background:var(--primary-soft);border:1px solid var(--border);font-size:12.5px;font-weight:700;color:var(--primary);cursor:pointer;">
            <span>⚡ Direct Scan &amp; Pay (Auto-open UPI app on scan)</span>
            <input type="checkbox" id="directPayToggle" ${directPayMode ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--primary);">
          </label>
          <div class="field">
            <label>Payment App Preference</label>
            <div class="seg-group" style="width:100%;display:grid;grid-template-columns:1fr 1fr;">
              <button type="button" class="seg-btn ${payMode === 'single' ? 'active' : ''}" id="upiModeSingleBtn">1. Select 1 App</button>
              <button type="button" class="seg-btn ${payMode === 'ask' ? 'active' : ''}" id="upiModeAskBtn">2. Ask Every Time</button>
            </div>
          </div>
          ${payMode === 'single' ? `
          <div class="field">
            <label>${isNative ? 'Your Installed Payment Apps' : 'Select Payment App (auto-detects installed apps on Android APK)'}</label>
            <select class="form-input" id="prefUpiAppSel">
              ${deviceApps.map((a) => `<option value="${esc(a.pkg)}" ${a.pkg === selectedPkg ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
            </select>
          </div>` : ''}
          <div id="scannerWrap" style="display:flex;flex-direction:column;gap:8px;align-items:center;">
            <video id="upiVideo" class="scanner-video hidden" playsinline muted></video>
            <div style="display:flex;gap:8px;width:100%;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="startScanBtn" style="flex:1;">📷 Scan QR Camera</button>
              <label class="btn btn-secondary btn-sm" style="flex:1;text-align:center;cursor:pointer;">
                🖼️ QR from Gallery
                <input type="file" id="scanGalleryInput" accept="image/*" style="display:none;">
              </label>
            </div>
            <div class="card-sub" id="scanStatus">Point camera at any GPay / PhonePe / Paytm QR to pay directly</div>
          </div>
          <div class="form-row">
            <div class="field"><label>Payee UPI ID</label><input class="form-input" id="upPa" placeholder="merchant@upi" value="${esc(scannedPa)}"></div>
            <div class="field"><label>Payee Name</label><input class="form-input" id="upPn" placeholder="Shop / Friend" value="${esc(scannedPn)}"></div>
          </div>
          <div class="field"><label>Amount (${cur}) — optional for direct UPI pay</label><input class="form-input" id="upAmt" type="number" step="0.01" min="0" placeholder="Enter here or in UPI app" value="${esc(scannedAm)}"></div>
          <button type="button" class="btn btn-primary" style="width:100%;" id="launchUpiPayBtn">Pay via UPI App</button>
        </div>`;
    } else {
      const banks = state.bankAccounts || [];
      const recAmt = scannedAm;
      const recNote = scannedTn;
      const activeUpi = myUpi || banks[0]?.upiId || '';
      const activeBankName = banks.find((b) => b.upiId === activeUpi)?.name || myName;
      const upiLink = activeUpi
        ? `upi://pay?pa=${encodeURIComponent(activeUpi)}&pn=${encodeURIComponent(activeBankName)}&cu=INR${recAmt ? `&am=${encodeURIComponent(recAmt)}` : ''}${recNote ? `&tn=${encodeURIComponent(recNote)}` : ''}`
        : '';
      body = `
        <div class="form-grid">
          ${banks.length ? `
          <div class="field">
            <label>Select Linked Bank Account</label>
            <select class="form-input" id="recBankSelect">
              ${banks.map((b) => `<option value="${esc(b.upiId)}" ${b.upiId === activeUpi ? 'selected' : ''}>${esc(b.name)}${b.last4 ? ` (XX${esc(b.last4)})` : ''} — ${esc(b.upiId)}</option>`).join('')}
              <option value="__custom__" ${!banks.some((b) => b.upiId === activeUpi) ? 'selected' : ''}>Custom UPI ID...</option>
            </select>
          </div>` : ''}
          <div class="form-row">
            <div class="field"><label>UPI ID</label><input class="form-input" id="myUpiId" placeholder="yourname@okaxis" value="${esc(activeUpi)}"></div>
            <div class="field"><label>Account / Name</label><input class="form-input" id="myUpiName" placeholder="Your Name" value="${esc(activeBankName)}"></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Amount (optional)</label><input class="form-input" id="recQrAmt" type="number" step="0.01" min="0" placeholder="Any amount" value="${esc(recAmt)}"></div>
            <div class="field"><label>Note (optional)</label><input class="form-input" id="recQrNote" placeholder="e.g. Dinner share" value="${esc(recNote)}"></div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="genQrBtn">Update QR</button>
          <div class="qr-box">
            ${upiLink ? renderQrSVG(upiLink, 210) : '<div class="card-sub">Enter your bank UPI ID and tap Update QR</div>'}
            ${activeUpi ? `<div style="font-size:13px;font-weight:700;">${esc(activeBankName)} · ${esc(activeUpi)}</div>` : ''}
            ${activeUpi ? `<div class="card-sub">Payment goes directly into this linked bank account</div>` : ''}
          </div>
          ${activeUpi ? `<button type="button" class="btn btn-primary" style="width:100%;" id="shareRecQrBtn">Share QR</button>` : ''}
        </div>`;
    }

    openModal(`
      <div class="modal-head">
        <div class="card-title">UPI Pay &amp; Receive</div>
        <button class="btn-icon" id="closeModalBtn">✕</button>
      </div>
      <div class="tabs" style="margin-bottom:14px;width:100%;display:grid;grid-template-columns:1fr 1fr;">
        <button class="tab-btn ${tab === 'scan' ? 'active' : ''}" data-utab="scan">Scan &amp; Pay</button>
        <button class="tab-btn ${tab === 'receive' ? 'active' : ''}" data-utab="receive">Receive QR</button>
      </div>
      ${body}
    `);

    $$('[data-utab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.utab; renderUpiBody(); }));

    if (tab === 'scan') {
      $('#directPayToggle')?.addEventListener('change', (e) => {
        haptic(10);
        directPayMode = e.target.checked;
        toast(directPayMode ? 'Direct Scan & Pay ON — auto-opens UPI app on scan' : 'Manual review mode — fills details before paying');
      });
      $('#upiModeSingleBtn')?.addEventListener('click', async () => {
        haptic(10);
        state.settings.upiPayMode = 'single';
        if (!state.settings.preferredUpiPkg && deviceApps[0]) {
          state.settings.preferredUpiPkg = deviceApps[0].pkg;
          state.settings.preferredUpiName = deviceApps[0].name;
        }
        await persist();
        renderUpiBody();
      });
      $('#upiModeAskBtn')?.addEventListener('click', async () => {
        haptic(10);
        state.settings.upiPayMode = 'ask';
        await persist();
        toast('Scan & Pay set to Ask Every Time');
        renderUpiBody();
      });
      $('#prefUpiAppSel')?.addEventListener('change', async (e) => {
        haptic(10);
        const chosen = deviceApps.find((a) => a.pkg === e.target.value);
        state.settings.upiPayMode = 'single';
        state.settings.preferredUpiPkg = e.target.value;
        state.settings.preferredUpiName = chosen?.name || '';
        await persist();
        toast(`Default Scan & Pay app: ${chosen?.name || 'Selected app'}`);
      });

      const handleDecodedQr = (rawValue) => {
        if (!parseUpiUri(rawValue)) return false;
        stopCamera();
        const typedAmt = $('#upAmt')?.value?.trim() || '';
        const finalAmt = scannedAm || typedAmt;
        if (directPayMode) {
          launchUpiPayment(scannedPa, scannedPn, finalAmt, scannedRawUri);
        } else {
          toast(`Scanned ${scannedPn || scannedPa}`);
          renderUpiBody();
        }
        return true;
      };

      const startCameraScan = async () => {
        const video = $('#upiVideo');
        const status = $('#scanStatus');
        const btn = $('#startScanBtn');
        if (activeCameraStream) {
          stopCamera();
          video?.classList.add('hidden');
          if (btn) btn.textContent = '📷 Scan QR Camera';
          if (status) status.textContent = 'Camera stopped — tap Scan QR Camera anytime';
          return;
        }
        if (!navigator.mediaDevices?.getUserMedia) {
          if (status) status.textContent = 'Camera not available here — use QR from Gallery or enter UPI ID below.';
          return;
        }
        try {
          activeCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          video.srcObject = activeCameraStream;
          video.classList.remove('hidden');
          if (btn) btn.textContent = '⏹ Stop Camera';
          await video.play();
          if ('BarcodeDetector' in window) {
            const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
            status.textContent = directPayMode
              ? 'Point camera at UPI QR — will open UPI app directly...'
              : 'Point camera at a UPI QR code...';
            const tick = async () => {
              if (!activeCameraStream) return;
              try {
                const codes = await detector.detect(video);
                if (codes.length && handleDecodedQr(codes[0].rawValue)) return;
              } catch (_) {}
              requestAnimationFrame(tick);
            };
            tick();
          } else {
            status.textContent = 'Camera open (auto QR decode works on Android Chrome/APK) — or enter UPI ID below.';
          }
        } catch (err) {
          status.textContent = 'Camera permission denied — use QR from Gallery or enter UPI ID below.';
        }
      };

      $('#startScanBtn').addEventListener('click', startCameraScan);

      $('#scanGalleryInput')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (!('BarcodeDetector' in window)) {
          return toast('QR image decode works on Android APK / Chrome — enter UPI ID manually here');
        }
        try {
          const bmp = await createImageBitmap(file);
          const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          const codes = await detector.detect(bmp);
          if (codes.length && handleDecodedQr(codes[0].rawValue)) return;
          toast('No UPI QR code found in this image');
        } catch (_) {
          toast('Could not read QR from image');
        }
      });

      $('#launchUpiPayBtn').addEventListener('click', () => {
        const pa = $('#upPa').value.trim();
        const pn = $('#upPn').value.trim() || 'Merchant';
        const am = $('#upAmt').value.trim();
        launchUpiPayment(pa, pn, am);
      });
    } else {
      $('#recBankSelect')?.addEventListener('change', async (e) => {
        if (e.target.value !== '__custom__') {
          state.settings.userUpiId = e.target.value;
          const b = state.bankAccounts.find((x) => x.upiId === e.target.value);
          if (b) state.settings.userUpiName = b.name;
          await persist();
          renderUpiBody();
        }
      });

      $('#genQrBtn').addEventListener('click', async () => {
        const upi = $('#myUpiId').value.trim();
        const nm = $('#myUpiName').value.trim() || 'reelxmoney User';
        scannedAm = $('#recQrAmt').value.trim();
        scannedTn = $('#recQrNote')?.value.trim() || '';
        if (!upi || !upi.includes('@')) return toast('Enter a valid UPI ID (e.g. name@upi)');
        state.settings.userUpiId = upi;
        state.settings.userUpiName = nm;
        await persist();
        renderUpiBody();
      });

      $('#shareRecQrBtn')?.addEventListener('click', async () => {
        const upi = $('#myUpiId').value.trim();
        const nm = $('#myUpiName').value.trim() || 'reelxmoney';
        const amt = $('#recQrAmt').value.trim();
        const tn = $('#recQrNote')?.value.trim() || '';
        const upiUri = `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(nm)}&cu=INR${amt ? `&am=${encodeURIComponent(amt)}` : ''}${tn ? `&tn=${encodeURIComponent(tn)}` : ''}`;
        const r = await shareQrCard({
          title: `Pay ${nm}`,
          subtitle: tn || 'Scan to pay directly to bank',
          amountText: amt ? formatMoney(amt, cur) : '',
          upiId: upi,
          upiUri,
          shareText: `Pay ${amt ? formatMoney(amt, cur) + ' ' : ''}to ${nm} (${upi})${tn ? ` for ${tn}` : ''} via UPI`
        });
        if (r === 'downloaded') toast('QR card saved — share it on WhatsApp or any app');
      });
    }
  };
  renderUpiBody();
}

function openSplitBillModal() {
  const cur = state.settings.currency;
  const banks = state.bankAccounts || [];
  const defaultUpi = state.settings.userUpiId || banks[0]?.upiId || '';
  let splitResult = null;

  const renderSplit = () => {
    if (splitResult) {
      const sr = splitResult;
      openModal(`
        <div class="modal-head">
          <div class="card-title">Split Bill QR</div>
          <button class="btn-icon" id="closeModalBtn">✕</button>
        </div>
        <div class="form-grid">
          <div class="qr-box">
            ${renderQrSVG(sr.upiUri, 210)}
            <div style="font-size:20px;font-weight:800;color:var(--credit);">${formatMoney(sr.perPerson, cur)} <span class="card-sub">per person</span></div>
            <div style="font-size:13px;font-weight:600;">${esc(sr.note)} · ${formatMoney(sr.total, cur)} ÷ ${sr.people} people</div>
            <div class="card-sub">Collects directly into: <b>${esc(sr.upiId)}</b></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" style="flex:1;" id="shareSplitQrBtn">Share QR to Collect ${formatMoney(sr.perPerson, cur)}</button>
            <button type="button" class="btn btn-secondary" id="newSplitBtn">New Split</button>
          </div>
        </div>
      `);
      $('#shareSplitQrBtn').addEventListener('click', async () => {
        const r = await shareQrCard({
          title: `Split Bill: ${sr.note}`,
          subtitle: `${formatMoney(sr.total, cur)} ÷ ${sr.people} people`,
          amountText: formatMoney(sr.perPerson, cur),
          upiId: sr.upiId,
          upiUri: sr.upiUri,
          shareText: `Split Bill (${sr.note}): Please pay your share of ${formatMoney(sr.perPerson, cur)} to ${sr.upiId} via UPI.`
        });
        if (r === 'downloaded') toast('Split QR card saved — share it on any app');
      });
      $('#newSplitBtn').addEventListener('click', () => { splitResult = null; renderSplit(); });
      return;
    }

    openModal(`
      <div class="modal-head">
        <div class="card-title">Split Bill</div>
        <button class="btn-icon" id="closeModalBtn">✕</button>
      </div>
      <form id="splitForm" class="form-grid">
        <div class="form-row">
          <div class="field"><label>Total Amount (${cur})</label><input class="form-input" id="spTotal" type="number" step="0.01" min="1" required placeholder="e.g. 1200"></div>
          <div class="field"><label>Total People</label><input class="form-input" id="spPeople" type="number" min="2" step="1" required value="2"></div>
        </div>
        <div class="card-sub" id="spPreview" style="font-weight:600;color:var(--primary);">Each person pays: ${cur}0</div>
        <div class="form-row">
          <div class="field"><label>Category</label><select class="form-input" id="spCat">${state.categories.map((c) => `<option ${c === 'Food' ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
          <div class="field"><label>Note</label><input class="form-input" id="spNote" placeholder="e.g. Dinner, Trip" required></div>
        </div>
        <div class="form-row">
          <div class="field"><label>Paid From</label><select class="form-input" id="spAcc">${accountOptionsHtml('upi')}</select></div>
          <div class="field"><label>Receive Into (Your UPI ID)</label><input class="form-input" id="spUpi" placeholder="yourname@okhdfcbank" value="${esc(defaultUpi)}" required></div>
        </div>
        ${banks.length ? `
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${banks.map((b) => `<button type="button" class="pill" data-pick-sp-upi="${esc(b.upiId)}" style="cursor:pointer;">${esc(b.name)}</button>`).join('')}
        </div>` : ''}
        <button class="btn btn-primary" type="submit">Create Split QR &amp; Save</button>
      </form>
    `);

    const updatePrev = () => {
      const tot = parseFloat($('#spTotal').value) || 0;
      const ppl = Math.max(1, parseInt($('#spPeople').value, 10) || 1);
      const each = Math.round((tot / ppl) * 100) / 100;
      $('#spPreview').textContent = `Each person pays: ${formatMoney(each, cur)} (${formatMoney(tot, cur)} ÷ ${ppl})`;
    };
    $('#spTotal').addEventListener('input', updatePrev);
    $('#spPeople').addEventListener('input', updatePrev);
    $$('[data-pick-sp-upi]').forEach((b) => b.addEventListener('click', () => { $('#spUpi').value = b.dataset.pickSpUpi; }));

    $('#splitForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const total = parseFloat($('#spTotal').value);
      const people = parseInt($('#spPeople').value, 10);
      const upiId = $('#spUpi').value.trim();
      const note = $('#spNote').value.trim();
      if (!total || total <= 0 || !people || people < 2) return toast('Enter total amount and at least 2 people');
      if (!upiId || !upiId.includes('@')) return toast('Enter your valid UPI ID to generate QR');

      const perPerson = Math.round((total / people) * 100) / 100;
      const othersCount = people - 1;
      const toCollectTotal = Math.round(perPerson * othersCount * 100) / 100;
      const bankName = banks.find((b) => b.upiId === upiId)?.name || state.settings.userUpiName || 'reelxmoney';

      state.settings.userUpiId = upiId;
      state.transactions.push({
        id: uid(), date: todayISO(0), time: nowTime(), type: 'debit',
        amount: total, category: $('#spCat').value, account: $('#spAcc').value,
        note: `Split: ${note} (${people} people)`, createdAt: Date.now()
      });
      state.receivables.push({
        id: uid(),
        source: `Split: ${note} (${othersCount} friend${othersCount > 1 ? 's' : ''})`,
        totalAmount: toCollectTotal,
        receivedAmount: 0,
        expectedDate: todayISO(7),
        status: 'pending',
        note: `${formatMoney(perPerson, cur)} each`,
        history: []
      });
      await persist();
      render();

      const upiUri = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(bankName)}&am=${encodeURIComponent(perPerson)}&tn=${encodeURIComponent(note)}&cu=INR`;
      splitResult = { total, people, perPerson, note, upiId, upiUri };
      renderSplit();
      toast(`Split QR ready: ${formatMoney(perPerson, cur)} per person`);
    });
  };
  renderSplit();
}

function openTxModal(prefill = {}) {
  const isEdit = Boolean(prefill.id);
  let activeTab = prefill.initialTab === 'sms' ? 'sms' : 'manual';
  let receiptDataUrl = prefill.receipt || '';

  const renderModalBody = () => {
    const type = prefill.type === 'credit' ? 'credit' : 'debit';
    const cur = state.settings.currency;

    let tabContent = '';
    if (activeTab === 'manual') {
      const frequent = !isEdit ? getFrequentExpenses(5) : [];
      tabContent = `
        <form id="txModalForm" class="form-grid">
          ${frequent.length ? `
          <div class="freq-wrap">
            <div class="freq-lbl">Quick Repeat</div>
            <div class="freq-chips">
              ${frequent.map((f, idx) => `<button type="button" class="freq-chip" data-freq-idx="${idx}" style="display:inline-flex;align-items:center;gap:5px;">${esc(f.label)} · ${formatMoney(f.amount, cur)}</button>`).join('')}
            </div>
          </div>` : ''}
          <div class="form-row">
            <div class="field">
              <label>Type</label>
              <select class="form-input" id="mType">
                <option value="debit" ${type === 'debit' ? 'selected' : ''}>Money Out (Expense)</option>
                <option value="credit" ${type === 'credit' ? 'selected' : ''}>Money In (Income)</option>
              </select>
            </div>
            <div class="field">
              <label>Amount (${cur}) · supports math (e.g. 250+180)</label>
              <input class="form-input" id="mAmount" type="text" inputmode="decimal" placeholder="e.g. 250 or 120+80" required value="${esc(prefill.amount || '')}">
              <div style="display:flex;gap:5px;margin-top:4px;flex-wrap:wrap;">
                <button type="button" class="freq-chip" data-add-amt="50" style="padding:2px 8px;font-size:11px;">+50</button>
                <button type="button" class="freq-chip" data-add-amt="100" style="padding:2px 8px;font-size:11px;">+100</button>
                <button type="button" class="freq-chip" data-add-amt="500" style="padding:2px 8px;font-size:11px;">+500</button>
              </div>
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label>Date</label>
              <input class="form-input" id="mDate" type="date" value="${prefill.date || todayISO(0)}" required>
            </div>
            <div class="field">
              <label>Time</label>
              <input class="form-input" id="mTime" type="time" value="${prefill.time || nowTime()}" required>
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label>Category</label>
              <select class="form-input" id="mCategory">
                ${state.categories.map((c) => `<option value="${esc(c)}" ${prefill.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Account</label>
              <select class="form-input" id="mAccount">${accountOptionsHtml(prefill.account || 'upi')}</select>
            </div>
          </div>
          <div class="field">
            <label>Note</label>
            <input class="form-input" id="mNote" type="text" placeholder="Optional note" value="${esc(prefill.note || '')}">
          </div>
          ${prefill.availableBalance !== null && prefill.availableBalance !== undefined ? `
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:8px 10px;background:var(--primary-soft);border-radius:10px;color:var(--primary);font-weight:600;">
            <input type="checkbox" id="mSyncAvlBal" checked>
            Also sync real account balance to ${formatMoney(prefill.availableBalance, cur)} (from SMS)
          </label>` : ''}
          <div class="field">
            <label>Receipt Photo (optional, auto-compressed offline)</label>
            <input class="form-input" id="mReceiptInput" type="file" accept="image/*">
            ${receiptDataUrl ? `
              <div style="margin-top:6px;display:flex;align-items:center;gap:10px;">
                <img src="${receiptDataUrl}" alt="Receipt" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--border);cursor:pointer;" id="viewReceiptImg">
                <button type="button" class="btn-ghost btn-sm" id="removeReceiptBtn">Remove Photo</button>
              </div>` : ''}
          </div>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-primary" style="flex:1;" type="submit">${isEdit ? 'Update' : 'Save'}</button>
            ${isEdit ? '<button class="btn btn-danger" type="button" id="deleteTxModalBtn">Delete</button>' : ''}
          </div>
        </form>`;
    } else {
      tabContent = `
        <form id="smsForm" class="form-grid">
          <div class="field">
            <label>Paste any Indian Bank or UPI SMS</label>
            <textarea class="form-input" id="smsInput" rows="4" placeholder="e.g. Rs.450.00 debited from A/c XX1234 via UPI to SWIGGY on 03-12-2026" required></textarea>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-secondary" type="button" id="smsClipboardBtn" style="flex:1;">📋 Paste &amp; Extract</button>
            <button class="btn btn-primary" type="submit" style="flex:1;">Extract &amp; Fill</button>
          </div>
        </form>`;
    }

    openModal(`
      <div class="modal-head">
        <div class="card-title">${isEdit ? 'Edit Entry' : 'Add Entry'}</div>
        <button class="btn-icon" id="closeModalBtn">✕</button>
      </div>
      ${!isEdit ? `
      <div class="tabs" style="margin-bottom:14px;width:100%;display:grid;grid-template-columns:1fr 1fr;">
        <button class="tab-btn ${activeTab === 'manual' ? 'active' : ''}" data-mtab="manual">Manual</button>
        <button class="tab-btn ${activeTab === 'sms' ? 'active' : ''}" data-mtab="sms">Paste SMS</button>
      </div>` : ''}
      ${tabContent}
    `);

    $$('[data-mtab]').forEach((b) => b.addEventListener('click', () => { activeTab = b.dataset.mtab; renderModalBody(); }));

    if (activeTab === 'manual') {
      const frequent = !isEdit ? getFrequentExpenses(5) : [];
      $$('[data-freq-idx]').forEach((b) => b.addEventListener('click', () => {
        haptic(10);
        const f = frequent[parseInt(b.dataset.freqIdx, 10)];
        if (!f) return;
        $('#mType').value = f.type || 'debit';
        $('#mAmount').value = f.amount;
        $('#mCategory').value = f.category;
        $('#mAccount').value = f.account || 'upi';
        $('#mNote').value = f.label;
        toast(`Filled: ${f.label} (${formatMoney(f.amount, cur)})`);
      }));
      $$('[data-add-amt]').forEach((b) => b.addEventListener('click', () => {
        haptic(8);
        const add = parseFloat(b.dataset.addAmt) || 0;
        const curVal = evalMiniMath($('#mAmount').value);
        $('#mAmount').value = (Number.isFinite(curVal) ? curVal : 0) + add;
      }));
      $('#mAmount')?.addEventListener('blur', () => {
        const val = evalMiniMath($('#mAmount').value);
        if (Number.isFinite(val) && val > 0) $('#mAmount').value = val;
      });
      $('#mReceiptInput').addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          receiptDataUrl = await compressReceiptImage(f);
          prefill = {
            ...prefill,
            type: $('#mType').value,
            amount: $('#mAmount').value,
            category: $('#mCategory').value,
            date: $('#mDate').value,
            account: $('#mAccount').value,
            note: $('#mNote').value
          };
          renderModalBody();
          toast('Receipt photo attached');
        } catch (err) { toast(err.message); }
      });
      $('#removeReceiptBtn')?.addEventListener('click', () => { receiptDataUrl = ''; renderModalBody(); });
      $('#viewReceiptImg')?.addEventListener('click', () => {
        const w = window.open();
        if (w) w.document.write(`<img src="${receiptDataUrl}" style="max-width:100%;">`);
      });
      $('#deleteTxModalBtn')?.addEventListener('click', async () => {
        const removed = state.transactions.find((t) => t.id === prefill.id);
        if (!removed) return;
        state.transactions = state.transactions.filter((t) => t.id !== prefill.id);
        await persist(); closeModal(); render();
        toast(`Deleted ${formatMoney(removed.amount, cur)}`, async () => {
          state.transactions.push(removed);
          await persist(); render();
          toast('Entry restored');
        });
      });
      $('#txModalForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const evaluatedAmt = evalMiniMath($('#mAmount').value);
        if (!Number.isFinite(evaluatedAmt) || evaluatedAmt <= 0) return toast('Enter a valid amount (e.g. 250 or 120+80)');
        haptic(14);
        const payload = {
          date: $('#mDate').value, time: $('#mTime').value || nowTime(), type: $('#mType').value, amount: evaluatedAmt,
          category: $('#mCategory').value, account: $('#mAccount').value,
          note: $('#mNote').value.trim(),
          receipt: receiptDataUrl || undefined
        };
        let createdId = null;
        if (isEdit) {
          const idx = state.transactions.findIndex((x) => x.id === prefill.id);
          if (idx !== -1) state.transactions[idx] = { ...state.transactions[idx], ...payload };
        } else {
          createdId = uid();
          state.transactions.push({ id: createdId, createdAt: Date.now(), ...payload });
        }
        if ($('#mSyncAvlBal')?.checked && prefill.availableBalance !== null && prefill.availableBalance !== undefined) {
          reconcileAccountBalance(state, payload.account, prefill.availableBalance, 'SMS Avl Bal Sync');
        }
        await persist();
        const newBal = getAccountBalance(payload.account);
        const budgetWarn = payload.type === 'debit' ? checkBudgetAlert(payload.category, state.settings.currency) : '';
        closeModal();
        const undoNew = createdId ? async () => {
          state.transactions = state.transactions.filter((t) => t.id !== createdId);
          await persist(); render();
          toast('Entry undone');
        } : null;
        if (payload.type === 'debit' && newBal < 0) {
          toast(`Saved · Warning: ${accountLabel(payload.account)} balance is now ${formatMoney(newBal, state.settings.currency)}${budgetWarn}`, undoNew);
        } else {
          toast(`${isEdit ? 'Updated' : 'Saved'}${budgetWarn}`, undoNew);
        }
        render();
      });
    } else {
      $('#smsClipboardBtn')?.addEventListener('click', async () => {
        try {
          const clip = (await navigator.clipboard.readText()).trim();
          if (!clip) return toast('Clipboard is empty — copy a bank SMS first');
          $('#smsInput').value = clip;
          prefill = { ...parseBankSMS(clip, state.categories, state.bankAccounts) };
          activeTab = 'manual';
          renderModalBody();
          toast('SMS extracted from clipboard');
        } catch (_) {
          toast('Tap inside the box and paste your SMS');
          $('#smsInput')?.focus();
        }
      });
      $('#smsForm').addEventListener('submit', (e) => {
        e.preventDefault();
        prefill = { ...parseBankSMS($('#smsInput').value, state.categories, state.bankAccounts) };
        activeTab = 'manual';
        renderModalBody();
      });
    }
  };
  renderModalBody();
}

/* ==================== OTHER MODALS ==================== */
function openBudgetsModal() {
  const cur = state.settings.currency;
  openModal(`
    <div class="modal-head"><div class="card-title">Monthly Budgets</div><button class="btn-icon" id="closeModalBtn">✕</button></div>
    <form id="budgetsForm" class="form-grid">
      <div class="card-sub">Set optional monthly limits (${cur}). Leave blank for no limit.</div>
      ${state.categories.filter((c) => c !== 'Salary' && c !== 'Refund').map((cat) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <label style="font-size:13.5px;font-weight:600;">${esc(cat)}</label>
          <input class="form-input" type="number" min="0" step="any" data-budget-cat="${esc(cat)}" value="${state.budgets?.[cat] || ''}" placeholder="No limit" style="width:130px;">
        </div>`).join('')}
      <button class="btn btn-primary" type="submit">Save Budgets</button>
    </form>
  `);
  $('#budgetsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = {};
    $$('[data-budget-cat]').forEach((inp) => { const v = parseFloat(inp.value); if (v > 0) next[inp.dataset.budgetCat] = v; });
    state.budgets = next; await persist(); closeModal(); toast('Budgets saved'); render();
  });
}

function openReminderModal() {
  openModal(`
    <div class="modal-head"><div class="card-title">Add Bill Reminder</div><button class="btn-icon" id="closeModalBtn">✕</button></div>
    <form id="remForm" class="form-grid">
      <div class="field"><label>Title</label><input class="form-input" id="rTitle" placeholder="e.g. House Rent, Bike EMI" required></div>
      <div class="form-row">
        <div class="field"><label>Amount (${state.settings.currency})</label><input class="form-input" id="rAmount" type="number" step="0.01" required></div>
        <div class="field"><label>Due Date</label><input class="form-input" id="rDate" type="date" value="${todayISO(3)}" required></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Category</label><select class="form-input" id="rCat">${state.categories.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
        <div class="field"><label>Account</label><select class="form-input" id="rAcc">${accountOptionsHtml(state.bankAccounts?.[0]?.id || 'bank')}</select></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Repeat</label><select class="form-input" id="rRec"><option value="monthly">Monthly</option><option value="once">One-time</option></select></div>
        <div class="field"><label>Alert Before Due (Days)</label><input class="form-input" id="rAlertDays" type="number" min="0" max="30" value="3" required></div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" id="rAlarm" checked> Alert daily from N days before till payment day (default: 3 days)</label>
      <button class="btn btn-primary" type="submit">Save Reminder</button>
    </form>
  `);
  $('#remForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const alertDaysBefore = Math.max(0, Math.min(30, parseInt($('#rAlertDays').value, 10) || 0));
    state.reminders.push({
      id: uid(), title: $('#rTitle').value.trim(), amount: parseFloat($('#rAmount').value),
      dueDate: $('#rDate').value, category: $('#rCat').value, account: $('#rAcc').value,
      recurrence: $('#rRec').value, alarmEnabled: $('#rAlarm').checked, alertDaysBefore, status: 'upcoming'
    });
    await persist(); closeModal(); toast(`Reminder saved (Alert: ${$('#rAlarm').checked ? `${alertDaysBefore}d before` : 'OFF'})`); render();
  });
}

function openReceivableModal() {
  openModal(`
    <div class="modal-head"><div class="card-title">Add Money to Receive</div><button class="btn-icon" id="closeModalBtn">✕</button></div>
    <form id="recForm" class="form-grid">
      <div class="field"><label>Source / Person</label><input class="form-input" id="rcSource" placeholder="e.g. Rahul" required></div>
      <div class="form-row">
        <div class="field"><label>Amount (${state.settings.currency})</label><input class="form-input" id="rcAmt" type="number" step="0.01" required></div>
        <div class="field"><label>Expected Date</label><input class="form-input" id="rcDate" type="date" value="${todayISO(5)}" required></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Note</label><input class="form-input" id="rcNote" placeholder="Optional"></div>
        <div class="field"><label>Alert Before Expected (Days)</label><input class="form-input" id="rcAlertDays" type="number" min="0" max="30" value="3" required></div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" id="rcAlertOn" checked> Alert daily from N days before till expected day (default: 3 days)</label>
      <button class="btn btn-primary" type="submit">Save</button>
    </form>
  `);
  $('#recForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const alertDaysBefore = Math.max(0, Math.min(30, parseInt($('#rcAlertDays').value, 10) || 0));
    state.receivables.push({
      id: uid(), source: $('#rcSource').value.trim(), totalAmount: parseFloat($('#rcAmt').value),
      receivedAmount: 0, expectedDate: $('#rcDate').value, status: 'pending', note: $('#rcNote').value.trim(),
      alertEnabled: $('#rcAlertOn').checked, alertDaysBefore, history: []
    });
    await persist(); closeModal(); toast(`Saved (Alert: ${$('#rcAlertOn').checked ? `${alertDaysBefore}d before` : 'OFF'})`); render();
  });
}

function openBillAlertModal(id) {
  const bill = state.reminders.find((r) => r.id === id);
  if (!bill) return;
  const alertOn = bill.alarmEnabled !== false;
  const alertDays = Number.isFinite(Number(bill.alertDaysBefore)) ? Math.max(0, Number(bill.alertDaysBefore)) : 3;
  openItemAlertModal({
    title: `Bill Alert — ${bill.title}`,
    subtext: `Due: ${formatMoney(bill.amount, state.settings.currency)} on ${bill.dueDate}`,
    enabled: alertOn,
    daysBefore: alertDays,
    onTest: (d) => `Bill Alert (${d === 0 ? 'DUE TODAY' : `starts ${d}d before`}): ${bill.title} (${formatMoney(bill.amount, state.settings.currency)}) · ${bill.dueDate}`,
    onSave: async (en, days) => {
      bill.alarmEnabled = en;
      bill.alertDaysBefore = days;
      await persist();
      closeModal();
      toast(en ? `Bill alert set: ${days === 0 ? 'on due day' : `from ${days}d before till due day`}` : `Bill alert turned off for ${bill.title}`);
      render();
    }
  });
}

function openReceivableAlertModal(id) {
  const rec = state.receivables.find((r) => r.id === id);
  if (!rec) return;
  const rem = Math.max(0, Number(rec.totalAmount) - Number(rec.receivedAmount));
  const alertOn = rec.alertEnabled !== false;
  const alertDays = Number.isFinite(Number(rec.alertDaysBefore)) ? Math.max(0, Number(rec.alertDaysBefore)) : 3;
  openItemAlertModal({
    title: `Owed Alert — ${rec.source}`,
    subtext: `Remaining: ${formatMoney(rem, state.settings.currency)} · Expected ${rec.expectedDate}`,
    enabled: alertOn,
    daysBefore: alertDays,
    onTest: (d) => `Owed to You (${d === 0 ? 'DUE TODAY' : `starts ${d}d before`}): ${rec.source} (${formatMoney(rem, state.settings.currency)}) · ${rec.expectedDate}`,
    onSave: async (en, days) => {
      rec.alertEnabled = en;
      rec.alertDaysBefore = days;
      await persist();
      closeModal();
      toast(en ? `Alert set: ${days === 0 ? 'on expected day' : `from ${days}d before till expected day`}` : `Alert turned off for ${rec.source}`);
      render();
    }
  });
}

function openItemAlertModal({ title, subtext, enabled, daysBefore, onTest, onSave }) {
  openModal(`
    <div class="modal-head">
      <div>
        <div class="card-title">${esc(title)}</div>
        <div class="card-sub">${esc(subtext)}</div>
      </div>
      <button class="btn-icon" id="closeModalBtn">✕</button>
    </div>
    <form id="itemAlertForm" class="form-grid">
      <label style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;background:var(--surface-2);border-radius:12px;font-size:13.5px;font-weight:700;cursor:pointer;">
        <span>Enable Alert</span>
        <input type="checkbox" id="iaEnabled" ${enabled ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
      </label>
      <div class="field">
        <label>Start alerting how many days before date? (Alerts daily until that day)</label>
        <input class="form-input" id="iaDays" type="number" min="0" max="30" value="${daysBefore}" required>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${[0, 1, 3, 5, 7, 10].map((d) => `<button type="button" class="freq-chip" data-ia-preset="${d}">${d === 0 ? 'Same Day' : `${d}d before`}</button>`).join('')}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" type="submit" style="flex:1;">Save Alert</button>
        <button class="btn btn-secondary" type="button" id="iaTestBtn">Test Alert</button>
      </div>
    </form>
  `);

  $$('[data-ia-preset]').forEach((b) => b.addEventListener('click', () => {
    haptic(8);
    $('#iaDays').value = b.dataset.iaPreset;
    $('#iaEnabled').checked = true;
  }));

  $('#iaTestBtn').addEventListener('click', () => {
    haptic(12);
    const d = parseInt($('#iaDays').value, 10) || 0;
    startAlarm(onTest(d), (text) => {
      $('#alarmBannerText').textContent = text;
      $('#alarmBanner').classList.remove('hidden');
    });
    toast('Test alarm triggered');
  });

  $('#itemAlertForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    haptic(12);
    const en = $('#iaEnabled').checked;
    const days = Math.max(0, Math.min(30, parseInt($('#iaDays').value, 10) || 0));
    await onSave(en, days);
  });
}

function openReceiptConfirmModal(id) {
  const rec = state.receivables.find((r) => r.id === id);
  if (!rec) return;
  const remaining = Math.max(0, Number(rec.totalAmount) - Number(rec.receivedAmount));
  openModal(`
    <div class="modal-head"><div class="card-title">Confirm Receipt — ${esc(rec.source)}</div><button class="btn-icon" id="closeModalBtn">✕</button></div>
    <form id="confirmRecForm" class="form-grid">
      <div class="card-sub">Remaining: <b>${formatMoney(remaining, state.settings.currency)}</b></div>
      <div class="field">
        <label>Receipt Type</label>
        <select class="form-input" id="crMode">
          <option value="full">Full Amount (${formatMoney(remaining, state.settings.currency)})</option>
          <option value="partial">Partial Amount</option>
        </select>
      </div>
      <div class="form-row">
        <div class="field"><label>Received Now</label><input class="form-input" id="crAmt" type="number" step="0.01" max="${remaining}" value="${remaining}" required></div>
        <div class="field"><label>Credited To</label><select class="form-input" id="crAcc">${accountOptionsHtml('upi')}</select></div>
      </div>
      <div class="field" id="crNextWrap" style="display:none;"><label>Expected date for remaining</label><input class="form-input" id="crNextDate" type="date" value="${todayISO(7)}"></div>
      <button class="btn btn-primary" type="submit">Confirm &amp; Credit</button>
    </form>
  `);
  $('#crMode').addEventListener('change', (e) => {
    const p = e.target.value === 'partial';
    $('#crNextWrap').style.display = p ? 'flex' : 'none';
    $('#crAmt').value = p ? Math.round(remaining / 2) : remaining;
  });
  $('#confirmRecForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amt = parseFloat($('#crAmt').value);
    const acc = $('#crAcc').value;
    if (!amt || amt <= 0) return;
    rec.receivedAmount = Number(rec.receivedAmount) + amt;
    if (rec.receivedAmount >= rec.totalAmount) { rec.receivedAmount = rec.totalAmount; rec.status = 'received'; }
    else { rec.status = 'partial'; rec.expectedDate = $('#crNextDate').value || rec.expectedDate; }
    rec.history.push({ date: todayISO(0), amount: amt, account: acc, nextDueDate: rec.expectedDate });
    state.transactions.push({
      id: uid(), date: todayISO(0), time: nowTime(), type: 'credit',
      amount: amt, category: 'Lending', account: acc, note: `Received from ${rec.source}`, createdAt: Date.now()
    });
    await persist(); closeModal(); toast('Receipt confirmed'); render();
  });
}

function openLoanModal() {
  openModal(`
    <div class="modal-head"><div class="card-title">Add Loan</div><button class="btn-icon" id="closeModalBtn">✕</button></div>
    <form id="loanForm" class="form-grid">
      <div class="field"><label>Loan Name</label><input class="form-input" id="lName" placeholder="e.g. Bike Loan" required></div>
      <div class="form-row">
        <div class="field"><label>Monthly EMI</label><input class="form-input" id="lEmi" type="number" step="0.01" required></div>
        <div class="field"><label>Total Months</label><input class="form-input" id="lMonths" type="number" min="1" required></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Paid EMIs</label><input class="form-input" id="lPaid" type="number" min="0" value="0" required></div>
        <div class="field"><label>Next EMI Date</label><input class="form-input" id="lDue" type="date" value="${todayISO(5)}" required></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Account</label><select class="form-input" id="lAcc">${accountOptionsHtml(state.bankAccounts?.[0]?.id || 'bank')}</select></div>
        <div class="field"><label>Alert Before Due (Days)</label><input class="form-input" id="lAlertDays" type="number" min="0" max="30" value="3" required></div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;">
        <input type="checkbox" id="lAlertOn" checked>
        Alert daily from N days before till payment day (default: 3 days)
      </label>
      <button class="btn btn-primary" type="submit">Save Loan</button>
    </form>
  `);
  $('#loanForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const emi = parseFloat($('#lEmi').value);
    const totalMonths = parseInt($('#lMonths').value, 10);
    const paidMonths = parseInt($('#lPaid').value, 10) || 0;
    const alertDaysBefore = Math.max(0, Math.min(30, parseInt($('#lAlertDays').value, 10) || 0));
    state.loans.push({
      id: uid(), name: $('#lName').value.trim(), totalAmount: emi * totalMonths,
      emiAmount: emi, totalMonths, paidMonths: Math.min(paidMonths, totalMonths),
      nextDueDate: $('#lDue').value, account: $('#lAcc').value,
      alertEnabled: $('#lAlertOn').checked,
      alertDaysBefore
    });
    await persist(); closeModal(); toast(`Loan added (Alert: ${$('#lAlertOn').checked ? `${alertDaysBefore}d before` : 'OFF'})`); render();
  });
}

function openLoanAlertModal(id) {
  const loan = state.loans.find((l) => l.id === id);
  if (!loan) return;
  const alertOn = loan.alertEnabled !== false;
  const alertDays = Number.isFinite(Number(loan.alertDaysBefore)) ? Math.max(0, Number(loan.alertDaysBefore)) : 3;

  openModal(`
    <div class="modal-head">
      <div>
        <div class="card-title">EMI Alert — ${esc(loan.name)}</div>
        <div class="card-sub">Next EMI: ${formatMoney(loan.emiAmount, state.settings.currency)} on ${loan.nextDueDate}</div>
      </div>
      <button class="btn-icon" id="closeModalBtn">✕</button>
    </div>
    <form id="loanAlertForm" class="form-grid">
      <label style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;background:var(--surface-2);border-radius:12px;font-size:13.5px;font-weight:700;cursor:pointer;">
        <span>Enable EMI Alert</span>
        <input type="checkbox" id="laEnabled" ${alertOn ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
      </label>
      <div class="field">
        <label>Start alerting how many days before due date? (Alerts daily until payment day)</label>
        <input class="form-input" id="laDays" type="number" min="0" max="30" value="${alertDays}" required>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${[0, 1, 3, 5, 7, 10].map((d) => `<button type="button" class="freq-chip" data-la-preset="${d}">${d === 0 ? 'Same Day' : `${d}d before`}</button>`).join('')}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" type="submit" style="flex:1;">Save Alert</button>
        <button class="btn btn-secondary" type="button" id="laTestBtn">Test Alert</button>
      </div>
    </form>
  `);

  $$('[data-la-preset]').forEach((b) => b.addEventListener('click', () => {
    $('#laDays').value = b.dataset.laPreset;
    $('#laEnabled').checked = true;
  }));

  $('#laTestBtn').addEventListener('click', () => {
    const d = parseInt($('#laDays').value, 10) || 0;
    const msg = `Loan EMI Alert (${d === 0 ? 'DUE TODAY' : `starts ${d}d before`}): ${loan.name} (${formatMoney(loan.emiAmount, state.settings.currency)}) · ${loan.nextDueDate}`;
    startAlarm(msg, (text) => {
      $('#alarmBannerText').textContent = text;
      $('#alarmBanner').classList.remove('hidden');
    });
    toast('Test EMI alarm triggered');
  });

  $('#loanAlertForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    loan.alertEnabled = $('#laEnabled').checked;
    loan.alertDaysBefore = Math.max(0, Math.min(30, parseInt($('#laDays').value, 10) || 0));
    await persist();
    closeModal();
    toast(loan.alertEnabled
      ? `Alert set: ${loan.alertDaysBefore === 0 ? 'on payment day' : `from ${loan.alertDaysBefore}d before till due day`}`
      : `EMI alert turned off for ${loan.name}`);
    render();
  });
}

function openGoalModal() {
  openModal(`
    <div class="modal-head"><div class="card-title">Add Savings Goal</div><button class="btn-icon" id="closeModalBtn">✕</button></div>
    <form id="goalForm" class="form-grid">
      <div class="field"><label>Goal Name</label><input class="form-input" id="gName" placeholder="e.g. Emergency Fund" required></div>
      <div class="form-row">
        <div class="field"><label>Target (${state.settings.currency})</label><input class="form-input" id="gTarget" type="number" step="any" min="1" required></div>
        <div class="field"><label>Already Saved</label><input class="form-input" id="gSaved" type="number" step="any" min="0" value="0" required></div>
      </div>
      <div class="field"><label>Target Date</label><input class="form-input" id="gDate" type="date" value="${todayISO(120)}" required></div>
      <button class="btn btn-primary" type="submit">Save Goal</button>
    </form>
  `);
  $('#goalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.goals.push({
      id: uid(), name: $('#gName').value.trim(), targetAmount: parseFloat($('#gTarget').value),
      savedAmount: parseFloat($('#gSaved').value) || 0, targetDate: $('#gDate').value
    });
    await persist(); closeModal(); toast('Goal added'); render();
  });
}

function openGoalDepositModal(id) {
  const g = state.goals.find((x) => x.id === id);
  if (!g) return;
  openModal(`
    <div class="modal-head"><div class="card-title">Add Savings — ${esc(g.name)}</div><button class="btn-icon" id="closeModalBtn">✕</button></div>
    <form id="goalDepForm" class="form-grid">
      <div class="field"><label>Amount (${state.settings.currency})</label><input class="form-input" id="gdAmt" type="number" step="any" min="1" required></div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" id="gdLogTx"> Also log as debit from account</label>
      <div class="field"><label>Account (if logging debit)</label><select class="form-input" id="gdAcc">${accountOptionsHtml(state.bankAccounts?.[0]?.id || 'bank')}</select></div>
      <button class="btn btn-primary" type="submit">Add to Goal</button>
    </form>
  `);
  $('#goalDepForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amt = parseFloat($('#gdAmt').value);
    if (!amt || amt <= 0) return;
    g.savedAmount = Number(g.savedAmount) + amt;
    if ($('#gdLogTx').checked) {
      state.transactions.push({
        id: uid(), date: todayISO(0), time: nowTime(), type: 'debit',
        amount: amt, category: 'Other', account: $('#gdAcc').value, note: `Savings: ${g.name}`, createdAt: Date.now()
      });
    }
    await persist(); closeModal(); toast(`Added ${formatMoney(amt, state.settings.currency)} to ${g.name}`); render();
  });
}

/* ==================== 30-SECOND ONBOARDING WIZARD ==================== */
function openOnboardingModal() {
  const cur = state.settings.currency;
  const firstBank = state.bankAccounts?.[0] || { name: 'HDFC Bank', openingBalance: 0, upiId: '' };
  openModal(`
    <div class="modal-head">
      <div>
        <div class="card-title">Welcome to Reelxmoney</div>
        <div class="card-sub">30-second quick setup · 100% offline &amp; private</div>
      </div>
      <button class="btn-icon" id="closeModalBtn">✕</button>
    </div>
    <form id="onboardForm" class="form-grid">
      <div class="field">
        <label>Your Name</label>
        <input class="form-input" id="obUserName" placeholder="e.g. Ayaan" value="${esc(state.settings.userName || '')}" required>
      </div>
      <div class="form-row">
        <div class="field">
          <label>Primary Bank</label>
          <input class="form-input" id="obBankName" placeholder="e.g. HDFC Bank" value="${esc(firstBank.name)}" required>
        </div>
        <div class="field">
          <label>Current Balance (${cur})</label>
          <input class="form-input" id="obBankBal" type="number" step="0.01" placeholder="e.g. 25000" value="${Number(firstBank.openingBalance) || ''}" required>
        </div>
      </div>
      <div class="form-row">
        <div class="field">
          <label>UPI Wallet (${cur})</label>
          <input class="form-input" id="obUpiStart" type="number" step="0.01" value="${Number(state.openingBalances.upi) || 0}">
        </div>
        <div class="field">
          <label>Cash in Hand (${cur})</label>
          <input class="form-input" id="obCashStart" type="number" step="0.01" value="${Number(state.openingBalances.cash) || 0}">
        </div>
      </div>
      <div class="field">
        <label>Your UPI ID (optional, for Receive QR &amp; Split Bill)</label>
        <input class="form-input" id="obUpiId" placeholder="yourname@okhdfcbank" value="${esc(firstBank.upiId || state.settings.userUpiId || '')}">
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--muted);">
        <input type="checkbox" id="obFreshStart">
        Start with clean slate (remove sample demo entries)
      </label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" type="submit" style="flex:1;">Start Tracking</button>
        <button class="btn btn-secondary" type="button" id="obSkipBtn">Skip · Try Demo</button>
      </div>
    </form>
  `);

  $('#obSkipBtn').addEventListener('click', async () => {
    state.settings.onboardingDone = true;
    await persist();
    closeModal();
    toast('Demo ready — tap any card or mic to try!');
  });

  $('#onboardForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const userName = $('#obUserName').value.trim();
    const bankName = $('#obBankName').value.trim() || 'Primary Bank';
    const bankBal = parseFloat($('#obBankBal').value) || 0;
    const upiBal = parseFloat($('#obUpiStart').value) || 0;
    const cashBal = parseFloat($('#obCashStart').value) || 0;
    const upiId = $('#obUpiId').value.trim() || `${userName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user'}@upi`;
    const fresh = $('#obFreshStart').checked;

    if (fresh) {
      const keepTheme = state.settings.theme;
      state = createEmptyState();
      state.settings.theme = keepTheme;
    }
    state.settings.userName = userName;
    state.settings.userUpiName = userName;
    state.settings.userUpiId = upiId;
    state.settings.onboardingDone = true;
    state.openingBalances.upi = upiBal;
    state.openingBalances.cash = cashBal;

    if (state.bankAccounts.length) {
      state.bankAccounts[0].name = bankName;
      state.bankAccounts[0].openingBalance = bankBal;
      state.bankAccounts[0].upiId = upiId;
    } else {
      state.bankAccounts.push({ id: uid(), name: bankName, upiId, last4: '', openingBalance: bankBal });
    }
    await persist();
    updateProfileAvatar();
    closeModal();
    toast(`Welcome, ${userName}! Your balances are ready.`);
    render();
  });
}

function setupTabSwipe() {
  const SWIPE_VIEWS = ['home', 'statement', 'analytics', 'calendar', 'loans'];
  const el = $('#appContent');
  if (!el) return;
  let startX = 0;
  let startY = 0;
  let active = false;

  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    if (e.target.closest('input, textarea, select, .table-wrap, .wallet-stack')) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    active = true;
  }, { passive: true });

  el.addEventListener('touchend', (e) => {
    if (!active || !e.changedTouches.length) return;
    active = false;
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;
    if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const idx = SWIPE_VIEWS.indexOf(currentView);
    if (idx === -1) return;
    const nextIdx = dx < 0 ? idx + 1 : idx - 1;
    if (nextIdx >= 0 && nextIdx < SWIPE_VIEWS.length) {
      setView(SWIPE_VIEWS[nextIdx]);
    }
  }, { passive: true });
}

/* ==================== BOOTSTRAP ==================== */
async function init() {
  state = await loadState();

  // Merge any transactions saved directly from Android Home Screen Widgets (Voice / Quick Entry)
  try {
    if (window.ReelxAndroid?.consumePendingTransactions) {
      const rawPending = window.ReelxAndroid.consumePendingTransactions();
      if (rawPending) {
        const list = JSON.parse(rawPending);
        if (Array.isArray(list) && list.length) {
          for (const item of list) {
            state.transactions.push({
              id: item.id || uid(),
              date: item.date || todayISO(0),
              time: item.time || nowTime(),
              type: item.type || 'debit',
              amount: Number(item.amount) || 0,
              category: item.category || 'Other',
              account: item.account || 'upi',
              note: item.note || 'Saved from Widget',
              createdAt: item.createdAt || Date.now()
            });
          }
          await persist();
          toast(`Synced ${list.length} widget entry(s)`);
        }
      }
    }
  } catch (_) {}

  applyTheme();
  updateLockUI();

  // Ensure Android widget has latest balances immediately on app open
  try {
    if (window.ReelxAndroid?.syncWidgetNumbers) {
      const bal = computeBalances(state);
      window.ReelxAndroid.syncWidgetNumbers(
        Number(bal.total) || 0,
        Number(bal.bankTotal) || 0,
        Number(bal.upi) || 0,
        Number(bal.cash) || 0,
        state.settings.currency || '₹'
      );
    }
  } catch (_) {}

  if (state.settings.pinCode) showPinLock();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('#installPwaBtn')?.classList.remove('hidden');
  });
  $('#installPwaBtn')?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $('#installPwaBtn').classList.add('hidden');
  });

  const qs = new URLSearchParams(location.search);
  const wMode = qs.get('widget');
  if (wMode === '1' || wMode === 'quick' || wMode === 'voice') {
    document.body.classList.add('widget-mode');
  }
  const initView = qs.get('view');
  if (initView && VIEW_TITLES[initView]) {
    currentView = initView;
    $('#viewTitle').textContent = VIEW_TITLES[initView];
    $$('[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === initView));
  }
  const initPlan = qs.get('plan');
  if (initPlan) planTab = initPlan;

  // Auto UPI SMS Tracking (?sms=...&auto=1) & Android Share Target
  const incomingSms = qs.get('sms') || qs.get('sms_title');
  const autoSaveSms = qs.get('auto') === '1';

  $$('#pinPad button').forEach((b) => b.addEventListener('click', () => handlePinTap(b.dataset.pin)));
  $('#lockNowBtn')?.addEventListener('click', showPinLock);

  $$('[data-view]').forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.view)));
  $('#addTxBtn')?.addEventListener('click', () => openTxModal());
  $('#fabAddBtn')?.addEventListener('click', () => openTxModal());
  $('#profileAvatarBtn')?.addEventListener('click', () => setView('settings'));

  updateProfileAvatar();

  // Re-verify balance automatically when returning from UPI app after Scan & Pay
  const checkPendingUpi = () => {
    if (document.visibilityState === 'visible' && pendingUpiPayment) {
      const p = pendingUpiPayment;
      pendingUpiPayment = null;
      openPostPaymentVerifyModal(p);
    }
  };
  document.addEventListener('visibilitychange', checkPendingUpi);
  window.addEventListener('focus', checkPendingUpi);
  $('#themeToggleBtn').addEventListener('click', async () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    await persist();
  });
  $('#widgetModeBtn').addEventListener('click', () => {
    document.body.classList.toggle('widget-mode');
    setView('home');
    toast(document.body.classList.contains('widget-mode') ? 'Mini Widget Mode' : 'Full Mode');
  });
  $('#payAlarmNowBtn')?.addEventListener('click', async () => {
    haptic(16);
    const target = activeAlarmTarget;
    activeAlarmTarget = null;
    stopAlarm();
    $('#alarmBanner').classList.add('hidden');
    $('#payAlarmNowBtn')?.classList.add('hidden');
    if (target?.kind === 'loan') await payLoanEMI(target.id);
    else if (target?.kind === 'reminder') await payReminder(target.id);
    else if (target?.kind === 'receivable') openReceiptConfirmModal(target.id);
  });
  $('#stopAlarmBtn').addEventListener('click', () => {
    stopAlarm();
    activeAlarmTarget = null;
    $('#alarmBanner').classList.add('hidden');
    $('#payAlarmNowBtn')?.classList.add('hidden');
  });
  $('#modalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('#modalBackdrop')) closeModal();
  });

  $('#voiceBtn').addEventListener('click', () => triggerDirectVoiceSave($('#voiceBtn'), null));

  render();
  setupTabSwipe();
  if (incomingSms) {
    await autoLogFromSmsText(incomingSms, autoSaveSms);
    history.replaceState({}, '', location.pathname);
  }
  if (wMode === 'voice') {
    setTimeout(() => $('#homeVoiceWidgetBtn')?.click(), 300);
  }
  const initModal = qs.get('modal');
  if (initModal === 'split') {
    openSplitBillModal();
  } else if (initModal === 'sms' || initModal === 'manual') {
    openTxModal({ initialTab: initModal });
  } else if (!state.settings.onboardingDone && !wMode && !incomingSms) {
    setTimeout(() => openOnboardingModal(), 250);
  }
  checkDueAlarms();
  checkEveningNudge();

  // Auto-sync any pending offline changes when internet reconnects
  window.addEventListener('online', async () => {
    if (!isCloudConfigured() || !getCloudSession() || !hasPendingCloudSync()) return;
    try {
      const res = await pushCloudState(state);
      if (res?.ok) {
        state.settings.lastBackupAt = res.syncedAt;
        await saveState(state);
        toast('Back online — data synced to cloud');
      }
    } catch (_) {}
  });
  if (navigator.onLine && isCloudConfigured() && getCloudSession() && hasPendingCloudSync()) {
    pushCloudState(state).then(async (res) => {
      if (res?.ok) {
        state.settings.lastBackupAt = res.syncedAt;
        await saveState(state);
      }
    }).catch(() => {});
  }
}

init();
