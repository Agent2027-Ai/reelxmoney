import {
  loadState, saveState, createEmptyState, createSampleState, normalizeState,
  computeBalances, formatMoney, uid, todayISO, nowTime
} from './db.js';
import { startVoiceCapture, parseVoiceCommand, parseBankSMS } from './voice.js';
import { exportPDF, exportWord, exportExcel } from './export.js';
import { startAlarm, stopAlarm, requestNotificationPermission } from './alarm.js';
import {
  downloadLocalBackup, parseBackupFile, connectGoogleDrive, backupToGoogleDrive,
  restoreFromGoogleDrive, isDriveConnected, scheduleAutoBackup
} from './backup.js';
import { renderQrSVG } from './qr.js';

let state = null;
let currentView = 'home';
let statementMode = 'daily';
let showFilters = false;
let statementFilter = { search: '', account: 'all', type: 'all', category: 'all', from: '', to: '' };
let analyticsPeriod = 'monthly';
let analyticsOffset = 0;
let selectedCategory = null;
let calMonth = new Date().getMonth();
let calYear = new Date().getFullYear();
let selectedCalDate = todayISO(0);
let planTab = 'bills'; // 'bills' | 'receivables' | 'loans' | 'goals'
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

async function persist() {
  await saveState(state);
  try {
    if (window.ReelxAndroid?.syncWidget) {
      const bal = computeBalances(state);
      const cur = state.settings.currency || '₹';
      window.ReelxAndroid.syncWidget(
        formatMoney(bal.total, cur),
        formatMoney(bal.bank, cur),
        formatMoney(bal.upi, cur),
        formatMoney(bal.cash, cur)
      );
    }
  } catch (_) {}
  scheduleAutoBackup(state, async (ts) => {
    state.settings.lastBackupAt = ts;
    await saveState(state);
    toast('Auto-backed up to Google Drive');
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
  let running = accFilter
    ? (Number(state.openingBalances[accFilter]) || 0)
    : (Number(state.openingBalances.bank) + Number(state.openingBalances.upi) + Number(state.openingBalances.cash));

  const enriched = [];
  for (const tx of sortedAsc) {
    const amt = Number(tx.amount) || 0;
    if (accFilter) {
      if (tx.type === 'debit' && tx.account === accFilter) running -= amt;
      else if (tx.type === 'credit' && tx.account === accFilter) running += amt;
      else if (tx.type === 'transfer') {
        if (tx.account === accFilter) running -= amt;
        if (tx.toAccount === accFilter) running += amt;
      } else {
        continue;
      }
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
        const cls = r.type === 'debit' ? 'amt-debit' : r.type === 'credit' ? 'amt-credit' : 'amt-transfer';
        const sign = r.type === 'debit' ? '-' : r.type === 'credit' ? '+' : '⇄ ';
        const mode = r.type === 'transfer' ? `${r.account.toUpperCase()} → ${r.toAccount.toUpperCase()}` : r.account.toUpperCase();
        const badge = r.type === 'debit' ? '−' : r.type === 'credit' ? '+' : '⇄';
        return `
          <div class="tx-item" data-open-tx="${r.id}" title="Click to edit or delete">
            <div class="tx-left">
              <div class="tx-dot ${r.type}">${badge}</div>
              <div style="min-width:0;">
                <div class="tx-title">${esc(r.note || r.category)}</div>
                <div class="tx-meta">
                  <span>${esc(r.category)}</span>
                  <span>·</span>
                  <span>${mode}</span>
                  <span>·</span>
                  <span>${r.date}</span>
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

  const upcomingBills = state.reminders
    .filter((r) => r.status !== 'paid')
    .map((r) => ({ kind: 'bill', id: r.id, title: r.title, date: r.dueDate, amount: r.amount, sub: r.account.toUpperCase() }));
  const upcomingRecs = state.receivables
    .filter((r) => r.status !== 'received')
    .map((r) => ({ kind: 'rec', id: r.id, title: r.source, date: r.expectedDate, amount: Math.max(0, r.totalAmount - r.receivedAmount), sub: r.status.toUpperCase() }));

  const comingUp = [...upcomingBills, ...upcomingRecs]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 3);

  const recent = getLedgerRows().slice(0, 6);

  root.innerHTML = `
    <section class="balance-card">
      <div class="balance-top">
        <div>
          <div class="balance-label">
            Total Balance
            <button class="privacy-btn" id="togglePrivacyBtn">${hidden ? 'Show' : 'Hide'}</button>
          </div>
          <div class="balance-total">${maskMoney(bal.total, cur)}</div>
        </div>
        <div style="text-align:right;">
          <div class="balance-label" style="justify-content:flex-end;">Today's Spend</div>
          <div style="font-size:17px;font-weight:700;color:#fda4af;font-variant-numeric:tabular-nums;">-${maskMoney(todayDebits, cur)}</div>
        </div>
      </div>
      <div class="balance-accounts">
        <div class="acc-tile">
          <div class="acc-tile-name">Bank</div>
          <div class="acc-tile-val">${maskMoney(bal.bank, cur)}</div>
        </div>
        <div class="acc-tile">
          <div class="acc-tile-name">UPI</div>
          <div class="acc-tile-val">${maskMoney(bal.upi, cur)}</div>
        </div>
        <div class="acc-tile">
          <div class="acc-tile-name">Cash</div>
          <div class="acc-tile-val">${maskMoney(bal.cash, cur)}</div>
        </div>
      </div>
    </section>

    <div class="action-strip">
      <button class="action-pill" id="qaScan">Scan &amp; Pay</button>
      <button class="action-pill" id="qaReceive">Receive QR</button>
      <button class="action-pill" id="qaTransfer">⇄ Transfer</button>
      <button class="action-pill" id="qaSplit">÷ Split Bill</button>
    </div>

    <div class="grid-2">
      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
          <div class="card-title">Quick Entry Widget</div>
          <div class="seg-group">
            <button type="button" class="seg-btn debit ${quickType === 'debit' ? 'active' : ''}" data-qtype="debit">Debit</button>
            <button type="button" class="seg-btn credit ${quickType === 'credit' ? 'active' : ''}" data-qtype="credit">Credit</button>
          </div>
        </div>
        <form id="homeQuickWidget" class="form-grid" style="gap:10px;">
          <div class="seg-group" style="width:100%;display:grid;grid-template-columns:repeat(3,1fr);">
            <button type="button" class="seg-btn ${quickAccount === 'upi' ? 'active' : ''}" data-qacc="upi">UPI</button>
            <button type="button" class="seg-btn ${quickAccount === 'bank' ? 'active' : ''}" data-qacc="bank">Bank</button>
            <button type="button" class="seg-btn ${quickAccount === 'cash' ? 'active' : ''}" data-qacc="cash">Cash</button>
          </div>
          <div class="form-row">
            <input class="form-input" id="qwAmount" type="number" step="0.01" min="0.01" placeholder="Amount (${cur})" required>
            <select class="form-input" id="qwCat" aria-label="Category">
              ${state.categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div style="display:flex;gap:8px;">
            <input class="form-input" id="qwNote" type="text" placeholder="Note (optional)" style="flex:1;">
            <button class="btn btn-primary btn-sm" type="submit">Save</button>
          </div>
        </form>
      </section>

      <section class="card voice-widget-card">
        <div class="card-title">Voice Quick-Save</div>
        <button class="voice-big-btn" id="homeVoiceWidgetBtn" title="Tap, speak & auto-save directly">
          <svg class="ico" style="width:28px;height:28px;" viewBox="0 0 24 24"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zm7 9a7 7 0 0 1-14 0m7 7v3m-4 0h8"/></svg>
        </button>
        <div class="card-sub" id="voiceWidgetStatus">Tap mic &amp; speak — e.g. "250 food upi". Saves automatically.</div>
        ${lastVoiceSaved ? `<div style="font-size:12px;color:var(--credit);font-weight:600;">Saved ${formatMoney(lastVoiceSaved.amount, cur)} (${esc(lastVoiceSaved.category)} · ${lastVoiceSaved.account.toUpperCase()}) <button class="btn-ghost btn-sm" id="undoVoiceBtn" style="color:var(--debit);padding:2px 6px;">Undo</button></div>` : ''}
      </section>
    </div>

    ${comingUp.length ? `
    <section class="card">
      <div class="card-header">
        <div class="card-title">Coming Up</div>
        <button class="btn-ghost btn-sm" id="goPlanBtn">See all →</button>
      </div>
      <div class="tx-list">
        ${comingUp.map((item) => {
          const diff = daysBetween(today, item.date);
          const when = diff < 0 ? `${-diff}d overdue` : diff === 0 ? 'Today' : `In ${diff}d`;
          return `
            <div class="tx-item" data-coming-kind="${item.kind}" data-coming-id="${item.id}">
              <div class="tx-left">
                <div class="tx-dot ${item.kind === 'bill' ? 'debit' : 'credit'}">${item.kind === 'bill' ? '!' : '↙'}</div>
                <div>
                  <div class="tx-title">${esc(item.title)}</div>
                  <div class="tx-meta"><span>${item.date}</span><span>·</span><span>${when}</span><span>·</span><span>${item.sub}</span></div>
                </div>
              </div>
              <div class="tx-right">
                <div class="${item.kind === 'bill' ? 'amt-debit' : 'amt-credit'}">${item.kind === 'bill' ? '-' : '+'}${formatMoney(item.amount, cur)}</div>
                <div class="tx-bal">${item.kind === 'bill' ? 'Tap to pay' : 'Tap to receive'}</div>
              </div>
            </div>`;
        }).join('')}
      </div>
    </section>` : ''}

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Recent Activity</div>
          <div class="card-sub">Tap any entry to edit or view receipt</div>
        </div>
        <button class="btn-ghost btn-sm" id="goStmtBtn">Statement →</button>
      </div>
      ${renderTxList(recent, true)}
    </section>
  `;

  $('#togglePrivacyBtn').addEventListener('click', async () => {
    state.settings.hideBalances = !state.settings.hideBalances;
    await persist();
    render();
  });
  $('#qaScan').addEventListener('click', () => openUpiModal('scan'));
  $('#qaReceive').addEventListener('click', () => openUpiModal('receive'));
  $('#qaTransfer').addEventListener('click', () => openTxModal({ type: 'transfer' }));
  $('#qaSplit').addEventListener('click', () => openTxModal({ initialTab: 'split' }));

  $$('[data-qtype]').forEach((b) => b.addEventListener('click', () => { quickType = b.dataset.qtype; renderHome(root); }));
  $$('[data-qacc]').forEach((b) => b.addEventListener('click', () => { quickAccount = b.dataset.qacc; renderHome(root); }));
  $('#homeQuickWidget').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amt = parseFloat($('#qwAmount').value);
    if (!amt || amt <= 0) return;
    state.transactions.push({
      id: uid(), date: todayISO(0), time: nowTime(), type: quickType,
      amount: amt, category: $('#qwCat').value, account: quickAccount,
      note: $('#qwNote').value.trim(), createdAt: Date.now()
    });
    await persist();
    toast(`${quickType === 'debit' ? 'Debited' : 'Credited'} ${formatMoney(amt, cur)} (${quickAccount.toUpperCase()})`);
    render();
  });

  $('#homeVoiceWidgetBtn').addEventListener('click', () => triggerDirectVoiceSave($('#homeVoiceWidgetBtn'), $('#voiceWidgetStatus')));
  $('#undoVoiceBtn')?.addEventListener('click', async () => {
    if (!lastVoiceSaved) return;
    state.transactions = state.transactions.filter((t) => t.id !== lastVoiceSaved.id);
    lastVoiceSaved = null;
    await persist();
    toast('Voice entry undone');
    render();
  });
  $('#goPlanBtn')?.addEventListener('click', () => setView('loans'));
  $('#goStmtBtn')?.addEventListener('click', () => setView('statement'));

  $$('[data-coming-kind]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.dataset.comingKind === 'bill') payReminder(el.dataset.comingId);
      else openReceiptConfirmModal(el.dataset.comingId);
    });
  });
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
          <option value="bank" ${statementFilter.account === 'bank' ? 'selected' : ''}>Bank</option>
          <option value="upi" ${statementFilter.account === 'upi' ? 'selected' : ''}>UPI</option>
          <option value="cash" ${statementFilter.account === 'cash' ? 'selected' : ''}>Cash</option>
        </select>
        <select id="fType" class="form-input">
          <option value="all" ${statementFilter.type === 'all' ? 'selected' : ''}>All Types</option>
          <option value="debit" ${statementFilter.type === 'debit' ? 'selected' : ''}>Expense (Debit)</option>
          <option value="credit" ${statementFilter.type === 'credit' ? 'selected' : ''}>Income (Credit)</option>
          <option value="transfer" ${statementFilter.type === 'transfer' ? 'selected' : ''}>Transfer</option>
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
            const mode = r.type === 'transfer' ? `${r.account.toUpperCase()} → ${r.toAccount.toUpperCase()}` : r.account.toUpperCase();
            return `<tr data-open-tx="${r.id}" style="cursor:pointer;">
              <td style="white-space:nowrap;">${r.date}</td>
              <td><b>${esc(r.category)}</b>${r.note ? `<div class="card-sub">${esc(r.note)}</div>` : ''}</td>
              <td><span class="pill ${r.type === 'transfer' ? 'pill-transfer' : ''}">${mode}</span></td>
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
  const now = new Date();
  let periodLabel = '';
  let debits = [];

  if (analyticsPeriod === 'daily') {
    const targetDay = todayISO(analyticsOffset);
    periodLabel = targetDay === todayISO(0) ? `Today (${targetDay})` : targetDay;
    debits = state.transactions.filter((t) => t.type === 'debit' && t.date === targetDay);
  } else if (analyticsPeriod === 'weekly') {
    const endDay = todayISO(analyticsOffset * 7);
    const startDay = todayISO(analyticsOffset * 7 - 6);
    periodLabel = `${startDay} to ${endDay}`;
    debits = state.transactions.filter((t) => t.type === 'debit' && t.date >= startDay && t.date <= endDay);
  } else {
    const dt = new Date(now.getFullYear(), now.getMonth() + analyticsOffset, 1);
    const monthPrefix = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    periodLabel = dt.toLocaleString('en-IN', { month: 'long', year: 'numeric' });
    debits = state.transactions.filter((t) => t.type === 'debit' && t.date.startsWith(monthPrefix));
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
              <span>${esc(e.note || e.category)} · ${e.account.toUpperCase()}</span>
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
          <div style="display:flex;gap:4px;">
            <button class="btn btn-secondary btn-sm" id="anPrev">◀</button>
            <button class="btn btn-secondary btn-sm" id="anCurr">Now</button>
            <button class="btn btn-secondary btn-sm" id="anNext">▶</button>
          </div>
          <div class="tabs">
            <button class="tab-btn ${analyticsPeriod === 'daily' ? 'active' : ''}" data-period="daily">Daily</button>
            <button class="tab-btn ${analyticsPeriod === 'weekly' ? 'active' : ''}" data-period="weekly">Weekly</button>
            <button class="tab-btn ${analyticsPeriod === 'monthly' ? 'active' : ''}" data-period="monthly">Monthly</button>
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

  $('#anPrev').addEventListener('click', () => { analyticsOffset--; renderAnalytics(root); });
  $('#anNext').addEventListener('click', () => { analyticsOffset++; renderAnalytics(root); });
  $('#anCurr').addEventListener('click', () => { analyticsOffset = 0; renderAnalytics(root); });
  $('#setBudgetsBtn').addEventListener('click', openBudgetsModal);
  $$('[data-period]').forEach((b) => b.addEventListener('click', () => { analyticsPeriod = b.dataset.period; analyticsOffset = 0; renderAnalytics(root); }));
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

  root.innerHTML = `
    <section class="card">
      <div class="card-header">
        <div class="card-title">${monthName}</div>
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
  const connected = isDriveConnected();
  const freq = s.backupFrequency || 'instant';
  const baseUrl = location.origin.includes('localhost')
    ? 'https://agent2027-ai.github.io/reelxmoney/'
    : `${location.origin}${location.pathname}`;
  const autoSmsUrl = `${baseUrl}?auto=1&sms=`;

  root.innerHTML = `
    <div class="grid-2">
      <section class="card">
        <div class="card-title" style="margin-bottom:8px;">Appearance</div>
        <div class="card-sub" style="margin-bottom:12px;">Switch between Light and Dark theme</div>
        <div class="seg-group" style="width:100%;display:grid;grid-template-columns:1fr 1fr;">
          <button class="seg-btn ${s.theme !== 'dark' ? 'active' : ''}" id="setLightBtn">Light Mode</button>
          <button class="seg-btn ${s.theme === 'dark' ? 'active' : ''}" id="setDarkBtn">Dark Mode</button>
        </div>
      </section>

      <section class="card">
        <div class="card-title" style="margin-bottom:8px;">App PIN Lock</div>
        <div class="card-sub" style="margin-bottom:10px;">Protect reelxmoney locally with a 4-digit PIN.</div>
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
        <div class="card-title" style="margin-bottom:10px;">Opening Balances</div>
        <form id="openingForm" class="form-grid">
          <div class="field"><label>Bank (${s.currency})</label><input class="form-input" id="obBank" type="number" step="0.01" value="${state.openingBalances.bank}"></div>
          <div class="field"><label>UPI (${s.currency})</label><input class="form-input" id="obUpi" type="number" step="0.01" value="${state.openingBalances.upi}"></div>
          <div class="field"><label>Cash (${s.currency})</label><input class="form-input" id="obCash" type="number" step="0.01" value="${state.openingBalances.cash}"></div>
          <button class="btn btn-primary btn-sm" type="submit">Update Balances</button>
        </form>
      </section>

      <section class="card">
        <div class="card-title" style="margin-bottom:8px;">Auto UPI SMS Tracking</div>
        <div class="card-sub" style="margin-bottom:10px;">Auto-save expenses when a Bank/UPI SMS arrives using iPhone Shortcuts or Android MacroDroid.</div>
        <div class="field" style="margin-bottom:10px;">
          <label>Automation URL (append SMS text at the end)</label>
          <input class="form-input" id="autoSmsUrlInput" readonly value="${esc(autoSmsUrl)}">
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <button class="btn btn-primary btn-sm" id="copyAutoUrlBtn">Copy Automation URL</button>
          <button class="btn btn-secondary btn-sm" id="testAutoSmsBtn">Test Auto-Log</button>
        </div>
        <div class="card-sub" style="font-size:12px;">
          <b>iPhone:</b> Shortcuts → Automation → Message contains "UPI" → Open URL.<br>
          <b>Android:</b> MacroDroid → SMS Received ("debited" / "UPI") → Open Website.
        </div>
      </section>
    </div>

    <section class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Google Drive Auto-Sync &amp; Local Backup</div>
          <div class="card-sub">Every entry saves locally immediately · Syncs to Google Drive on your schedule</div>
        </div>
        <span class="pill ${connected ? 'pill-credit' : ''}">${connected ? 'Drive Linked' : 'Local Only'}</span>
      </div>
      <div class="form-grid">
        <div class="form-row">
          <div class="field">
            <label>Google OAuth 2.0 Web Client ID</label>
            <input class="form-input" id="gdriveClientId" placeholder="xxxx.apps.googleusercontent.com" value="${esc(s.gdriveClientId || '')}">
          </div>
          <div class="field">
            <label>Auto-Backup Schedule (WhatsApp Style)</label>
            <select class="form-input" id="backupFreq">
              <option value="instant" ${freq === 'instant' ? 'selected' : ''}>Instant (Every Entry)</option>
              <option value="daily" ${freq === 'daily' ? 'selected' : ''}>Daily</option>
              <option value="weekly" ${freq === 'weekly' ? 'selected' : ''}>Weekly</option>
              <option value="monthly" ${freq === 'monthly' ? 'selected' : ''}>Monthly</option>
              <option value="manual" ${freq === 'manual' ? 'selected' : ''}>Manual Only</option>
            </select>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" id="connectDriveBtn">${connected ? 'Reconnect Drive' : 'Link Google Drive'}</button>
          <button class="btn btn-secondary btn-sm" id="saveDriveCfgBtn">Save Schedule</button>
          <button class="btn btn-secondary btn-sm" id="driveBackupNowBtn">Backup Now</button>
          <button class="btn btn-secondary btn-sm" id="driveRestoreBtn">Restore from Drive</button>
        </div>
        <div class="card-sub">
          Local Save: <b>${s.lastLocalSaveAt ? new Date(s.lastLocalSaveAt).toLocaleString() : 'Up to date'}</b> ·
          Google Drive: <b>${s.lastBackupAt ? new Date(s.lastBackupAt).toLocaleString() : 'Never'}</b>
        </div>
      </div>

      <hr style="border:none;border-top:1px solid var(--border);margin:16px 0;">

      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-secondary btn-sm" id="localExportBtn">Download JSON Backup</button>
        <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
          Restore JSON
          <input type="file" id="localImportInput" accept=".json" style="display:none;">
        </label>
        <button class="btn btn-secondary btn-sm" id="notifPermBtn">Enable Notifications</button>
        <button class="btn btn-secondary btn-sm" id="loadDemoBtn">Load Demo Data</button>
        <button class="btn btn-danger btn-sm" id="clearAllBtn">Reset All Data</button>
      </div>
    </section>

    <section class="card">
      <div class="card-title" style="margin-bottom:10px;">Categories</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;">
        ${state.categories.map((c) => `<span class="pill">${esc(c)} <button data-del-cat="${esc(c)}" style="margin-left:4px;color:var(--debit);">×</button></span>`).join('')}
      </div>
      <form id="addCatForm" style="display:flex;gap:8px;max-width:340px;">
        <input class="form-input" id="newCatInput" placeholder="New category" required>
        <button class="btn btn-secondary btn-sm" type="submit">Add</button>
      </form>
    </section>
  `;

  $('#setLightBtn').addEventListener('click', async () => { state.settings.theme = 'light'; applyTheme(); await persist(); renderSettings(root); });
  $('#setDarkBtn').addEventListener('click', async () => { state.settings.theme = 'dark'; applyTheme(); await persist(); renderSettings(root); });

  $('#copyAutoUrlBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(autoSmsUrl); toast('Automation URL copied'); }
    catch (_) { $('#autoSmsUrlInput').select(); toast('Select and copy URL'); }
  });
  $('#testAutoSmsBtn').addEventListener('click', async () => {
    const sample = 'Rs.180.00 debited from A/c XX4321 via UPI to CHAI POINT';
    await autoLogFromSmsText(sample, true);
  });

  $('#connectDriveBtn').addEventListener('click', async () => {
    state.settings.gdriveClientId = $('#gdriveClientId').value.trim();
    state.settings.backupFrequency = $('#backupFreq').value;
    state.settings.gdriveAutoBackup = state.settings.backupFrequency !== 'manual';
    await persist();
    try {
      await connectGoogleDrive(state.settings.gdriveClientId);
      toast('Google Drive linked!');
      renderSettings(root);
    } catch (err) { toast(err.message); }
  });

  $('#openingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.openingBalances.bank = parseFloat($('#obBank').value) || 0;
    state.openingBalances.upi = parseFloat($('#obUpi').value) || 0;
    state.openingBalances.cash = parseFloat($('#obCash').value) || 0;
    await persist();
    toast('Opening balances saved');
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

  $('#saveDriveCfgBtn').addEventListener('click', async () => {
    state.settings.gdriveClientId = $('#gdriveClientId').value.trim();
    state.settings.backupFrequency = $('#backupFreq').value;
    state.settings.gdriveAutoBackup = state.settings.backupFrequency !== 'manual';
    await persist();
    toast(`Backup schedule saved (${state.settings.backupFrequency})`);
  });

  $('#driveBackupNowBtn').addEventListener('click', async () => {
    state.settings.gdriveClientId = $('#gdriveClientId').value.trim();
    try {
      state.settings.lastBackupAt = await backupToGoogleDrive(state);
      await persist();
      toast('Backed up to Google Drive');
      renderSettings(root);
    } catch (err) { toast(err.message); }
  });

  $('#driveRestoreBtn').addEventListener('click', async () => {
    state.settings.gdriveClientId = $('#gdriveClientId').value.trim();
    try {
      state = normalizeState(await restoreFromGoogleDrive(state.settings.gdriveClientId));
      await persist();
      toast('Restored from Google Drive');
      render();
    } catch (err) { toast(err.message); }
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

  $('#notifPermBtn').addEventListener('click', async () => toast(`Notifications: ${await requestNotificationPermission()}`));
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
          <div class="form-row">
            <div class="field"><label>Amount (${cur})</label><input class="form-input" id="upAmt" type="number" step="0.01" min="1" placeholder="0" value="${esc(scannedAm)}"></div>
            <div class="field"><label>Category</label><select class="form-input" id="upCat">${state.categories.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" style="flex:1;" id="launchUpiPayBtn">Pay via UPI App</button>
            <button type="button" class="btn btn-success" style="flex:1;" id="logUpiPaidBtn">Log as Paid</button>
          </div>
        </div>`;
    } else {
      const recAmt = scannedAm;
      const upiLink = myUpi
        ? `upi://pay?pa=${encodeURIComponent(myUpi)}&pn=${encodeURIComponent(myName)}&cu=INR${recAmt ? `&am=${encodeURIComponent(recAmt)}` : ''}`
        : '';
      body = `
        <div class="form-grid">
          <div class="form-row">
            <div class="field"><label>Your UPI ID</label><input class="form-input" id="myUpiId" placeholder="yourname@okaxis" value="${esc(myUpi)}"></div>
            <div class="field"><label>Your Name</label><input class="form-input" id="myUpiName" placeholder="Your Name" value="${esc(myName)}"></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Request Amount (optional)</label><input class="form-input" id="recQrAmt" type="number" step="0.01" min="0" placeholder="Any amount" value="${esc(recAmt)}"></div>
            <div class="field" style="justify-content:flex-end;"><button type="button" class="btn btn-secondary" id="genQrBtn">Generate QR</button></div>
          </div>
          <div class="qr-box">
            ${upiLink ? renderQrSVG(upiLink, 210) : '<div class="card-sub">Enter your UPI ID and tap Generate QR</div>'}
            ${myUpi ? `<div style="font-size:13px;font-weight:700;">${esc(myUpi)}</div>` : ''}
            ${myUpi ? `<div class="card-sub">Scan with GPay, PhonePe, or Paytm to pay you</div>` : ''}
          </div>
          ${myUpi ? `<button type="button" class="btn btn-success" id="logUpiRecBtn">+ Log Received to UPI Balance</button>` : ''}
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
        toast('Opening UPI app — tap "Log as Paid" after payment');
      });

      $('#logUpiPaidBtn').addEventListener('click', async () => {
        const amt = parseFloat($('#upAmt').value);
        if (!amt || amt <= 0) return toast('Enter payment amount');
        const pn = $('#upPn').value.trim() || $('#upPa').value.trim() || 'UPI Payment';
        state.transactions.push({
          id: uid(), date: todayISO(0), time: nowTime(), type: 'debit',
          amount: amt, category: $('#upCat').value, account: 'upi',
          note: `UPI Pay: ${pn}`, createdAt: Date.now()
        });
        await persist();
        closeModal();
        toast(`Logged UPI payment ${formatMoney(amt, cur)}`);
        render();
      });
    } else {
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

      $('#logUpiRecBtn')?.addEventListener('click', async () => {
        const amt = parseFloat($('#recQrAmt').value) || parseFloat(prompt('Amount received (₹):') || '0');
        if (!amt || amt <= 0) return;
        state.transactions.push({
          id: uid(), date: todayISO(0), time: nowTime(), type: 'credit',
          amount: amt, category: 'Other', account: 'upi',
          note: 'Received via UPI QR', createdAt: Date.now()
        });
        await persist();
        closeModal();
        toast(`Credited ${formatMoney(amt, cur)} to UPI`);
        render();
      });
    }
  };
  renderUpiBody();
}

function openTxModal(prefill = {}) {
  const isEdit = Boolean(prefill.id);
  let activeTab = prefill.initialTab || 'manual';
  let receiptDataUrl = prefill.receipt || '';

  const renderModalBody = () => {
    const type = prefill.type || 'debit';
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
                <option value="transfer" ${type === 'transfer' ? 'selected' : ''}>Transfer</option>
              </select>
            </div>
            <div class="field">
              <label>Amount (${cur})</label>
              <input class="form-input" id="mAmount" type="number" step="0.01" min="0.01" required value="${esc(prefill.amount || '')}">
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
              <label>Date</label>
              <input class="form-input" id="mDate" type="date" value="${prefill.date || todayISO(0)}" required>
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label id="mAccLabel">${type === 'transfer' ? 'From Account' : 'Account'}</label>
              <select class="form-input" id="mAccount">
                <option value="upi" ${(prefill.account || 'upi') === 'upi' ? 'selected' : ''}>UPI</option>
                <option value="bank" ${prefill.account === 'bank' ? 'selected' : ''}>Bank</option>
                <option value="cash" ${prefill.account === 'cash' ? 'selected' : ''}>Cash</option>
              </select>
            </div>
            <div class="field" id="mToAccWrap" style="display:${type === 'transfer' ? 'flex' : 'none'};">
              <label>To Account</label>
              <select class="form-input" id="mToAccount">
                <option value="cash" ${prefill.toAccount === 'cash' ? 'selected' : ''}>Cash</option>
                <option value="upi" ${prefill.toAccount === 'upi' ? 'selected' : ''}>UPI</option>
                <option value="bank" ${prefill.toAccount === 'bank' ? 'selected' : ''}>Bank</option>
              </select>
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
    } else if (activeTab === 'sms') {
      tabContent = `
        <form id="smsForm" class="form-grid">
          <div class="field">
            <label>Paste any Indian Bank or UPI SMS</label>
            <textarea class="form-input" id="smsInput" rows="4" placeholder="e.g. Rs.450.00 debited from A/c XX1234 via UPI to SWIGGY on 03-12-2026" required></textarea>
          </div>
          <button class="btn btn-primary" type="submit">Extract &amp; Fill Form</button>
        </form>`;
    } else {
      tabContent = `
        <form id="splitForm" class="form-grid">
          <div class="card-sub">Logs the total bill as your expense and creates a <b>To Receive</b> entry for each friend's share.</div>
          <div class="form-row">
            <div class="field"><label>Total Bill (${cur})</label><input class="form-input" id="spTotal" type="number" step="0.01" min="1" required placeholder="e.g. 1200"></div>
            <div class="field"><label>Account Paid From</label><select class="form-input" id="spAcc"><option value="upi">UPI</option><option value="bank">Bank</option><option value="cash">Cash</option></select></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Category</label><select class="form-input" id="spCat">${state.categories.map((c) => `<option ${c === 'Food' ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
            <div class="field"><label>Note</label><input class="form-input" id="spNote" placeholder="e.g. Dinner" required></div>
          </div>
          <div class="field">
            <label>Friends (comma-separated — split equally including you)</label>
            <input class="form-input" id="spFriends" placeholder="e.g. Rahul, Priya" required>
          </div>
          <button class="btn btn-primary" type="submit">Save Split &amp; Create Receivables</button>
        </form>`;
    }

    openModal(`
      <div class="modal-head">
        <div class="card-title">${isEdit ? 'Edit Entry' : 'Add Entry'}</div>
        <button class="btn-icon" id="closeModalBtn">✕</button>
      </div>
      ${!isEdit ? `
      <div class="tabs" style="margin-bottom:14px;width:100%;display:grid;grid-template-columns:repeat(3,1fr);">
        <button class="tab-btn ${activeTab === 'manual' ? 'active' : ''}" data-mtab="manual">Manual</button>
        <button class="tab-btn ${activeTab === 'sms' ? 'active' : ''}" data-mtab="sms">Paste SMS</button>
        <button class="tab-btn ${activeTab === 'split' ? 'active' : ''}" data-mtab="split">Split Bill</button>
      </div>` : ''}
      ${tabContent}
    `);

    $$('[data-mtab]').forEach((b) => b.addEventListener('click', () => { activeTab = b.dataset.mtab; renderModalBody(); }));

    if (activeTab === 'manual') {
      $('#mType').addEventListener('change', (e) => {
        const isXfer = e.target.value === 'transfer';
        $('#mToAccWrap').style.display = isXfer ? 'flex' : 'none';
        $('#mAccLabel').textContent = isXfer ? 'From Account' : 'Account';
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
            toAccount: $('#mToAccount').value,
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
        const t = $('#mType').value;
        const acc = $('#mAccount').value;
        const toAcc = $('#mToAccount').value;
        if (t === 'transfer' && acc === toAcc) return toast('From and To accounts must differ');
        const payload = {
          date: $('#mDate').value, type: t, amount: parseFloat($('#mAmount').value),
          category: $('#mCategory').value, account: acc,
          toAccount: t === 'transfer' ? toAcc : undefined,
          note: $('#mNote').value.trim(),
          receipt: receiptDataUrl || undefined
        };
        if (isEdit) {
          const idx = state.transactions.findIndex((x) => x.id === prefill.id);
          if (idx !== -1) state.transactions[idx] = { ...state.transactions[idx], ...payload };
        } else {
          state.transactions.push({ id: uid(), time: nowTime(), createdAt: Date.now(), ...payload });
        }
        await persist(); closeModal(); toast(isEdit ? 'Updated' : 'Saved'); render();
      });
    } else if (activeTab === 'sms') {
      $('#smsForm').addEventListener('submit', (e) => {
        e.preventDefault();
        prefill = { ...parseBankSMS($('#smsInput').value, state.categories) };
        activeTab = 'manual';
        renderModalBody();
      });
    } else {
      $('#splitForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const total = parseFloat($('#spTotal').value);
        const friends = $('#spFriends').value.split(',').map((s) => s.trim()).filter(Boolean);
        if (!total || !friends.length) return toast('Enter total and at least one friend');
        const perPerson = Math.round((total / (friends.length + 1)) * 100) / 100;
        const note = $('#spNote').value.trim();

        state.transactions.push({
          id: uid(), date: todayISO(0), time: nowTime(), type: 'debit',
          amount: total, category: $('#spCat').value, account: $('#spAcc').value,
          note: `Split: ${note} (${friends.length + 1} people)`, createdAt: Date.now()
        });
        for (const f of friends) {
          state.receivables.push({
            id: uid(), source: f, totalAmount: perPerson, receivedAmount: 0,
            expectedDate: todayISO(7), status: 'pending', note: `Split share: ${note}`, history: []
          });
        }
        await persist(); closeModal();
        toast(`Split saved · ${friends.length} receivable(s) of ${formatMoney(perPerson, cur)} created`);
        render();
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
  applyTheme();
  updateLockUI();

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

  $('#voiceBtn').addEventListener('click', () => {
    const btn = $('#voiceBtn');
    startVoiceCapture({
      onStart: () => btn.classList.add('listening'),
      onResult: (transcript) => openTxModal({ ...parseVoiceCommand(transcript, state.categories), fromVoice: true }),
      onError: (err) => toast(err),
      onEnd: () => btn.classList.remove('listening')
    });
  });

  render();
  if (incomingSms) {
    await autoLogFromSmsText(incomingSms, autoSaveSms);
    history.replaceState({}, '', location.pathname);
  }
  if (wMode === 'voice') {
    setTimeout(() => $('#homeVoiceWidgetBtn')?.click(), 300);
  }
  const initModal = qs.get('modal');
  if (initModal === 'split' || initModal === 'sms' || initModal === 'manual') {
    openTxModal({ initialTab: initModal });
  }
  checkDueAlarms();
}

init();
