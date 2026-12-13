export function isVoiceSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function startVoiceCapture({ onStart, onResult, onError, onEnd }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    onError?.('Voice recognition is not supported in this browser. Try Chrome or Android APK.');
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
  Rent: ['rent', 'house', 'room', 'flat', 'kiraya', 'makan', 'pg'],
  EMI: ['emi', 'loan', 'installment', 'kist', 'kisht'],
  Travel: ['travel', 'uber', 'ola', 'rapido', 'auto', 'bus', 'train', 'metro', 'cab', 'petrol', 'diesel', 'fuel', 'flight', 'ticket', 'safar', 'irctc', 'fastag'],
  Food: ['food', 'lunch', 'dinner', 'breakfast', 'coffee', 'tea', 'chai', 'nashta', 'khana', 'snack', 'grocery', 'groceries', 'sabzi', 'milk', 'doodh', 'zomato', 'swiggy', 'blinkit', 'zepto', 'bigbasket', 'restaurant', 'hotel', 'cafe', 'pizza', 'burger', 'biryani', 'samosa', 'maggi'],
  Lending: ['lent', 'lend', 'lending', 'borrowed', 'friend', 'udhar', 'udhaar', 'dost'],
  Fees: ['fee', 'fees', 'tuition', 'course', 'school', 'college', 'coaching', 'exam'],
  Bills: ['bill', 'electricity', 'bijli', 'wifi', 'broadband', 'internet', 'recharge', 'mobile', 'jio', 'airtel', 'vi', 'water', 'pani', 'gas', 'cylinder', 'netflix', 'spotify'],
  Shopping: ['shop', 'shopping', 'clothes', 'kapde', 'amazon', 'flipkart', 'myntra', 'meesho', 'nykaa', 'shoes', 'market', 'dmart', 'd-mart', 'mart', 'mall', 'reliance', 'store', 'croma', 'zepto'],
  Health: ['health', 'medicine', 'dawai', 'dawa', 'doctor', 'hospital', 'pharmacy', 'medical', 'clinic', 'apollo', 'pharmeasy', '1mg', 'gym', 'cult'],
  Salary: ['salary', 'payroll', 'stipend', 'tankhwa', 'pagar', 'bonus', 'freelance'],
  Refund: ['refund', 'cashback', 'wapas', 'return']
};

function normalizeSpokenNumbers(text) {
  const UNITS = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19
  };
  const TENS = {
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
  };
  const MULTS = { hundred: 100, thousand: 1000, lakh: 100000, lac: 100000 };
  const isNumWord = (w) => (w in UNITS) || (w in TENS) || (w in MULTS);

  const tokens = (text || '').toLowerCase().split(/(\s+)/);
  const out = [];
  let i = 0;

  while (i < tokens.length) {
    const clean = tokens[i].replace(/[^a-z]/g, '');
    if (!clean || !isNumWord(clean)) {
      out.push(tokens[i]);
      i++;
      continue;
    }

    let total = 0;
    let current = 0;
    let j = i;
    let lastNumIdx = i;

    while (j < tokens.length) {
      const tok = tokens[j];
      if (/^\s+$/.test(tok)) { j++; continue; }
      const w = tok.replace(/[^a-z]/g, '');
      if (w === 'and' && j + 2 < tokens.length) {
        const nextW = tokens[j + 2].replace(/[^a-z]/g, '');
        if (isNumWord(nextW)) { j++; continue; }
        break;
      }
      if (w in UNITS) {
        current += UNITS[w];
        lastNumIdx = j;
      } else if (w in TENS) {
        current += TENS[w];
        lastNumIdx = j;
      } else if (w === 'hundred') {
        current = (current || 1) * 100;
        lastNumIdx = j;
      } else if (w in MULTS) {
        total += (current || 1) * MULTS[w];
        current = 0;
        lastNumIdx = j;
      } else {
        break;
      }
      j++;
    }

    out.push(String(total + current));
    i = lastNumIdx + 1;
  }

  return out.join('');
}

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

