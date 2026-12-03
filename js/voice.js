export function isVoiceSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function startVoiceCapture({ onStart, onResult, onError, onEnd }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    onError?.('Voice recognition is not supported in this browser. Try Chrome or Edge.');
    return null;
  }

  const rec = new SR();
  rec.lang = 'en-IN';
  rec.interimResults = false;
  rec.maxAlternatives = 1;

  rec.onstart = () => onStart?.();
  rec.onresult = (e) => {
    const transcript = e.results?.[0]?.[0]?.transcript || '';
    onResult?.(transcript);
  };
  rec.onerror = (e) => {
    onError?.(e.error === 'not-allowed' ? 'Microphone permission denied.' : `Voice error: ${e.error}`);
  };
  rec.onend = () => onEnd?.();

  try {
    rec.start();
  } catch (err) {
    onError?.(err.message);
  }
  return rec;
}

const KEYWORD_MAP = {
  Rent: ['rent', 'house', 'room', 'flat', 'kiraya', 'makan'],
  EMI: ['emi', 'loan', 'installment', 'kist', 'kisht'],
  Travel: ['travel', 'uber', 'ola', 'rapido', 'auto', 'bus', 'train', 'metro', 'cab', 'petrol', 'diesel', 'fuel', 'flight', 'ticket', 'safar'],
  Food: ['food', 'lunch', 'dinner', 'breakfast', 'coffee', 'tea', 'chai', 'nashta', 'khana', 'snack', 'grocery', 'groceries', 'sabzi', 'milk', 'doodh', 'zomato', 'swiggy', 'restaurant', 'hotel'],
  Lending: ['lent', 'lend', 'lending', 'borrowed', 'friend', 'udhar', 'udhaar', 'dost'],
  Fees: ['fee', 'fees', 'tuition', 'course', 'school', 'college', 'coaching'],
  Bills: ['bill', 'electricity', 'bijli', 'wifi', 'broadband', 'internet', 'recharge', 'mobile', 'water', 'pani', 'gas', 'cylinder'],
  Shopping: ['shop', 'shopping', 'clothes', 'kapde', 'amazon', 'flipkart', 'myntra', 'shoes', 'market', 'dmart', 'd-mart', 'mart', 'mall', 'reliance', 'store'],
  Health: ['health', 'medicine', 'dawai', 'dawa', 'doctor', 'hospital', 'pharmacy', 'medical', 'clinic'],
  Salary: ['salary', 'payroll', 'stipend', 'tankhwa', 'pagar'],
  Refund: ['refund', 'cashback', 'wapas']
};

function detectCategory(lower, categories = []) {
  for (const cat of categories) {
    if (lower.includes(cat.toLowerCase())) return cat;
  }
  for (const [cat, words] of Object.entries(KEYWORD_MAP)) {
    if (words.some((w) => new RegExp(`\\b${w}\\b`).test(lower))) {
      return categories.includes(cat) ? cat : 'Other';
    }
  }
  return 'Other';
}

