import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  GraduationCap,
  KeyRound,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';

export interface OwnerProfileView {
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
}

export interface OwnerMemoryView {
  id: string;
  category: 'education' | 'islamic' | 'personal' | 'preference';
  content: string;
  createdAt: number;
}

interface OwnerProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  ownerToken: string | null;
  onOwnerTokenChange: (token: string | null) => void;
}

export const OwnerProfileModal: React.FC<OwnerProfileModalProps> = ({
  isOpen,
  onClose,
  ownerToken,
  onOwnerTokenChange,
}) => {
  const [loading, setLoading] = useState(false);
  const [needsFirstRunSetup, setNeedsFirstRunSetup] = useState(false);
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [profile, setProfile] = useState<OwnerProfileView | null>(null);
  const [memories, setMemories] = useState<OwnerMemoryView[]>([]);
  const [newMemoryText, setNewMemoryText] = useState('');
  const [newMemoryCategory, setNewMemoryCategory] = useState<OwnerMemoryView['category']>('personal');
  const [savingProfile, setSavingProfile] = useState(false);

  const loadOwnerStatus = useCallback(async () => {
    setLoading(true);
    setAuthError(null);
    try {
      const headers: HeadersInit = ownerToken
        ? { Authorization: `Bearer ${ownerToken}` }
        : {};
      const res = await apiFetch('/api/owner/status', { headers });
      const data = (await res.json()) as {
        authenticated?: boolean;
        needsFirstRunSetup?: boolean;
      };
      setNeedsFirstRunSetup(Boolean(data.needsFirstRunSetup));

      if (data.authenticated && ownerToken) {
        const profRes = await apiFetch('/api/owner/profile', {
          headers: { Authorization: `Bearer ${ownerToken}` },
        });
        if (profRes.ok) {
          const profData = (await profRes.json()) as {
            profile: OwnerProfileView;
            memories: OwnerMemoryView[];
          };
          setProfile(profData.profile);
          setMemories(Array.isArray(profData.memories) ? profData.memories : []);
        } else {
          onOwnerTokenChange(null);
          setProfile(null);
          setMemories([]);
        }
      } else if (!data.authenticated && ownerToken) {
        onOwnerTokenChange(null);
        setProfile(null);
        setMemories([]);
      }
    } catch {
      setAuthError('Unable to check owner profile status.');
    } finally {
      setLoading(false);
    }
  }, [onOwnerTokenChange, ownerToken]);

  useEffect(() => {
    if (isOpen) {
      setStatusMessage(null);
      setAuthError(null);
      void loadOwnerStatus();
    }
  }, [isOpen, loadOwnerStatus]);

  if (!isOpen) return null;

  const handleClaimFirstRun = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (passcode.trim().length < 6) {
      setAuthError('Passcode must be at least 6 characters.');
      return;
    }
    if (passcode !== confirmPasscode) {
      setAuthError('Passcodes do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/api/owner/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      const data = (await res.json()) as {
        token?: string;
        profile?: OwnerProfileView;
        memories?: OwnerMemoryView[];
        error?: string;
      };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Failed to set owner passcode.');
        await loadOwnerStatus();
        return;
      }
      setPasscode('');
      setConfirmPasscode('');
      setProfile(data.profile ?? null);
      setMemories(Array.isArray(data.memories) ? data.memories : []);
      onOwnerTokenChange(data.token);
      setStatusMessage('Owner passcode created and private profile unlocked.');
    } catch {
      setAuthError('Network error while setting up owner authentication.');
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!passcode.trim()) {
      setAuthError('Please enter your owner passcode.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/api/owner/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      const data = (await res.json()) as {
        token?: string;
        profile?: OwnerProfileView;
        memories?: OwnerMemoryView[];
        error?: string;
      };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Invalid owner passcode.');
        return;
      }
      setPasscode('');
      setProfile(data.profile ?? null);
      setMemories(Array.isArray(data.memories) ? data.memories : []);
      onOwnerTokenChange(data.token);
      setStatusMessage('Owner private profile unlocked for this session.');
    } catch {
      setAuthError('Network error while verifying owner passcode.');
    } finally {
      setLoading(false);
    }
  };

  const handleLockSession = async () => {
    try {
      await apiFetch('/api/owner/logout', { method: 'POST' });
    } catch {
      // Ignore
    }
    setProfile(null);
    setMemories([]);
    onOwnerTokenChange(null);
    setStatusMessage('Owner profile locked. Public privacy mode active.');
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerToken || !profile) return;
    setSavingProfile(true);
    setAuthError(null);
    setStatusMessage(null);
    try {
      const res = await apiFetch('/api/owner/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify(profile),
      });
      const data = (await res.json()) as { profile?: OwnerProfileView; error?: string };
      if (!res.ok || !data.profile) {
        setAuthError(data.error || 'Could not update profile.');
        return;
      }
      setProfile(data.profile);
      setStatusMessage('Hafiz Zia personal profile saved.');
    } catch {
      setAuthError('Error saving profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerToken || !newMemoryText.trim()) return;
    setAuthError(null);
    setStatusMessage(null);
    try {
      const res = await apiFetch('/api/owner/memories', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          content: newMemoryText.trim(),
          category: newMemoryCategory,
        }),
      });
      const data = (await res.json()) as { entry?: OwnerMemoryView; error?: string };
      if (!res.ok || !data.entry) {
        setAuthError(data.error || 'Could not save memory.');
        return;
      }
      setMemories((prev) =>
        prev.some((m) => m.id === data.entry!.id) ? prev : [data.entry!, ...prev]
      );
      setNewMemoryText('');
      setStatusMessage('Personal memory added to ZARA AI.');
    } catch {
      setAuthError('Error adding memory.');
    }
  };

  const handleDeleteMemory = async (id: string) => {
    if (!ownerToken) return;
    try {
      const res = await apiFetch(`/api/owner/memories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      if (res.ok) {
        setMemories((prev) => prev.filter((m) => m.id !== id));
      }
    } catch {
      // Ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="owner-profile-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-800 dark:bg-[#151921]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
          <div className="flex items-center gap-2.5">
            {ownerToken ? (
              <Unlock className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Lock className="h-5 w-5 text-teal-600 dark:text-teal-400" />
            )}
            <h2
              id="owner-profile-modal-title"
              className="font-display text-lg font-semibold text-neutral-900 dark:text-white"
            >
              Hafiz Zia Owner Profile &amp; Memory
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-white"
            aria-label="Close owner profile modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-5 overflow-y-auto px-6 py-5 text-sm">
          {authError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300"
            >
              {authError}
            </div>
          )}
          {statusMessage && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
              {statusMessage}
            </div>
          )}

          {!ownerToken ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-teal-500/25 bg-teal-50/70 p-4 text-xs leading-relaxed text-teal-900 dark:border-teal-800/60 dark:bg-teal-950/30 dark:text-teal-200">
                <div className="flex items-center gap-2 font-semibold">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span>Private Owner Protection Active</span>
                </div>
                <p className="mt-1.5 opacity-90">
                  Hafiz Zia&apos;s personal profile, school, Islamic education details, and personal
                  memory stay locked and hidden from public app users until the owner authenticates.
                  Home addresses, exact locations, and friends&apos; details are never revealed publicly.
                </p>
              </div>

              {needsFirstRunSetup ? (
                <form onSubmit={handleClaimFirstRun} className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                    First-Run Owner Passcode Setup
                  </div>
                  <input
                    type="password"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="Create owner passcode (min 6 characters)"
                    aria-label="Create owner passcode"
                    className="h-10 w-full rounded-xl border border-neutral-200 bg-neutral-50 px-3 text-sm text-neutral-900 focus:border-emerald-600 focus:outline-none dark:border-neutral-700 dark:bg-[#0E1116] dark:text-white"
                  />
                  <input
                    type="password"
                    value={confirmPasscode}
                    onChange={(e) => setConfirmPasscode(e.target.value)}
                    placeholder="Confirm owner passcode"
                    aria-label="Confirm owner passcode"
                    className="h-10 w-full rounded-xl border border-neutral-200 bg-neutral-50 px-3 text-sm text-neutral-900 focus:border-emerald-600 focus:outline-none dark:border-neutral-700 dark:bg-[#0E1116] dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                  >
                    <KeyRound className="h-4 w-4" />
                    <span>{loading ? 'Securing...' : 'Set Owner Passcode & Unlock'}</span>
                  </button>
                </form>
              ) : (
                <form onSubmit={handleLogin} className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                    Owner Authentication
                  </div>
                  <input
                    type="password"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="Enter owner passcode"
                    aria-label="Enter owner passcode"
                    className="h-10 w-full rounded-xl border border-neutral-200 bg-neutral-50 px-3 text-sm text-neutral-900 focus:border-emerald-600 focus:outline-none dark:border-neutral-700 dark:bg-[#0E1116] dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                  >
                    <UserCheck className="h-4 w-4" />
                    <span>{loading ? 'Verifying...' : 'Unlock Hafiz Zia Profile'}</span>
                  </button>
                </form>
              )}
            </div>
          ) : (
            profile && (
              <div className="space-y-5">
                <form onSubmit={handleSaveProfile} className="space-y-4">
                  <div className="space-y-2.5 rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-[#0E1116]">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      <GraduationCap className="h-4 w-4" />
                      <span>Education Profile</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          School
                        </span>
                        <input
                          type="text"
                          value={profile.school}
                          onChange={(e) => setProfile({ ...profile, school: e.target.value })}
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          Class
                        </span>
                        <input
                          type="text"
                          value={profile.educationClass}
                          onChange={(e) =>
                            setProfile({ ...profile, educationClass: e.target.value })
                          }
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          Subject
                        </span>
                        <input
                          type="text"
                          value={profile.subject}
                          onChange={(e) => setProfile({ ...profile, subject: e.target.value })}
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          Age
                        </span>
                        <input
                          type="text"
                          value={profile.age}
                          onChange={(e) => setProfile({ ...profile, age: e.target.value })}
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                      <label className="block text-xs sm:col-span-2">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          City
                        </span>
                        <input
                          type="text"
                          value={profile.city || ''}
                          onChange={(e) => setProfile({ ...profile, city: e.target.value })}
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2.5 rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-[#0E1116]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                        <BookOpen className="h-4 w-4" />
                        <span>Islamic Education</span>
                      </span>
                      <label className="flex items-center gap-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300">
                        <input
                          type="checkbox"
                          checked={profile.isHafizEQuran}
                          onChange={(e) =>
                            setProfile({ ...profile, isHafizEQuran: e.target.checked })
                          }
                          className="accent-emerald-600"
                        />
                        <span>Hafiz-e-Quran</span>
                      </label>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="block text-xs sm:col-span-2">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          Hifz Completion Place
                        </span>
                        <input
                          type="text"
                          value={profile.hifzMadrasa}
                          onChange={(e) =>
                            setProfile({ ...profile, hifzMadrasa: e.target.value })
                          }
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          Quran Teacher
                        </span>
                        <input
                          type="text"
                          value={profile.quranTeacher}
                          onChange={(e) =>
                            setProfile({ ...profile, quranTeacher: e.target.value })
                          }
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-neutral-600 dark:text-neutral-400">
                          Madrasa Nazim
                        </span>
                        <input
                          type="text"
                          value={profile.madrasaNazim}
                          onChange={(e) =>
                            setProfile({ ...profile, madrasaNazim: e.target.value })
                          }
                          className="h-9 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                        />
                      </label>
                    </div>
                  </div>

                  <div
                    className="space-y-3 rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-[#0E1116]"
                    aria-label="Hafiz Zia Friends Profile"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                        <Users className="h-4 w-4" />
                        <span>
                          Friends Profile ({(profile.friends || []).length} Friends)
                        </span>
                      </span>
                      <label className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                        <input
                          type="checkbox"
                          checked={Boolean(profile.hasBestFriend)}
                          onChange={(e) =>
                            setProfile({ ...profile, hasBestFriend: e.target.checked })
                          }
                          className="accent-emerald-600"
                        />
                        <span>Has Best Friend</span>
                      </label>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(profile.friends || []).map((friendName, index) => (
                        <div key={index} className="flex items-center gap-1.5">
                          <span className="w-5 shrink-0 text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                            {index + 1}.
                          </span>
                          <input
                            type="text"
                            value={friendName}
                            aria-label={`Friend ${index + 1} name`}
                            onChange={(e) => {
                              const nextFriends = [...(profile.friends || [])];
                              nextFriends[index] = e.target.value;
                              setProfile({ ...profile, friends: nextFriends });
                            }}
                            className="h-8 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs dark:border-neutral-700 dark:bg-[#151921]"
                          />
                        </div>
                      ))}
                    </div>
                    <div className="rounded-lg border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-[11px] font-medium text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                      {profile.hasBestFriend
                        ? 'Best friend status is enabled in private profile.'
                        : `Hafiz Zia Bhai does not have a best friend. None of these ${
                            (profile.friends || []).length === 5
                              ? 'five'
                              : (profile.friends || []).length === 4
                                ? 'four'
                                : (profile.friends || []).length
                          } friends is his best friend.`}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="inline-flex h-9 items-center justify-center rounded-lg bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                  >
                    {savingProfile ? 'Saving...' : 'Save Profile Updates'}
                  </button>
                </form>

                {/* Personal Memory Manager */}
                <div className="space-y-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
                  <div className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                    Owner Personal Memory ({memories.length})
                  </div>
                  <form onSubmit={handleAddMemory} className="flex flex-wrap gap-2">
                    <select
                      value={newMemoryCategory}
                      onChange={(e) =>
                        setNewMemoryCategory(e.target.value as OwnerMemoryView['category'])
                      }
                      aria-label="Memory category"
                      className="h-9 rounded-lg border border-neutral-200 bg-neutral-50 px-2 text-xs dark:border-neutral-700 dark:bg-[#0E1116]"
                    >
                      <option value="personal">Personal</option>
                      <option value="education">Education</option>
                      <option value="islamic">Islamic</option>
                      <option value="preference">Preference</option>
                    </select>
                    <input
                      type="text"
                      value={newMemoryText}
                      onChange={(e) => setNewMemoryText(e.target.value)}
                      placeholder="Add a safe personal note for ZARA to remember..."
                      aria-label="New personal memory note"
                      className="h-9 min-w-[180px] flex-1 rounded-lg border border-neutral-200 bg-neutral-50 px-3 text-xs dark:border-neutral-700 dark:bg-[#0E1116]"
                    />
                    <button
                      type="submit"
                      className="inline-flex h-9 items-center gap-1 rounded-lg bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 dark:bg-teal-600"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add</span>
                    </button>
                  </form>

                  {memories.length > 0 && (
                    <ul className="max-h-36 space-y-1.5 overflow-y-auto">
                      {memories.map((mem) => (
                        <li
                          key={mem.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs dark:border-neutral-800 dark:bg-[#0E1116]"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            <span className="mr-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                              [{mem.category}]
                            </span>
                            {mem.content}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMemory(mem.id)}
                            className="shrink-0 rounded p-1 text-neutral-400 hover:text-red-600"
                            aria-label="Delete memory"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )
          )}
        </div>

        <div className="flex items-center justify-between border-t border-neutral-200 px-6 py-3.5 dark:border-neutral-800">
          {ownerToken ? (
            <button
              type="button"
              onClick={() => void handleLockSession()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 hover:text-amber-800 dark:text-amber-400"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Lock Owner Profile</span>
            </button>
          ) : (
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              Public users remain isolated
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
