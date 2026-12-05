import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface OwnerPersonalProfile {
  fullName: string;
  age: string;
  city: string;
  school: string;
  educationClass: string;
  subject: string;
  isHafizEQuran: boolean;
  hifzMadrasa: string;
  quranTeacher: string;
  madrasaNazim: string;
  friends: string[];
  hasBestFriend: boolean;
  updatedAt: number;
}

export interface OwnerMemoryEntry {
  id: string;
  category: 'education' | 'islamic' | 'personal' | 'preference';
  content: string;
  createdAt: number;
}

interface OwnerStoreFile {
  profile: OwnerPersonalProfile;
  memories: OwnerMemoryEntry[];
  claimedPasscodeHash?: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'owner-private-profile.json');

if (!STORE_PATH.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid owner profile store path.');
}

const EPHEMERAL_SIGNING_SECRET =
  (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

const DEFAULT_OWNER_PROFILE: OwnerPersonalProfile = {
  fullName: 'Hafiz Zia',
  age: '16 years',
  city: 'Samundri, Faisalabad',
  school: 'Government High School Number 2',
  educationClass: '10th-class student',
  subject: 'Computer Science',
  isHafizEQuran: true,
  hifzMadrasa: 'Faizan-e-Madina, Samundri',
  quranTeacher: 'Qari Waheed Sahib',
  madrasaNazim: 'Qari Shoaib Sahib',
  friends: ['Fida Hussain', 'Umar', 'Abdur Rahman', 'Saban', 'Talha'],
  hasBestFriend: false,
  updatedAt: Date.now(),
};

const loginAttempts = new Map<string, { failures: number; lockedUntil: number }>();

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readStoreFile(): OwnerStoreFile {
  ensureDataDir();
  if (!fs.existsSync(STORE_PATH)) {
    const initial: OwnerStoreFile = {
      profile: { ...DEFAULT_OWNER_PROFILE },
      memories: [],
    };
    writeStoreFile(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<OwnerStoreFile>;
    const rawFriends = parsed.profile?.friends;
    const sanitizedFriends = Array.isArray(rawFriends)
      ? Array.from(
          new Set(
            rawFriends
              .filter((f): f is string => typeof f === 'string')
              .map((f) => f.trim().slice(0, 60))
              .filter((f) => f.length > 0 && !isRestrictedPrivatePii(f))
          )
        ).slice(0, 20)
      : [];

    const profile: OwnerPersonalProfile = {
      ...DEFAULT_OWNER_PROFILE,
      ...(parsed.profile || {}),
      city:
        typeof parsed.profile?.city === 'string' &&
        parsed.profile.city.trim() &&
        !isRestrictedPrivatePii(parsed.profile.city)
          ? parsed.profile.city.trim().slice(0, 80)
          : DEFAULT_OWNER_PROFILE.city,
      isHafizEQuran:
        typeof parsed.profile?.isHafizEQuran === 'boolean'
          ? parsed.profile.isHafizEQuran
          : true,
      friends:
        sanitizedFriends.length > 0
          ? sanitizedFriends
          : [...DEFAULT_OWNER_PROFILE.friends],
      hasBestFriend:
        typeof parsed.profile?.hasBestFriend === 'boolean'
          ? parsed.profile.hasBestFriend
          : false,
    };
    const memories = Array.isArray(parsed.memories)
      ? parsed.memories.filter(
          (m): m is OwnerMemoryEntry =>
            Boolean(m && typeof m.id === 'string' && typeof m.content === 'string')
        )
      : [];
    return {
      profile,
      memories,
      claimedPasscodeHash:
        typeof parsed.claimedPasscodeHash === 'string'
          ? parsed.claimedPasscodeHash
          : undefined,
    };
  } catch {
    return {
      profile: { ...DEFAULT_OWNER_PROFILE },
      memories: [],
    };
  }
}

function writeStoreFile(store: OwnerStoreFile): void {
  ensureDataDir();
  const tmpPath = path.resolve(DATA_DIR, `.owner-profile-${crypto.randomUUID()}.tmp`);
  if (!tmpPath.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid temporary store path.');
  }
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, STORE_PATH);
}

function hashPasscodeScrypt(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasscodeScrypt(passcode: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(passcode, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function getEnvPasscode(): string {
  return (process.env.OWNER_PRIVATE_PASSCODE || '').trim();
}

export function getOwnerAuthStatus(): {
  envPasscodeConfigured: boolean;
  claimedOnServer: boolean;
  authConfigured: boolean;
  needsFirstRunSetup: boolean;
} {
  const envPasscode = getEnvPasscode();
  if (envPasscode.length > 0) {
    return {
      envPasscodeConfigured: true,
      claimedOnServer: true,
      authConfigured: true,
      needsFirstRunSetup: false,
    };
  }
  const store = readStoreFile();
  const claimed = Boolean(store.claimedPasscodeHash);
  return {
    envPasscodeConfigured: false,
    claimedOnServer: claimed,
    authConfigured: claimed,
    needsFirstRunSetup: !claimed,
  };
}

export function checkOwnerLoginRateLimit(clientKey: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const entry = loginAttempts.get(clientKey);
  if (!entry) return { allowed: true, retryAfterSec: 0 };
  const remainingMs = entry.lockedUntil - Date.now();
  if (remainingMs <= 0) {
    if (entry.lockedUntil > 0) loginAttempts.delete(clientKey);
    return { allowed: true, retryAfterSec: 0 };
  }
  return {
    allowed: false,
    retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)),
  };
}

export function recordOwnerLoginFailure(clientKey: string): void {
  const prev = loginAttempts.get(clientKey) ?? { failures: 0, lockedUntil: 0 };
  const failures = prev.failures + 1;
  const lockedUntil = failures >= 5 ? Date.now() + 5 * 60 * 1000 : 0;
  loginAttempts.set(clientKey, { failures, lockedUntil });
}

export function clearOwnerLoginFailures(clientKey: string): void {
  loginAttempts.delete(clientKey);
}

export function claimFirstRunOwnerPasscode(passcode: string):
  | { ok: true; token: string }
  | { ok: false; status: number; error: string } {
  const clean = passcode.trim();
  if (clean.length < 6 || clean.length > 128) {
    return {
      ok: false,
      status: 400,
      error: 'Owner passcode must be between 6 and 128 characters.',
    };
  }
  const envPasscode = getEnvPasscode();
  if (envPasscode.length > 0) {
    return {
      ok: false,
      status: 409,
      error: 'Owner passcode is already configured in environment variables.',
    };
  }
  const store = readStoreFile();
  if (store.claimedPasscodeHash) {
    return {
      ok: false,
      status: 409,
      error: 'Owner passcode has already been claimed on this server.',
    };
  }
  store.claimedPasscodeHash = hashPasscodeScrypt(clean);
  writeStoreFile(store);
  return { ok: true, token: issueOwnerToken() };
}

export function verifyOwnerPasscodeAndIssueToken(passcode: string): string | null {
  const clean = passcode.trim();
  if (!clean) return null;

  const envPasscode = getEnvPasscode();
  if (envPasscode.length > 0) {
    const a = crypto.createHash('sha256').update(clean).digest();
    const b = crypto.createHash('sha256').update(envPasscode).digest();
    return crypto.timingSafeEqual(a, b) ? issueOwnerToken() : null;
  }

  const store = readStoreFile();
  if (!store.claimedPasscodeHash) return null;
  return verifyPasscodeScrypt(clean, store.claimedPasscodeHash)
    ? issueOwnerToken()
    : null;
}

export function issueOwnerToken(): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    role: 'owner',
    iat: nowSec,
    exp: nowSec + 2 * 60 * 60, // 2 hours
    jti: crypto.randomUUID(),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', EPHEMERAL_SIGNING_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyOwnerToken(token?: string | null): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return false;

  try {
    const expectedSig = crypto
      .createHmac('sha256', EPHEMERAL_SIGNING_SECRET)
      .update(payloadB64)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return false;
    }
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as { role?: string; exp?: number };
    const nowSec = Math.floor(Date.now() / 1000);
    return parsed.role === 'owner' && typeof parsed.exp === 'number' && parsed.exp > nowSec;
  } catch {
    return false;
  }
}