export function parseVoiceCommand(text, categories = []) {
  const lower = (text || '').toLowerCase().trim();

  // Type detection (English + Hinglish)
  let type = 'debit';
  if (/\b(transfer|moved|withdraw|withdrew|nikala|nikale|deposit|deposited|jama)\b/.test(lower)) {
    type = 'transfer';
  } else if (/\b(received|credited|got|salary|income|refund|earned|mila|mili|aaya|aaye|tankhwa|pagar)\b/.test(lower)) {
    type = 'credit';
  }

  // Amount detection (supports "500", "1,200", "2.5k", "rs 450", "500 rupaye")
  let amount = '';
  const kMatch = lower.match(/(\d+(?:\.\d+)?)\s*k\b/);
  if (kMatch) {
    amount = String(Math.round(parseFloat(kMatch[1]) * 1000));
  } else {
    const numMatch = lower.replace(/,/g, '').match(/(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)/);
    if (numMatch) amount = numMatch[1];
  }

  // Account detection
  let account = 'upi';
  let toAccount = 'cash';
  if (type === 'transfer') {
    if (/bank\s+to\s+cash|atm|withdraw|nikala/.test(lower)) { account = 'bank'; toAccount = 'cash'; }
    else if (/bank\s+to\s+upi/.test(lower)) { account = 'bank'; toAccount = 'upi'; }
    else if (/cash\s+to\s+bank|deposit|jama/.test(lower)) { account = 'cash'; toAccount = 'bank'; }
    else if (/upi\s+to\s+bank/.test(lower)) { account = 'upi'; toAccount = 'bank'; }
    else if (/upi\s+to\s+cash/.test(lower)) { account = 'upi'; toAccount = 'cash'; }
    else if (/cash\s+to\s+upi/.test(lower)) { account = 'cash'; toAccount = 'upi'; }
  } else {
    if (/\b(cash|nakad|nagad)\b/.test(lower)) account = 'cash';
    else if (/\b(bank|card|account|neft|imps|netbanking|khata)\b/.test(lower)) account = 'bank';
    else if (/\b(upi|gpay|phonepe|paytm|bhim|online)\b/.test(lower)) account = 'upi';
  }

  return {
    type,
    amount,
    account,
    toAccount,
    category: detectCategory(lower, categories),
    note: text.trim()
  };
}

/* ==================== INDIAN BANK / UPI SMS PARSER ==================== */
export function parseBankSMS(sms, categories = []) {
  const text = (sms || '').trim();
  const lower = text.toLowerCase();

  let type = 'debit';
  if (/\b(credited|received|deposited|cr\b|refund)\b/.test(lower) && !/\b(debited|spent|paid|withdrawn|dr\b)\b/.test(lower)) {
    type = 'credit';
  } else if (/\b(atm|withdrawn\s+at\s+atm|cash\s+withdrawal)\b/.test(lower)) {
    type = 'transfer';
  }

  // Match currency amounts like "Rs. 450.00", "INR 1,250.50", "₹500"
  let amount = '';
  const amtMatch = text.match(/(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.\d{1,2})?)/i)
    || text.match(/(?:debited|credited|paid|sent|spent)\s*(?:by|with|of)?\s*(?:rs\.?|inr|₹)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  if (amtMatch) {
    amount = amtMatch[1].replace(/,/g, '');
  }

  // Account / Mode
  let account = 'bank';
  let toAccount = 'cash';
  if (type === 'transfer') {
    account = 'bank';
    toAccount = 'cash';
  } else if (/\b(upi|vpa|gpay|phonepe|paytm|@ok|@ybl|@ibl|@axl)\b/.test(lower)) {
    account = 'upi';
  } else if (/\bcash\b/.test(lower)) {
    account = 'cash';
  }

  // Extract merchant / payee
  let merchant = '';
  const merchMatch = text.match(/(?:to|at|towards|vpa|from)\s+([A-Za-z0-9@._ -]{2,32}?)(?:\s+(?:on|via|ref|upi|avl|bal|using|\.|,|;)|$)/i);
  if (merchMatch) merchant = merchMatch[1].trim();

  // Extract date if DD-MM-YYYY or DD/MM/YY
  let date = '';
  const dMatch = text.match(/\b(\d{2})[-\/](\d{2})[-\/](\d{2,4})\b/);
  if (dMatch) {
    const yr = dMatch[3].length === 2 ? `20${dMatch[3]}` : dMatch[3];
    date = `${yr}-${dMatch[2]}-${dMatch[1]}`;
  }

  const category = detectCategory(`${lower} ${merchant.toLowerCase()}`, categories);

  return {
    type,
    amount,
    account,
    toAccount,
    category,
    date: date || undefined,
    note: merchant ? `SMS: ${merchant}` : text.slice(0, 60)
  };
}
