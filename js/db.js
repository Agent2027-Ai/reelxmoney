const DB_NAME = 'PocketLedgerDB';
const DB_VERSION = 1;
const STORE_NAME = 'state';
const STATE_KEY = 'app_data_v1';
const LS_FALLBACK_KEY = 'pocketledger_state_v1';

export const DEFAULT_CATEGORIES = [
  'Rent', 'EMI', 'Travel', 'Food', 'Lending', 'Fees',
  'Bills', 'Shopping', 'Health', 'Salary', 'Refund', 'Other'
];

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function createEmptyState() {
  return {
    openingBalances: { bank: 0, upi: 0, cash: 0 },
    bankAccounts: [],
    categories: [...DEFAULT_CATEGORIES],
    budgets: {},
    transactions: [],
    reminders: [],
    receivables: [],
    loans: [],
    goals: [],
    settings: {
      currency: '₹',
      theme: 'dark',
      hideBalances: false,
      pinCode: '',
      userUpiId: '',
      userUpiName: 'Reelxmoney User',
      userName: '',
      userEmail: '',
      emailVerified: false,
      msgPermissionGranted: false,
      geminiApiKey: '',
      gdriveClientId: '',
      gdriveAutoBackup: false,
      backupFrequency: 'instant', // 'instant' | 'daily' | 'weekly' | 'monthly' | 'manual'
      lastBackupAt: null,
      lastLocalSaveAt: null,
      lastVerifiedAt: null,
      onboardingDone: false,
      eveningReminder: true,
      upiPayMode: 'ask', // 'ask' | 'single'
      preferredUpiApp: 'any',
      preferredUpiPkg: '',
      preferredUpiName: ''
    }
  };
}

