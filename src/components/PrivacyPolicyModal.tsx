import React from 'react';
import { Lock, Mic, ShieldCheck, X } from 'lucide-react';

interface PrivacyPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PrivacyPolicyModal: React.FC<PrivacyPolicyModalProps> = ({
  isOpen,
  onClose,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-policy-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-800 dark:bg-[#151921]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-teal-600 dark:text-teal-400" />
            <h2
              id="privacy-policy-title"
              className="font-display text-lg font-semibold text-neutral-900 dark:text-white"
            >
              ZARA AI Privacy &amp; Voice Protection
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-white"
            aria-label="Close privacy policy"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-5 overflow-y-auto px-6 py-5 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Voice-Only Architecture · Local Preferences Only · No Account Required
          </p>

          <section className="space-y-1.5">
            <h3 className="flex items-center gap-2 font-semibold text-neutral-900 dark:text-white">
              <Mic className="h-4 w-4 text-teal-600 dark:text-teal-400" />
              <span>1. Real-Time Microphone &amp; Voice Privacy</span>
            </h3>
            <p>
              ZARA AI uses your microphone strictly while a live voice call is active and your
              microphone is unmuted. Background noise filtering and adaptive voice activity detection
              run locally in your browser before speech frames are streamed over encrypted WebSockets.
              No audio is recorded when you end the call or mute your microphone.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="flex items-center gap-2 font-semibold text-neutral-900 dark:text-white">
              <Lock className="h-4 w-4 text-teal-600 dark:text-teal-400" />
              <span>2. Local Device Settings Only</span>
            </h3>
            <p>
              Your preferred language (Urdu by default), optional display name, selected female
              voice, and theme stay strictly in your own browser storage on this device. No sign-up,
              email, phone number, or permanent server storage is used.
            </p>
          </section>
        </div>

        <div className="flex items-center justify-end border-t border-neutral-200 px-6 py-3.5 dark:border-neutral-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
