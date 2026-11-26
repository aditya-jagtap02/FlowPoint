export const PAYMENT_METHODS = [
  {
    id: 'card',
    label: 'Card',
    subtitle: 'Visa, Mastercard, RuPay',
  },
  {
    id: 'upi',
    label: 'UPI',
    subtitle: 'GPay, PhonePe, Paytm, ID',
  },
  {
    id: 'netbanking',
    label: 'Net Banking',
    subtitle: 'HDFC, ICICI, SBI, Axis',
  },
  {
    id: 'wallets',
    label: 'Wallets',
    subtitle: 'Paytm, Amazon Pay, Mobikwik',
  },
];

export const UPI_APPS = [
  { id: 'gpay', name: 'Google Pay', handleHint: 'okaxis' },
  { id: 'phonepe', name: 'PhonePe', handleHint: 'ybl' },
  { id: 'paytm', name: 'Paytm UPI', handleHint: 'paytm' },
  { id: 'other', name: 'Other UPI ID', handleHint: 'upi' },
];

export const NETBANKING_BANKS = [
  { id: 'hdfc', name: 'HDFC Bank', shortCode: 'HDFC' },
  { id: 'icici', name: 'ICICI Bank', shortCode: 'ICICI' },
  { id: 'sbi', name: 'SBI', shortCode: 'SBI' },
  { id: 'axis', name: 'Axis Bank', shortCode: 'AXIS' },
  { id: 'other', name: 'Other banks', shortCode: 'BANK' },
];

export const OTHER_BANKS_LIST = [
  'Kotak Mahindra Bank',
  'Yes Bank',
  'Bank of Baroda',
  'Punjab National Bank',
  'IDFC FIRST Bank',
];

export const WALLET_PROVIDERS = [
  { id: 'paytm', name: 'Paytm', note: 'Simulated wallet balance' },
  { id: 'amazon_pay', name: 'Amazon Pay', note: 'Simulated linked wallet' },
  { id: 'mobikwik', name: 'Mobikwik', note: 'Simulated instant wallet' },
];

export const formatInrAmount = (amountInSubunits) =>
  `₹${((Number(amountInSubunits) || 0) / 100).toLocaleString('en-IN')}`;

export const detectCardBrand = (rawNumber) => {
  const digits = String(rawNumber || '').replace(/\D/g, '');
  if (!digits) return '';
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) return 'Mastercard';
  if (/^(34|37)/.test(digits)) return 'Amex';
  if (/^(60|65|81|82|508)/.test(digits)) return 'RuPay';
  return 'Card';
};

export const formatCardNumber = (value) => {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 19);
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
};

export const formatExpiryInput = (value, previousValue = '') => {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 4);
  if (digits.length <= 2) {
    if (digits.length === 2 && previousValue.length < value.length && !value.includes('/')) {
      return `${digits}/`;
    }
    return digits;
  }
  return `${digits.slice(0, 2)}/${digits.slice(2)}`;
};

export const validateCardDetails = ({ cardholderName, cardNumber, expiry, cvv }, now = new Date()) => {
  const errors = {};
  const trimmedName = String(cardholderName || '').trim();
  const digits = String(cardNumber || '').replace(/\D/g, '');
  const trimmedExpiry = String(expiry || '').trim();
  const trimmedCvv = String(cvv || '').trim();

  if (trimmedName.length < 2) {
    errors.cardholderName = 'Enter the cardholder name.';
  }

  if (digits.length < 13 || digits.length > 19 || /^0+$/.test(digits)) {
    errors.cardNumber = 'Enter a valid 13 to 19 digit demo card number.';
  }

  const expiryMatch = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(trimmedExpiry);
  if (!expiryMatch) {
    errors.expiry = 'Use MM/YY format with a valid month (01–12).';
  } else {
    const expMonth = Number(expiryMatch[1]);
    const expYear = 2000 + Number(expiryMatch[2]);
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    if (expYear < currentYear || (expYear === currentYear && expMonth < currentMonth)) {
      errors.expiry = 'Card expiry date cannot be in the past.';
    }
  }

  if (!/^\d{3,4}$/.test(trimmedCvv)) {
    errors.cvv = 'CVV must be 3 or 4 digits.';
  }

  return errors;
};

export const validateUpiId = (upiId) => {
  const trimmed = String(upiId || '').trim();
  if (!trimmed) {
    return 'Enter a demo UPI ID such as demo@upi.';
  }
  if (!/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(trimmed)) {
    return 'Enter a valid UPI ID format (for example: demo@upi).';
  }
  return '';
};