function isoDateOffset(days = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function parseVoiceCommand(text, categories = [], bankAccounts = []) {
  const lower = normalizeSpokenNumbers(text).trim();

  let type = 'debit';
  if (/\b(received|credited|got|salary|income|refund|earned|mila|mili|aaya|aaye|tankhwa|pagar)\b/.test(lower)) {
    type = 'credit';
  }

  let amount = '';
  const kMatch = lower.match(/(\d+(?:\.\d+)?)\s*k\b/);
  if (kMatch) {
    amount = String(Math.round(parseFloat(kMatch[1]) * 1000));
  } else {
    const numMatch = lower.replace(/,/g, '').match(/(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)/);
    if (numMatch) amount = numMatch[1];
  }

  let date = isoDateOffset(0);
  if (/\b(yesterday|kal)\b/.test(lower)) date = isoDateOffset(-1);

  let account = 'upi';
  let matchedBank = false;
  for (const b of (bankAccounts || [])) {
    const firstWord = (b.name || '').toLowerCase().split(/\s+/)[0];
    if (firstWord && firstWord.length >= 3 && new RegExp(`\\b${firstWord}\\b`).test(lower)) {
      account = b.id;
      matchedBank = true;
      break;
    }
    if (b.last4 && lower.includes(b.last4)) {
      account = b.id;
      matchedBank = true;
      break;
    }
  }
  if (!matchedBank) {
    if (/\b(cash|nakad|nagad)\b/.test(lower)) account = 'cash';
    else if (/\b(bank|card|account|neft|imps|netbanking|khata)\b/.test(lower)) {
      account = bankAccounts?.[0]?.id || 'bank';
    } else if (/\b(upi|gpay|phonepe|paytm|bhim|online)\b/.test(lower)) {
      account = 'upi';
    }
  }

  return {
    type,
    amount,
    account,
    date,
    category: detectCategory(lower, categories),
    note: (text || '').trim()
  };
}

/**
 * Zero-Setup Built-in AI Voice Engine (100% Offline, Instant, Multi-Item + Hinglish + Number Words)
 */
export function parseMultiVoiceCommands(text, categories = [], bankAccounts = []) {
  const cleaned = (text || '').trim();
  if (!cleaned) return [];

  const normalized = normalizeSpokenNumbers(cleaned);
  const parts = normalized.split(/\s+(?:and|aur|also|then|plus)\s+|,\s*/i).map((s) => s.trim()).filter(Boolean);
  const numberedParts = parts.filter((p) => /\d/.test(p));

  if (numberedParts.length > 1) {
    const globalDate = /\b(yesterday|kal)\b/i.test(cleaned) ? isoDateOffset(-1) : isoDateOffset(0);
    return numberedParts.map((seg) => {
      const p = parseVoiceCommand(seg, categories, bankAccounts);
      if (!/\b(yesterday|kal|today|aaj)\b/i.test(seg)) p.date = globalDate;
      return p;
    }).filter((x) => parseFloat(x.amount) > 0);
  }

  const single = parseVoiceCommand(cleaned, categories, bankAccounts);
  return parseFloat(single.amount) > 0 ? [single] : [];
}

export async function parseVoiceHybridAI(transcript, categories = [], bankAccounts = []) {
  return parseMultiVoiceCommands(transcript, categories, bankAccounts).map((x) => ({ ...x, aiSource: 'smart-ai' }));
}

/* ==================== INDIAN BANK / UPI SMS PARSER (WITH AVL BAL & BANK LAST 4) ==================== */
export function parseBankSMS(sms, categories = [], bankAccounts = []) {
  const text = (sms || '').trim();
  const lower = text.toLowerCase();

  let type = 'debit';
  if (/\b(credited|received|deposited|cr\b|refund)\b/.test(lower) && !/\b(debited|spent|paid|withdrawn|dr\b)\b/.test(lower)) {
    type = 'credit';
  }

  let amount = '';
  const amtMatch = text.match(/(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.\d{1,2})?)/i)
    || text.match(/(?:debited|credited|paid|sent|spent)\s*(?:by|with|of)?\s*(?:rs\.?|inr|₹)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  if (amtMatch) amount = amtMatch[1].replace(/,/g, '');

  let availableBalance = null;
  const balMatch = text.match(/(?:avl\.?\s*bal|avail(?:able)?\s*bal(?:ance)?|bal(?:ance)?)\s*(?:is|:|-)?\s*(?:rs\.?|inr|₹)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  if (balMatch) {
    const parsedBal = parseFloat(balMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(parsedBal)) availableBalance = parsedBal;
  }

  let account = 'upi';
  const last4Match = text.match(/(?:a\/c|acct|account|card)\s*(?:no\.?)?\s*(?:xx|\*+|x+)?(\d{4})\b/i);
  const bankLast4 = last4Match ? last4Match[1] : '';

  let matchedBank = null;
  if (bankAccounts?.length) {
    if (bankLast4) matchedBank = bankAccounts.find((b) => b.last4 === bankLast4);
    if (!matchedBank) {
      matchedBank = bankAccounts.find((b) => {
        const fw = (b.name || '').toLowerCase().split(/\s+/)[0];
        return fw && fw.length >= 3 && lower.includes(fw);
      });
    }
  }

  if (matchedBank) {
    account = matchedBank.id;
  } else if (/\b(upi|vpa|gpay|phonepe|paytm|@ok|@ybl|@ibl|@axl)\b/.test(lower)) {
    account = 'upi';
  } else if (/\bcash\b/.test(lower)) {
    account = 'cash';
  } else {
    account = bankAccounts?.[0]?.id || 'bank';
  }

  let merchant = '';
  const merchMatch = text.match(/(?:to|at|towards|vpa|from)\s+([A-Za-z0-9@._ -]{2,32}?)(?:\s+(?:on|via|ref|upi|avl|bal|using|\.|,|;)|$)/i);
  if (merchMatch) merchant = merchMatch[1].trim();

  let date = '';
  const dMatch = text.match(/\b(\d{2})[-\/](\d{2})[-\/](\d{2,4})\b/);
  if (dMatch) {
    const yr = dMatch[3].length === 2 ? `20${dMatch[3]}` : dMatch[3];
    date = `${yr}-${dMatch[2]}-${dMatch[1]}`;
  }

  return {
    type,
    amount,
    account,
    bankLast4,
    availableBalance,
    category: detectCategory(`${lower} ${merchant.toLowerCase()}`, categories),
    date: date || undefined,
    note: merchant ? `SMS: ${merchant}` : text.slice(0, 60)
  };
}
