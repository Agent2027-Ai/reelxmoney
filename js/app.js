import {
  loadState, saveState, createEmptyState, createSampleState, normalizeState,
  computeBalances, formatMoney, uid, todayISO, nowTime
} from './db.js';
import { startVoiceCapture, parseVoiceCommand, parseBankSMS } from './voice.js';
import { exportPDF, exportWord, exportExcel } from './export.js';
import { startAlarm, stopAlarm, requestNotificationPermission } from './alarm.js';
import { downloadLocalBackup, parseBackupFile } from './backup.js';
import { renderQrSVG, shareQrCard } from './qr.js';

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
let planTab = 'bills'; // 'bills' | 'receivables' | 'loans' | 'goals'
let homeHistoryDate = '';
let showHomeHistoryPicker = false;
let quickType = 'debit';
let quickAccount = 'upi';
let lastVoiceSaved = null;
let activeCameraStream = null;
let alarmCheckedToday = false;
let deferredInstallPrompt = null;
let pinEntry = '';

const CHART_COLORS = ['#0f766e', '#2563eb', '#d97706', '#e11d48', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#475569'];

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

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2600);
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
  if (state.settings.emailVerified && state.settings.backupFrequency && state.settings.backupFrequency !== 'manual') {
    state.settings.lastBackupAt = new Date().toISOString();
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
  const theme = state.settings.theme || 'light';
  document.documentElement.setAttribute('data-theme', theme);
  $('#themeToggleBtn').textContent = theme === 'dark' ? 'Light Mode' : 'Dark Mode';
}

function updateDueBadge() {
  const dueCount = state.reminders.filter((r) => r.status !== 'paid' && r.dueDate <= todayISO(3)).length;
  const badge = $('#dueBadge');
  if (dueCount > 0) {
    badge.textContent = dueCount;
    badge.style.display = 'inline-block';
  } else {
    badge.style.display = 'none';
  }
}

function checkDueAlarms() {
  if (alarmCheckedToday) return;
  const today = todayISO(0);
  const dueNow = state.reminders.filter((r) => r.status !== 'paid' && r.alarmEnabled && r.dueDate <= today);
  if (dueNow.length) {
    alarmCheckedToday = true;
    const first = dueNow[0];
    const msg = `Payment Due: ${first.title} (${formatMoney(first.amount, state.settings.currency)}) due ${first.dueDate}`;
    startAlarm(msg, (text) => {
      $('#alarmBannerText').textContent = text;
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
  let running = accFilter
    ? (state.bankAccounts?.find((b) => b.id === accFilter)?.openingBalance ?? Number(state.openingBalances[accFilter]) ?? 0)
    : (banksOpening + Number(state.openingBalances.bank) + Number(state.openingBalances.upi) + Number(state.openingBalances.cash));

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
    enriched.push({ ...tx, runningBalance: running });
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
        String(r.amount).includes(q)
      );
    }
  }
  return rows;
}

