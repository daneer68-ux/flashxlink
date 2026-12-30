const IDENTITY_STORAGE_KEY = 'flashlink_customer_identity';

export interface CustomerIdentity {
  name: string;
  code4: string;
  customerTag: string;
}

function generateFourDigits(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function cleanNamePrefix(raw: string, code4: string): string {
  let clean = raw.trim().replace(/\s+/g, ' ');
  const suffixPattern = new RegExp(`[-_ ]?${code4}$`);
  clean = clean.replace(suffixPattern, '').trim();
  clean = clean.replace(/[^a-zA-Z0-9 _.-]/g, '').trim().slice(0, 20);
  return clean || 'Guest';
}

/** Loads or creates a permanent short returning identity such as "Guest-4821". */
export function getOrCreateCustomerIdentity(): CustomerIdentity {
  try {
    const raw = localStorage.getItem(IDENTITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CustomerIdentity>;
      if (parsed.code4 && /^\d{4}$/.test(parsed.code4)) {
        const name = cleanNamePrefix(parsed.name || 'Guest', parsed.code4);
        const identity: CustomerIdentity = {
          name,
          code4: parsed.code4,
          customerTag: `${name}-${parsed.code4}`,
        };
        return identity;
      }
    }
  } catch {
    // Fallback to generating fresh permanent 4-digit tag
  }

  const code4 = generateFourDigits();
  const created: CustomerIdentity = {
    name: 'Guest',
    code4,
    customerTag: `Guest-${code4}`,
  };
  try {
    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(created));
  } catch {
    // Ignore storage quota issues cleanly
  }
  return created;
}

/** Updates only the readable name prefix while preserving the permanent 4-digit phone tag. */
export function updateCustomerIdentityName(rawName: string): CustomerIdentity {
  const current = getOrCreateCustomerIdentity();
  const name = cleanNamePrefix(rawName, current.code4);
  const updated: CustomerIdentity = {
    name,
    code4: current.code4,
    customerTag: `${name}-${current.code4}`,
  };
  try {
    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota issues cleanly
  }
  return updated;
}