export function createSampleState() {
  return {
    openingBalances: { bank: 0, upi: 4200, cash: 3500 },
    bankAccounts: [
      { id: 'bank_hdfc', name: 'HDFC Bank', upiId: 'yourname@okhdfcbank', last4: '1234', openingBalance: 32000 },
      { id: 'bank_sbi', name: 'SBI Bank', upiId: 'yourname@oksbi', last4: '5678', openingBalance: 20000 }
    ],
    categories: [...DEFAULT_CATEGORIES],
    budgets: { Food: 5000, Travel: 3000, Rent: 12000, Bills: 2500 },
    goals: [
      { id: uid(), name: 'Emergency Fund', targetAmount: 100000, savedAmount: 35000, targetDate: todayISO(180) },
      { id: uid(), name: 'New Phone', targetAmount: 45000, savedAmount: 18000, targetDate: todayISO(90) }
    ],
    transactions: [
      { id: uid(), date: todayISO(-10), time: '09:30', type: 'credit', amount: 45000, category: 'Salary', account: 'bank_hdfc', note: 'Monthly salary credited', createdAt: Date.now() - 864000000 },
      { id: uid(), date: todayISO(-8), time: '11:00', type: 'debit', amount: 12000, category: 'Rent', account: 'bank_hdfc', note: 'House rent', createdAt: Date.now() - 691200000 },
      { id: uid(), date: todayISO(-5), time: '13:20', type: 'debit', amount: 380, category: 'Food', account: 'upi', note: 'Lunch with colleagues', createdAt: Date.now() - 432000000 },
      { id: uid(), date: todayISO(-4), time: '18:40', type: 'debit', amount: 1250, category: 'Travel', account: 'upi', note: 'Metro card & cab', createdAt: Date.now() - 345600000 },
      { id: uid(), date: todayISO(-3), time: '10:05', type: 'debit', amount: 2500, category: 'Fees', account: 'bank_hdfc', note: 'Course renewal fee', createdAt: Date.now() - 259200000 },
      { id: uid(), date: todayISO(-2), time: '19:10', type: 'debit', amount: 620, category: 'Food', account: 'cash', note: 'Groceries & fruits', createdAt: Date.now() - 172800000 },
      { id: uid(), date: todayISO(-1), time: '20:30', type: 'debit', amount: 450, category: 'Food', account: 'upi', note: 'Dinner order', createdAt: Date.now() - 72000000 },
      { id: uid(), date: todayISO(0), time: '09:15', type: 'debit', amount: 180, category: 'Travel', account: 'cash', note: 'Auto rickshaw', createdAt: Date.now() - 14400000 },
      { id: uid(), date: todayISO(0), time: '12:45', type: 'debit', amount: 260, category: 'Food', account: 'upi', note: 'Coffee & snacks', createdAt: Date.now() - 3600000 }
    ],
    reminders: [
      { id: uid(), title: 'Bike Loan EMI', category: 'EMI', amount: 4200, dueDate: todayISO(2), account: 'bank', recurrence: 'monthly', alarmEnabled: true, status: 'upcoming' },
      { id: uid(), title: 'Wi-Fi Broadband Bill', category: 'Bills', amount: 999, dueDate: todayISO(5), account: 'upi', recurrence: 'monthly', alarmEnabled: true, status: 'upcoming' },
      { id: uid(), title: 'Next Month Rent', category: 'Rent', amount: 12000, dueDate: todayISO(22), account: 'bank', recurrence: 'monthly', alarmEnabled: true, status: 'upcoming' }
    ],
    receivables: [
      {
        id: uid(),
        source: 'Rahul (Lent for travel)',
        totalAmount: 5000,
        receivedAmount: 2000,
        expectedDate: todayISO(4),
        status: 'partial',
        note: 'Paid ₹2,000 via UPI, remaining ₹3,000 promised soon',
        history: [{ date: todayISO(-3), amount: 2000, account: 'upi', nextDueDate: todayISO(4) }]
      },
      {
        id: uid(),
        source: 'Freelance UI Task — Amit',
        totalAmount: 8500,
        receivedAmount: 0,
        expectedDate: todayISO(7),
        status: 'pending',
        note: 'Landing page delivery',
        history: []
      }
    ],
    loans: [
      {
        id: uid(),
        name: 'Two-Wheeler Loan',
        totalAmount: 100800,
        emiAmount: 4200,
        totalMonths: 24,
        paidMonths: 11,
        nextDueDate: todayISO(2),
        account: 'bank',
        interestRate: 9.5
      },
      {
        id: uid(),
        name: 'Laptop No-Cost EMI',
        totalAmount: 54000,
        emiAmount: 4500,
        totalMonths: 12,
        paidMonths: 8,
        nextDueDate: todayISO(10),
        account: 'bank',
        interestRate: 0
      }
    ],
    settings: {
      ...createEmptyState().settings,
      currency: '₹',
      theme: 'dark'
    }
  };
}

function openIDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('No IndexedDB'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadState() {
  if (new URLSearchParams(location.search).get('demo') === '1') {
    return createSampleState();
  }
  try {
    const db = await openIDB();
    const data = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(STATE_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (data) return normalizeState(data);
  } catch (_) {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (raw) {
      try { return normalizeState(JSON.parse(raw)); } catch (_) {}
    }
  }
  const initial = normalizeState(createSampleState());
  await saveState(initial);
  return initial;
}

export async function saveState(state) {
  if (state?.settings) state.settings.lastLocalSaveAt = new Date().toISOString();
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(state));
  } catch (_) {}
  try {
    const db = await openIDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(state, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (_) {}
}

export function normalizeState(data) {
  const base = createEmptyState();
  const bankAccounts = Array.isArray(data.bankAccounts) ? data.bankAccounts : [];
  const openingBalances = { ...base.openingBalances, ...(data.openingBalances || {}) };
  // Prevent orphaned legacy bank balance from inflating Combined Total once linked banks exist
  if (bankAccounts.length > 0) openingBalances.bank = 0;
  return {
    openingBalances,
    bankAccounts,
    categories: Array.isArray(data.categories) && data.categories.length ? data.categories : [...DEFAULT_CATEGORIES],
    budgets: { ...(data.budgets || {}) },
    transactions: Array.isArray(data.transactions) ? data.transactions : [],
    reminders: Array.isArray(data.reminders)
      ? data.reminders.map((r) => ({
          ...r,
          alarmEnabled: r.alarmEnabled !== false,
          alertDaysBefore: Number.isFinite(Number(r.alertDaysBefore)) ? Math.max(0, Number(r.alertDaysBefore)) : 3
        }))
      : [],
    receivables: Array.isArray(data.receivables)
      ? data.receivables.map((r) => ({
          ...r,
          alertEnabled: r.alertEnabled !== false,
          alertDaysBefore: Number.isFinite(Number(r.alertDaysBefore)) ? Math.max(0, Number(r.alertDaysBefore)) : 3
        }))
      : [],
    loans: Array.isArray(data.loans)
      ? data.loans.map((l) => ({
          ...l,
          alertEnabled: l.alertEnabled !== false,
          alertDaysBefore: Number.isFinite(Number(l.alertDaysBefore)) ? Math.max(0, Number(l.alertDaysBefore)) : 3
        }))
      : [],
    goals: Array.isArray(data.goals) ? data.goals : [],
    settings: { ...base.settings, ...(data.settings || {}) }
  };
}

export function computeBalances(state) {
  const bankMap = {};
  for (const b of (state.bankAccounts || [])) {
    bankMap[b.id] = Number(b.openingBalance) || 0;
  }

  const bal = {
    bank: Number(state.openingBalances.bank) || 0,
    upi: Number(state.openingBalances.upi) || 0,
    cash: Number(state.openingBalances.cash) || 0,
    banks: bankMap
  };

  for (const tx of state.transactions) {
    const amt = Number(tx.amount) || 0;
    const delta = tx.type === 'credit' ? amt : tx.type === 'debit' ? -amt : 0;
    if (delta === 0) continue;

    if (bankMap[tx.account] !== undefined) {
      bankMap[tx.account] += delta;
    } else if (tx.account === 'bank' && state.bankAccounts?.length) {
      bankMap[state.bankAccounts[0].id] += delta;
    } else if (bal[tx.account] !== undefined) {
      bal[tx.account] += delta;
    }
  }

  const banksSum = Object.values(bankMap).reduce((s, v) => s + v, 0);
  bal.bankTotal = state.bankAccounts?.length ? banksSum : bal.bank;
  bal.total = bal.bankTotal + bal.upi + bal.cash;
  return bal;
}

export function formatMoney(amount, currency = '₹') {
  const num = Number(amount) || 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}${currency}${Math.abs(num).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export function reconcileAccountBalance(state, accountId, actualBalance, sourceLabel = 'Balance Verified') {
  const actual = Number(actualBalance);
  if (Number.isNaN(actual)) return { changed: false, diff: 0 };

  const bal = computeBalances(state);
  let current = 0;
  if (accountId === 'upi') current = bal.upi;
  else if (accountId === 'cash') current = bal.cash;
  else if (bal.banks[accountId] !== undefined) current = bal.banks[accountId];
  else if (accountId === 'bank') current = bal.bankTotal;

  const diff = Math.round((actual - current) * 100) / 100;
  state.settings.lastVerifiedAt = new Date().toISOString();

  if (Math.abs(diff) < 0.01) {
    return { changed: false, diff: 0 };
  }

  state.transactions.push({
    id: uid(),
    date: todayISO(0),
    time: nowTime(),
    type: diff > 0 ? 'credit' : 'debit',
    amount: Math.abs(diff),
    category: 'Other',
    account: accountId,
    note: `${sourceLabel} (Exact Bal: ${formatMoney(actual, state.settings.currency)})`,
    verified: true,
    isAdjustment: true,
    createdAt: Date.now()
  });

  return { changed: true, diff };
}