/* ==================== SHARED WALLET LIST ==================== */
function renderTxList(rows, showBalance = true) {
  const cur = state.settings.currency;
  if (!rows.length) return '<p class="card-sub">No transactions yet.</p>';
  return `
    <div class="tx-list">
      ${rows.map((r) => {
        const cls = r.type === 'debit' ? 'amt-debit' : 'amt-credit';
        const sign = r.type === 'debit' ? '-' : '+';
        const mode = accountLabel(r.account);
        const badge = (r.category || 'TX').slice(0, 2).toUpperCase();
        return `
          <div class="tx-item" data-open-tx="${r.id}" title="Click to edit or delete">
            <div class="tx-left">
              <div class="tx-dot ${r.type}">${badge}</div>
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

function setView(view) {
  currentView = view;
  $('#viewTitle').textContent = VIEW_TITLES[view] || 'reelxmoney';
  $$('[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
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
function renderHome(root) {
  const bal = computeBalances(state);
  const cur = state.settings.currency;
  const today = todayISO(0);
  const hidden = Boolean(state.settings.hideBalances);

  const todayDebits = state.transactions
    .filter((t) => t.date === today && t.type === 'debit')
    .reduce((s, t) => s + Number(t.amount), 0);

  const recent = homeHistoryDate
    ? getLedgerRows({ from: homeHistoryDate, to: homeHistoryDate })
    : getLedgerRows().slice(0, 10);
  const histDebit = recent.filter((r) => r.type === 'debit').reduce((s, r) => s + Number(r.amount), 0);
  const histCredit = recent.filter((r) => r.type === 'credit').reduce((s, r) => s + Number(r.amount), 0);

  const stackedBanks = (state.bankAccounts || []).map((b, i) => `
    <div class="phys-card phys-bank tone-${i % 3}" data-bank-qr="${esc(b.upiId)}" title="Tap to show ${esc(b.name)} Receive QR">
      <div>
        <span class="phys-bank-name">${esc(b.name)}</span>
        ${b.last4 ? `<span class="phys-bank-num">•••• ${esc(b.last4)}</span>` : ''}
      </div>
      <div class="phys-bank-bal">${maskMoney(bal.banks[b.id] || 0, cur)}</div>
    </div>`).join('');

  const chipSvg = `<svg width="28" height="21" viewBox="0 0 26 20" fill="none" style="color:#e5c158;flex-shrink:0;">
    <rect x="1" y="1" width="24" height="18" rx="3.5" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.2"/>
    <path d="M9 1v18M17 1v18M1 7h8M17 7h8M1 13h8M17 13h8" stroke="currentColor" stroke-opacity="0.45" stroke-width="1"/>
  </svg>`;

  root.innerHTML = `
    <section class="wallet-stack">
      ${stackedBanks}
      <div class="phys-card phys-vault">
        <div class="vault-head">
          <div>
            <div class="vault-lbl">
              Total Combined Balance
              <button class="privacy-btn" id="togglePrivacyBtn">${hidden ? 'Show' : 'Hide'}</button>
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

    <div class="action-strip">
      <button class="action-pill" id="qaScan">
        <svg class="ico" viewBox="0 0 24 24"><path d="M4 8V6a2 2 0 0 1 2-2h2m8 0h2a2 2 0 0 1 2 2v2m0 8v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10"/></svg>
        Scan &amp; Pay
      </button>
      <button class="action-pill" id="qaReceive">
        <svg class="ico" viewBox="0 0 24 24"><path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 3h2m2 0h2m-6 3h6m-4-6h4"/></svg>
        Receive QR
      </button>
      <button class="action-pill" id="qaSplit">
        <svg class="ico" viewBox="0 0 24 24"><path d="M5 12h14M12 6h.01M12 18h.01" stroke-width="2.2"/></svg>
        Split Bill
      </button>
      <button class="action-pill" id="qaHistory">
        <svg class="ico" viewBox="0 0 24 24"><path d="M12 8v4l3 2m6-2a9 9 0 1 1-2.6-6.4L21 8"/></svg>
        History
      </button>
    </div>

    <section class="card" id="homeRecentCard">
      <div class="card-header">
        <div>
          <div class="card-title">${homeHistoryDate ? `History · ${homeHistoryDate}` : 'Recent Activity'}</div>
          <div class="card-sub">${homeHistoryDate
            ? `${recent.length} transaction(s) · Debited <b class="amt-debit">${formatMoney(histDebit, cur)}</b> · Credited <b class="amt-credit">${formatMoney(histCredit, cur)}</b>`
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
    homeHistoryDate = e.target.value;
    renderHome(root);
  });
  $('#clearHomeHistBtn')?.addEventListener('click', () => {
    homeHistoryDate = '';
    showHomeHistoryPicker = false;
    renderHome(root);
  });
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
        <input id="fSearch" class="form-input" type="text" placeholder="Search note, category, or amount..." value="${esc(statementFilter.search)}" style="flex:1;min-width:180px;">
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
          <option value="debit" ${statementFilter.type === 'debit' ? 'selected' : ''}>Expense (Debit)</option>
          <option value="credit" ${statementFilter.type === 'credit' ? 'selected' : ''}>Income (Credit)</option>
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
          Out: <b class="amt-debit">${formatMoney(totalDebit, cur)}</b> ·
          In: <b class="amt-credit">${formatMoney(totalCredit, cur)}</b> ·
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

  $('#fSearch').addEventListener('input', (e) => { statementFilter.search = e.target.value; renderStatement(root); });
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
    accountLabel: statementFilter.account.toUpperCase(),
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
  if (!rows.length) return '<p class="card-sub">No matching transactions.</p>';
  return `
    <div class="table-wrap">
      <table class="statement">
        <thead>
          <tr><th>Date</th><th>Particulars</th><th>Mode</th><th class="text-right">Debit</th><th class="text-right">Credit</th><th class="text-right">Balance</th></tr>
        </thead>
        <tbody>
          ${rows.map((r) => {
            const mode = accountLabel(r.account);
            return `<tr data-open-tx="${r.id}" style="cursor:pointer;">
              <td style="white-space:nowrap;">${r.date}${r.time ? `<div class="card-sub">${formatTime12(r.time)}</div>` : ''}</td>
              <td><b>${esc(r.category)}</b>${r.note ? `<div class="card-sub">${esc(r.note)}</div>` : ''}</td>
              <td><span class="pill">${esc(mode)}</span></td>
              <td class="text-right amt-debit">${r.type === 'debit' ? formatMoney(r.amount, cur) : ''}</td>
              <td class="text-right amt-credit">${r.type === 'credit' ? formatMoney(r.amount, cur) : ''}</td>
              <td class="text-right" style="font-weight:700;font-variant-numeric:tabular-nums;">${formatMoney(r.runningBalance, cur)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderDailyGrouped(byDay) {
  const cur = state.settings.currency;
  if (!byDay.size) return '<p class="card-sub">No matching transactions.</p>';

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
  const w = 320;
  const h = 136;
  const barW = Math.min(24, Math.floor((w - 20) / days.length) - 6);
  const gap = Math.floor((w - 20 - barW * days.length) / Math.max(1, days.length - 1));

  const bars = days.map((d, i) => {
    const val = byDay[d];
    const bh = Math.max(6, Math.round((val / maxVal) * 86));
    const x = 10 + i * (barW + (days.length > 1 ? gap : 0));
    const y = 104 - bh;
    const lbl = d.slice(8);
    return `
      <rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="4" fill="var(--primary)">
        <title>${d}: ${formatMoney(val, cur)}</title>
      </rect>
      <text x="${x + barW / 2}" y="122" text-anchor="middle" fill="var(--muted)" font-size="10">${lbl}</text>`;
  }).join('');

  return `
    <div>
      <div class="card-sub" style="margin-bottom:6px;">Daily Spend Trend (peak ${formatMoney(maxVal, cur)})</div>
      <svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" aria-label="Daily spend trend chart">
        <line x1="8" y1="104" x2="${w - 8}" y2="104" stroke="var(--border)" stroke-width="1"/>
        ${bars}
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
    debits = state.transactions.filter((t) => t.type === 'debit' && t.date === analyticsDate);
    pickerHtml = `<input id="anDatePick" type="date" class="form-input" value="${analyticsDate}" style="width:auto;padding:5px 10px;font-size:13px;">`;
  } else if (analyticsPeriod === 'weekly') {
    const endDt = new Date(analyticsDate + 'T00:00:00');
    const startDt = new Date(endDt);
    startDt.setDate(endDt.getDate() - 6);
    const startDay = `${startDt.getFullYear()}-${String(startDt.getMonth() + 1).padStart(2, '0')}-${String(startDt.getDate()).padStart(2, '0')}`;
    periodLabel = `Week: ${startDay} to ${analyticsDate}`;
    debits = state.transactions.filter((t) => t.type === 'debit' && t.date >= startDay && t.date <= analyticsDate);
    pickerHtml = `<input id="anDatePick" type="date" class="form-input" value="${analyticsDate}" title="Pick week ending date" style="width:auto;padding:5px 10px;font-size:13px;">`;
  } else if (analyticsPeriod === 'monthly') {
    const monthPrefix = `${analyticsYear}-${String(analyticsMonth + 1).padStart(2, '0')}`;
    periodLabel = `${months[analyticsMonth]} ${analyticsYear}`;
    debits = state.transactions.filter((t) => t.type === 'debit' && t.date.startsWith(monthPrefix));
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
    debits = state.transactions.filter((t) => t.type === 'debit' && t.date.startsWith(yrPrefix));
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

  root.innerHTML = `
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
                <span style="display:flex;align-items:center;gap:6px;">
                  <span class="legend-dot" style="background:${CHART_COLORS[i % CHART_COLORS.length]};"></span>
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

  root.innerHTML = `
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
      ${renderTxList(dayTxs, false)}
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
      ${state.reminders.length ? state.reminders.map((r) => `
        <div class="plan-card" style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-weight:700;font-size:14.5px;">${esc(r.title)} <span class="pill">${esc(r.category)}</span> ${r.alarmEnabled ? '<span class="pill pill-warn">Alarm</span>' : ''}</div>
              <div class="card-sub">Due ${r.dueDate} · ${r.recurrence} · ${r.account.toUpperCase()}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="amt-debit">${formatMoney(r.amount, cur)}</span>
              ${r.status !== 'paid' ? `<button class="btn btn-success btn-sm" data-pay-rem="${r.id}">Pay</button>` : '<span class="pill pill-credit">Paid</span>'}
              <button class="btn-ghost btn-sm" data-del-rem="${r.id}">Remove</button>
            </div>
          </div>
        </div>`).join('') : '<p class="card-sub">No upcoming bills added.</p>'}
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
        return `
          <div class="plan-card" style="margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
              <div>
                <div style="font-weight:700;font-size:14.5px;">${esc(r.source)} <span class="pill ${pillCls}">${r.status.toUpperCase()}</span></div>
                <div class="card-sub">Expected till ${r.expectedDate}${r.note ? ` · ${esc(r.note)}` : ''}</div>
              </div>
              <div style="text-align:right;">
                <div style="font-size:12.5px;color:var(--muted);">Received ${formatMoney(r.receivedAmount, cur)} / ${formatMoney(r.totalAmount, cur)}</div>
                <div style="font-weight:700;color:${rem > 0 ? 'var(--warn)' : 'var(--credit)'};">Left ${formatMoney(rem, cur)}</div>
              </div>
            </div>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
              ${r.status !== 'received' ? `<button class="btn btn-success btn-sm" data-confirm-rec="${r.id}">Confirm Receipt</button>` : ''}
              <button class="btn-ghost btn-sm" data-del-rec="${r.id}">Remove</button>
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
          return `
            <div class="plan-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <div style="font-weight:700;">${esc(l.name)}</div>
                <span class="pill">${l.paidMonths}/${l.totalMonths} EMIs</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;">
                <div><span class="card-sub">Time Left</span><div style="font-weight:700;">${remMonths} months</div></div>
                <div><span class="card-sub">Remaining</span><div class="amt-debit">${formatMoney(remAmt, cur)}</div></div>
                <div><span class="card-sub">EMI</span><div style="font-weight:700;">${formatMoney(l.emiAmount, cur)}</div></div>
                <div><span class="card-sub">Next Due</span><div style="font-weight:700;">${l.nextDueDate}</div></div>
              </div>
              <div style="display:flex;gap:8px;justify-content:flex-end;">
                ${remMonths > 0 ? `<button class="btn btn-primary btn-sm" data-pay-loan="${l.id}">Pay EMI</button>` : '<span class="pill pill-credit">Paid Off</span>'}
                <button class="btn-ghost btn-sm" data-del-loan="${l.id}">Remove</button>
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
    <div>
      <div class="tabs">
        <button class="tab-btn ${planTab === 'bills' ? 'active' : ''}" data-ptab="bills">Bills</button>
        <button class="tab-btn ${planTab === 'receivables' ? 'active' : ''}" data-ptab="receivables">To Receive</button>
        <button class="tab-btn ${planTab === 'loans' ? 'active' : ''}" data-ptab="loans">Loans</button>
        <button class="tab-btn ${planTab === 'goals' ? 'active' : ''}" data-ptab="goals">Goals</button>
      </div>
    </div>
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

  $$('[data-pay-rem]').forEach((b) => b.addEventListener('click', () => payReminder(b.dataset.payRem)));
  $$('[data-del-rem]').forEach((b) => b.addEventListener('click', async () => {
    state.reminders = state.reminders.filter((r) => r.id !== b.dataset.delRem);
    await persist(); render();
  }));
  $$('[data-confirm-rec]').forEach((b) => b.addEventListener('click', () => openReceiptConfirmModal(b.dataset.confirmRec)));
  $$('[data-del-rec]').forEach((b) => b.addEventListener('click', async () => {
    state.receivables = state.receivables.filter((r) => r.id !== b.dataset.delRec);
    await persist(); render();
  }));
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
function renderSettings(root) {
  const s = state.settings;
  const bal = computeBalances(state);
  const cur = s.currency;
  const freq = s.backupFrequency || 'instant';
  const baseUrl = location.origin.includes('localhost')
    ? 'https://agent2027-ai.github.io/reelxmoney/'
    : `${location.origin}${location.pathname}`;
  const autoSmsUrl = `${baseUrl}?auto=1&sms=`;

  root.innerHTML = `
    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Account &amp; Verified Email Sync</div>
          <div class="card-sub">Verify your email to enable automatic data sync &amp; backup (no Google OAuth required)</div>
        </div>
        <span class="pill ${s.emailVerified ? 'pill-credit' : 'pill-warn'}">${s.emailVerified ? '✓ Verified' : 'Not Verified'}</span>
      </div>
      <form id="emailVerifyForm" class="form-grid" style="gap:10px;">
        <div class="form-row">
          <div class="field">
            <label>Email Address</label>
            <input class="form-input" id="userEmailInput" type="email" placeholder="you@gmail.com" value="${esc(s.userEmail || '')}" required>
          </div>
          <div class="field" id="otpFieldWrap" style="display:none;">
            <label>Enter 6-Digit Verification Code</label>
            <input class="form-input" id="emailOtpInput" type="text" inputmode="numeric" maxlength="6" placeholder="6-digit code">
          </div>
        </div>
        <div id="otpHint" class="card-sub hidden" style="color:var(--primary);font-weight:600;"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" type="button" id="sendOtpBtn">${s.emailVerified ? 'Change / Re-verify Email' : 'Send Verification Code'}</button>
          <button class="btn btn-success btn-sm hidden" type="submit" id="confirmOtpBtn">Verify &amp; Enable Sync</button>
        </div>
      </form>

      <hr style="border:none;border-top:1px solid var(--border);margin:16px 0;">

      ${s.emailVerified ? `
      <div class="form-grid" style="gap:10px;">
        <div class="form-row">
          <div class="field">
            <label>Auto-Sync Schedule (${esc(s.userEmail)})</label>
            <select class="form-input" id="backupFreq">
              <option value="instant" ${freq === 'instant' ? 'selected' : ''}>Instant (Every Entry)</option>
              <option value="daily" ${freq === 'daily' ? 'selected' : ''}>Daily</option>
              <option value="weekly" ${freq === 'weekly' ? 'selected' : ''}>Weekly</option>
              <option value="monthly" ${freq === 'monthly' ? 'selected' : ''}>Monthly</option>
              <option value="manual" ${freq === 'manual' ? 'selected' : ''}>Manual Only</option>
            </select>
          </div>
          <div class="field" style="justify-content:flex-end;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-primary btn-sm" id="syncNowBtn">Sync Now</button>
              <button class="btn btn-secondary btn-sm" id="restoreEmailSyncBtn">Restore Synced</button>
            </div>
          </div>
        </div>
        <div class="card-sub">
          Local Save: <b>${s.lastLocalSaveAt ? new Date(s.lastLocalSaveAt).toLocaleString() : 'Up to date'}</b> ·
          Email Sync: <b>${s.lastBackupAt ? new Date(s.lastBackupAt).toLocaleString() : 'Ready'}</b>
        </div>
      </div>` : `<div class="card-sub">Verify your email above to unlock automatic sync &amp; restore.</div>`}
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Linked Bank Accounts (Combined: ${formatMoney(bal.bankTotal, cur)})</div>
          <div class="card-sub">Add multiple bank accounts with opening balance &amp; linked UPI ID for direct QR payments</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
        ${state.bankAccounts.length ? state.bankAccounts.map((b) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--border);border-radius:10px;gap:8px;flex-wrap:wrap;">
            <div>
              <div style="font-weight:700;font-size:14px;">${esc(b.name)}${b.last4 ? ` · XX${esc(b.last4)}` : ''}</div>
              <div class="card-sub">${esc(b.upiId)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-weight:700;color:var(--primary);">${formatMoney(bal.banks[b.id] || 0, cur)}</span>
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
            <div class="card-title">Messages / SMS Permission</div>
            <div class="card-sub">Allow instant auto-updates for every online UPI &amp; bank transaction</div>
          </div>
          <span class="pill ${s.msgPermissionGranted ? 'pill-credit' : 'pill-warn'}">${s.msgPermissionGranted ? 'Enabled' : 'Not Enabled'}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <button class="btn btn-primary btn-sm" id="grantMsgPermBtn">${s.msgPermissionGranted ? 'Permission Active' : 'Allow Messages Access'}</button>
          <button class="btn btn-secondary btn-sm" id="testAutoSmsBtn">Test Instant Update</button>
          <button class="btn btn-secondary btn-sm" id="copyAutoUrlBtn">Copy Shortcut URL</button>
        </div>
        <div class="card-sub" style="font-size:12px;">On Android APK, opens Notification/Messages Access so Bank &amp; UPI alerts auto-log 100% locally.</div>
      </section>

      <section class="card">
        <div class="card-title" style="margin-bottom:8px;">Appearance &amp; PIN Lock</div>
        <div class="seg-group" style="width:100%;display:grid;grid-template-columns:1fr 1fr;margin-bottom:12px;">
          <button class="seg-btn ${s.theme !== 'dark' ? 'active' : ''}" id="setLightBtn">Light Mode</button>
          <button class="seg-btn ${s.theme === 'dark' ? 'active' : ''}" id="setDarkBtn">Dark Mode</button>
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
        <div class="card-title" style="margin-bottom:10px;">Categories &amp; Local Backup</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
          ${state.categories.map((c) => `<span class="pill">${esc(c)} <button data-del-cat="${esc(c)}" style="margin-left:4px;color:var(--debit);">×</button></span>`).join('')}
        </div>
        <form id="addCatForm" style="display:flex;gap:8px;margin-bottom:12px;">
          <input class="form-input" id="newCatInput" placeholder="New category" required>
          <button class="btn btn-secondary btn-sm" type="submit">Add</button>
        </form>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-secondary btn-sm" id="localExportPdfBtn">Export PDF</button>
          <button class="btn btn-secondary btn-sm" id="localExportExcelBtn">Export Excel</button>
          <button class="btn btn-secondary btn-sm" id="localExportBtn">Export JSON</button>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            Restore JSON
            <input type="file" id="localImportInput" accept=".json" style="display:none;">
          </label>
          <button class="btn btn-secondary btn-sm" id="loadDemoBtn">Demo Data</button>
          <button class="btn btn-danger btn-sm" id="clearAllBtn">Reset All</button>
        </div>
      </section>
    </div>
  `;

  let generatedOtp = '';
  $('#sendOtpBtn').addEventListener('click', () => {
    const email = $('#userEmailInput').value.trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('Enter a valid email address');
    generatedOtp = String(Math.floor(100000 + Math.random() * 900000));
    $('#otpFieldWrap').style.display = 'flex';
    $('#confirmOtpBtn').classList.remove('hidden');
    const hint = $('#otpHint');
    hint.textContent = `Verification code for ${email}: ${generatedOtp} (offline mode)`;
    hint.classList.remove('hidden');
    toast(`Verification code: ${generatedOtp}`);
  });
  $('#emailVerifyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#emailOtpInput').value.trim();
    if (!generatedOtp || code !== generatedOtp) return toast('Incorrect verification code');
    state.settings.userEmail = $('#userEmailInput').value.trim();
    state.settings.emailVerified = true;
    state.settings.lastBackupAt = new Date().toISOString();
    await persist();
    toast(`Email verified & sync enabled: ${state.settings.userEmail}`);
    renderSettings(root);
  });

  $('#backupFreq')?.addEventListener('change', async (e) => {
    state.settings.backupFrequency = e.target.value;
    await persist();
    toast(`Auto-sync schedule: ${e.target.value}`);
  });
  $('#syncNowBtn')?.addEventListener('click', async () => {
    state.settings.lastBackupAt = new Date().toISOString();
    await persist();
    try { localStorage.setItem(`reelx_email_sync_${state.settings.userEmail}`, JSON.stringify(state)); } catch (_) {}
    toast(`Synced for ${state.settings.userEmail}`);
    renderSettings(root);
  });
  $('#restoreEmailSyncBtn')?.addEventListener('click', async () => {
    const raw = localStorage.getItem(`reelx_email_sync_${state.settings.userEmail}`);
    if (!raw) return toast('No saved sync snapshot found for this email');
    state = normalizeState(JSON.parse(raw));
    await persist();
    toast(`Restored synced data for ${state.settings.userEmail}`);
    render();
  });

  $('#grantMsgPermBtn').addEventListener('click', async () => {
    if (window.ReelxAndroid?.openNotificationAccess) {
      window.ReelxAndroid.openNotificationAccess();
    } else {
      await requestNotificationPermission();
    }
    state.settings.msgPermissionGranted = true;
    await persist();
    toast('Messages / Notification permission enabled');
    renderSettings(root);
  });

  $('#setLightBtn').addEventListener('click', async () => { state.settings.theme = 'light'; applyTheme(); await persist(); renderSettings(root); });
  $('#setDarkBtn').addEventListener('click', async () => { state.settings.theme = 'dark'; applyTheme(); await persist(); renderSettings(root); });

  $('#copyAutoUrlBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(autoSmsUrl); toast('Shortcut URL copied'); }
    catch (_) { toast(autoSmsUrl); }
  });
  $('#testAutoSmsBtn').addEventListener('click', async () => {
    const sample = 'Rs.180.00 debited from HDFC Bank A/c XX1234 via UPI to CHAI POINT';
    await autoLogFromSmsText(sample, true);
  });

  $('#openingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.openingBalances.upi = parseFloat($('#obUpi').value) || 0;
    state.openingBalances.cash = parseFloat($('#obCash').value) || 0;
    await persist();
    toast('UPI & Cash balances saved');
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

  $('#localExportPdfBtn').addEventListener('click', () => {
    exportPDF(getLedgerRows(), { currency: cur, periodLabel: 'All Dates', accountLabel: 'All Accounts', fileDate: todayISO(0) });
    toast('PDF exported');
  });
  $('#localExportExcelBtn').addEventListener('click', () => {
    exportExcel(getLedgerRows(), { currency: cur, periodLabel: 'All Dates', accountLabel: 'All Accounts', fileDate: todayISO(0) });
    toast('Excel exported');
  });
  $('#localExportBtn').addEventListener('click', () => { downloadLocalBackup(state); toast('Backup downloaded'); });
  $('#localImportInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state = normalizeState(await parseBackupFile(file));
      await persist();
      toast('Backup restored');
      render();
    } catch (err) { toast(err.message); }
  });

  $('#loadDemoBtn').addEventListener('click', async () => {
    if (!confirm('Replace current data with sample demo data?')) return;
    state = createSampleState(); await persist(); toast('Demo data loaded'); render();
  });
  $('#clearAllBtn').addEventListener('click', async () => {
    if (!confirm('Erase all transactions, loans, goals, and reminders?')) return;
    state = createEmptyState(); await persist(); toast('All data cleared'); render();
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

/* ==================== DIRECT VOICE AUTO-SAVE & AUTO SMS LOGGER ==================== */
function triggerDirectVoiceSave(btn, statusEl) {
  startVoiceCapture({
    onStart: () => {
      btn?.classList.add('listening');
      if (statusEl) statusEl.textContent = 'Listening... speak amount, category & mode';
    },
    onResult: async (transcript) => {
      const parsed = parseVoiceCommand(transcript, state.categories);
      const amt = parseFloat(parsed.amount);
      if (!amt || amt <= 0) {
        toast(`Heard "${transcript}" — couldn't find amount, opening form`);
        return openTxModal({ ...parsed, fromVoice: true });
      }
      const entry = {
        id: uid(),
        date: todayISO(0),
        time: nowTime(),
        type: parsed.type,
        amount: amt,
        category: parsed.category,
        account: parsed.account,
        toAccount: parsed.type === 'transfer' ? parsed.toAccount : undefined,
        note: parsed.note,
        createdAt: Date.now()
      };
      state.transactions.push(entry);
      lastVoiceSaved = entry;
      await persist();
      toast(`Voice saved: ${formatMoney(amt, state.settings.currency)} (${parsed.category} · ${parsed.account.toUpperCase()})`);
      render();
    },
    onError: (err) => {
      toast(err);
      if (statusEl) statusEl.textContent = err;
    },
    onEnd: () => btn?.classList.remove('listening')
  });
}

async function autoLogFromSmsText(smsText, autoSave = false) {
  const parsed = parseBankSMS(smsText, state.categories);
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
      toAccount: parsed.type === 'transfer' ? parsed.toAccount : undefined,
      note: parsed.note,
      createdAt: Date.now()
    });
    await persist();
    toast(`Auto-logged ${formatMoney(amt, state.settings.currency)} (${parsed.category} · ${parsed.account.toUpperCase()})`);
    render();
  } else {
    openTxModal({ ...parsed, fromSms: true });
  }
}

/* ==================== UPI SCAN & PAY + RECEIVE QR MODAL ==================== */
function openUpiModal(initialTab = 'scan') {
  let tab = initialTab;
  let scannedPa = '';
  let scannedPn = '';
  let scannedAm = '';

  const parseUpiUri = (raw) => {
    try {
      const u = new URL(raw);
      if (u.protocol === 'upi:') {
        scannedPa = u.searchParams.get('pa') || '';
        scannedPn = u.searchParams.get('pn') || '';
        scannedAm = u.searchParams.get('am') || '';
        return true;
      }
    } catch (_) {}
    if (raw.includes('@')) {
      scannedPa = raw.trim();
      return true;
    }
    return false;
  };

  const renderUpiBody = () => {
    const cur = state.settings.currency;
    const myUpi = state.settings.userUpiId || '';
    const myName = state.settings.userUpiName || 'reelxmoney User';

    let body = '';
    if (tab === 'scan') {
      body = `
        <div class="form-grid">
          <div id="scannerWrap" style="display:flex;flex-direction:column;gap:8px;align-items:center;">
            <video id="upiVideo" class="scanner-video hidden" playsinline muted></video>
            <button type="button" class="btn btn-secondary btn-sm" id="startScanBtn" style="width:100%;">Open Camera QR Scanner</button>
            <div class="card-sub" id="scanStatus">Scan any GPay / PhonePe / Paytm QR or enter UPI ID below</div>
          </div>
          <div class="form-row">
            <div class="field"><label>Payee UPI ID</label><input class="form-input" id="upPa" placeholder="merchant@upi" value="${esc(scannedPa)}"></div>
            <div class="field"><label>Payee Name</label><input class="form-input" id="upPn" placeholder="Shop / Friend" value="${esc(scannedPn)}"></div>
          </div>
          <div class="field"><label>Amount (${cur})</label><input class="form-input" id="upAmt" type="number" step="0.01" min="1" placeholder="0" value="${esc(scannedAm)}"></div>
          <button type="button" class="btn btn-primary" style="width:100%;" id="launchUpiPayBtn">Pay via UPI App</button>
        </div>`;
    } else {
      const banks = state.bankAccounts || [];
      const recAmt = scannedAm;
      const activeUpi = myUpi || banks[0]?.upiId || '';
      const activeBankName = banks.find((b) => b.upiId === activeUpi)?.name || myName;
      const upiLink = activeUpi
        ? `upi://pay?pa=${encodeURIComponent(activeUpi)}&pn=${encodeURIComponent(activeBankName)}&cu=INR${recAmt ? `&am=${encodeURIComponent(recAmt)}` : ''}`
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
            <div class="field" style="justify-content:flex-end;"><button type="button" class="btn btn-secondary" id="genQrBtn">Update QR</button></div>
          </div>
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
      $('#startScanBtn').addEventListener('click', async () => {
        const video = $('#upiVideo');
        const status = $('#scanStatus');
        if (!navigator.mediaDevices?.getUserMedia) {
          status.textContent = 'Camera not available here — enter UPI ID manually below.';
          return;
        }
        try {
          activeCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          video.srcObject = activeCameraStream;
          video.classList.remove('hidden');
          await video.play();
          if ('BarcodeDetector' in window) {
            const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
            status.textContent = 'Point camera at a UPI QR code...';
            const tick = async () => {
              if (!activeCameraStream) return;
              try {
                const codes = await detector.detect(video);
                if (codes.length && parseUpiUri(codes[0].rawValue)) {
                  stopCamera();
                  toast(`Scanned ${scannedPn || scannedPa}`);
                  renderUpiBody();
                  return;
                }
              } catch (_) {}
              requestAnimationFrame(tick);
            };
            tick();
          } else {
            status.textContent = 'Camera open (auto QR decode requires Chrome on Android) — or type UPI ID below.';
          }
        } catch (err) {
          status.textContent = 'Camera permission denied — enter UPI ID manually below.';
        }
      });

      $('#launchUpiPayBtn').addEventListener('click', () => {
        const pa = $('#upPa').value.trim();
        const pn = $('#upPn').value.trim() || 'Merchant';
        const am = $('#upAmt').value.trim();
        if (!pa) return toast('Enter or scan a UPI ID first');
        const url = `upi://pay?pa=${encodeURIComponent(pa)}&pn=${encodeURIComponent(pn)}&cu=INR${am ? `&am=${encodeURIComponent(am)}` : ''}`;
        window.location.href = url;
        toast('Opening UPI app to pay');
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
        const upiUri = `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(nm)}&cu=INR${amt ? `&am=${encodeURIComponent(amt)}` : ''}`;
        const r = await shareQrCard({
          title: `Pay ${nm}`,
          subtitle: 'Scan to pay directly to bank',
          amountText: amt ? formatMoney(amt, cur) : '',
          upiId: upi,
          upiUri,
          shareText: `Pay ${amt ? formatMoney(amt, cur) + ' ' : ''}to ${nm} (${upi}) via UPI`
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
      tabContent = `
        <form id="txModalForm" class="form-grid">
          <div class="form-row">
            <div class="field">
              <label>Type</label>
              <select class="form-input" id="mType">
                <option value="debit" ${type === 'debit' ? 'selected' : ''}>Expense (Debit)</option>
                <option value="credit" ${type === 'credit' ? 'selected' : ''}>Income (Credit)</option>
              </select>
            </div>
            <div class="field">
              <label>Amount (${cur})</label>
              <input class="form-input" id="mAmount" type="number" step="0.01" min="0.01" required value="${esc(prefill.amount || '')}">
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
          <button class="btn btn-primary" type="submit">Extract &amp; Fill Form</button>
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
        if (!confirm('Delete this transaction?')) return;
        state.transactions = state.transactions.filter((t) => t.id !== prefill.id);
        await persist(); closeModal(); toast('Deleted'); render();
      });
      $('#txModalForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
          date: $('#mDate').value, time: $('#mTime').value || nowTime(), type: $('#mType').value, amount: parseFloat($('#mAmount').value),
          category: $('#mCategory').value, account: $('#mAccount').value,
          note: $('#mNote').value.trim(),
          receipt: receiptDataUrl || undefined
        };
        if (isEdit) {
          const idx = state.transactions.findIndex((x) => x.id === prefill.id);
          if (idx !== -1) state.transactions[idx] = { ...state.transactions[idx], ...payload };
        } else {
          state.transactions.push({ id: uid(), createdAt: Date.now(), ...payload });
        }
        await persist(); closeModal(); toast(isEdit ? 'Updated' : 'Saved'); render();
      });
    } else {
      $('#smsForm').addEventListener('submit', (e) => {
        e.preventDefault();
        prefill = { ...parseBankSMS($('#smsInput').value, state.categories) };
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
      ${state.categories.map((cat) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <label style="font-size:13.5px;font-weight:600;">${esc(cat)}</label>
          <input class="form-input" type="number" min="0" step="100" data-budget-cat="${esc(cat)}" value="${state.budgets?.[cat] || ''}" placeholder="No limit" style="width:130px;">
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
        <div class="field"><label>Account</label><select class="form-input" id="rAcc"><option value="bank">Bank</option><option value="upi">UPI</option><option value="cash">Cash</option></select></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Repeat</label><select class="form-input" id="rRec"><option value="monthly">Monthly</option><option value="once">One-time</option></select></div>
        <label style="display:flex;align-items:center;gap:8px;padding-top:18px;font-size:13px;"><input type="checkbox" id="rAlarm" checked> Alarm sound</label>
      </div>
      <button class="btn btn-primary" type="submit">Save Reminder</button>
    </form>
  `);
  $('#remForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.reminders.push({
      id: uid(), title: $('#rTitle').value.trim(), amount: parseFloat($('#rAmount').value),
      dueDate: $('#rDate').value, category: $('#rCat').value, account: $('#rAcc').value,
      recurrence: $('#rRec').value, alarmEnabled: $('#rAlarm').checked, status: 'upcoming'
    });
    await persist(); closeModal(); toast('Reminder saved'); render();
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
      <div class="field"><label>Note</label><input class="form-input" id="rcNote" placeholder="Optional"></div>
      <button class="btn btn-primary" type="submit">Save</button>
    </form>
  `);
  $('#recForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.receivables.push({
      id: uid(), source: $('#rcSource').value.trim(), totalAmount: parseFloat($('#rcAmt').value),
      receivedAmount: 0, expectedDate: $('#rcDate').value, status: 'pending', note: $('#rcNote').value.trim(), history: []
    });
    await persist(); closeModal(); toast('Saved'); render();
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
        <div class="field"><label>Credited To</label><select class="form-input" id="crAcc"><option value="upi">UPI</option><option value="bank">Bank</option><option value="cash">Cash</option></select></div>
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
      <div class="field"><label>Account</label><select class="form-input" id="lAcc"><option value="bank">Bank</option><option value="upi">UPI</option><option value="cash">Cash</option></select></div>
      <button class="btn btn-primary" type="submit">Save Loan</button>
    </form>
  `);
  $('#loanForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const emi = parseFloat($('#lEmi').value);
    const totalMonths = parseInt($('#lMonths').value, 10);
    const paidMonths = parseInt($('#lPaid').value, 10) || 0;
    state.loans.push({
      id: uid(), name: $('#lName').value.trim(), totalAmount: emi * totalMonths,
      emiAmount: emi, totalMonths, paidMonths: Math.min(paidMonths, totalMonths),
      nextDueDate: $('#lDue').value, account: $('#lAcc').value
    });
    await persist(); closeModal(); toast('Loan added'); render();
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
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" id="gdLogTx"> Also log as debit from Bank</label>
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
        amount: amt, category: 'Other', account: 'bank', note: `Savings: ${g.name}`, createdAt: Date.now()
      });
    }
    await persist(); closeModal(); toast(`Added ${formatMoney(amt, state.settings.currency)} to ${g.name}`); render();
  });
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
        Number(bal.bank) || 0,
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
  $('#addTxBtn').addEventListener('click', () => openTxModal());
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
  $('#stopAlarmBtn').addEventListener('click', () => {
    stopAlarm();
    $('#alarmBanner').classList.add('hidden');
  });
  $('#modalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('#modalBackdrop')) closeModal();
  });

  $('#voiceBtn').addEventListener('click', () => triggerDirectVoiceSave($('#voiceBtn'), null));

  render();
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
  }
  checkDueAlarms();
}

init();