export function isRestrictedPrivatePii(text: string): boolean {
  const lower = text.toLowerCase();
  return /\b(home\s+address|street\s+address|house\s*(?:#|no|number)|gps|coordinates|latitude|longitude|exact\s+location|friend'?s?\s+(?:phone|number|address|name|home)|ghar\s+ka\s+pata|گھر\s+کا\s+پتہ|فون\s+نمبر)\b/i.test(
    lower
  );
}

export function getOwnerProfileData(): {
  profile: OwnerPersonalProfile;
  memories: OwnerMemoryEntry[];
} {
  const store = readStoreFile();
  return {
    profile: store.profile,
    memories: store.memories,
  };
}

export function updateOwnerProfileData(
  updates: Partial<Omit<OwnerPersonalProfile, 'updatedAt'>>
): OwnerPersonalProfile {
  const store = readStoreFile();
  const cleanStr = (val: unknown, fallback: string, maxLen = 120): string => {
    if (typeof val !== 'string') return fallback;
    const trimmed = val.trim().slice(0, maxLen);
    if (!trimmed || isRestrictedPrivatePii(trimmed)) return fallback;
    return trimmed;
  };

  const nextFriends = Array.isArray(updates.friends)
    ? Array.from(
        new Set(
          updates.friends
            .filter((f): f is string => typeof f === 'string')
            .map((f) => f.trim().slice(0, 60))
            .filter((f) => f.length > 0 && !isRestrictedPrivatePii(f))
        )
      ).slice(0, 20)
    : store.profile.friends;

  store.profile = {
    fullName: cleanStr(updates.fullName, store.profile.fullName, 60),
    age: cleanStr(updates.age, store.profile.age, 40),
    city: cleanStr(updates.city, store.profile.city, 80),
    school: cleanStr(updates.school, store.profile.school, 120),
    educationClass: cleanStr(updates.educationClass, store.profile.educationClass, 80),
    subject: cleanStr(updates.subject, store.profile.subject, 80),
    isHafizEQuran:
      typeof updates.isHafizEQuran === 'boolean'
        ? updates.isHafizEQuran
        : store.profile.isHafizEQuran,
    hifzMadrasa: cleanStr(updates.hifzMadrasa, store.profile.hifzMadrasa, 120),
    quranTeacher: cleanStr(updates.quranTeacher, store.profile.quranTeacher, 80),
    madrasaNazim: cleanStr(updates.madrasaNazim, store.profile.madrasaNazim, 80),
    friends: nextFriends.length > 0 ? nextFriends : store.profile.friends,
    hasBestFriend:
      typeof updates.hasBestFriend === 'boolean'
        ? updates.hasBestFriend
        : store.profile.hasBestFriend,
    updatedAt: Date.now(),
  };

  writeStoreFile(store);
  return store.profile;
}

export function addOwnerMemoryEntry(
  content: string,
  category: OwnerMemoryEntry['category'] = 'personal'
): { ok: true; entry: OwnerMemoryEntry } | { ok: false; error: string } {
  const clean = content.trim().slice(0, 240);
  if (clean.length < 3) {
    return { ok: false, error: 'Memory entry must be at least 3 characters.' };
  }
  if (isRestrictedPrivatePii(clean)) {
    return {
      ok: false,
      error:
        'Home addresses, exact GPS locations, phone numbers, and friends personal details cannot be stored.',
    };
  }
  const store = readStoreFile();
  const duplicate = store.memories.find(
    (m) => m.content.toLowerCase() === clean.toLowerCase()
  );
  if (duplicate) {
    return { ok: true, entry: duplicate };
  }
  const entry: OwnerMemoryEntry = {
    id: crypto.randomUUID(),
    category,
    content: clean,
    createdAt: Date.now(),
  };
  store.memories = [entry, ...store.memories].slice(0, 60);
  writeStoreFile(store);
  return { ok: true, entry };
}

export function deleteOwnerMemoryEntry(id: string): boolean {
  const store = readStoreFile();
  const before = store.memories.length;
  store.memories = store.memories.filter((m) => m.id !== id);
  if (store.memories.length === before) return false;
  writeStoreFile(store);
  return true;
}
