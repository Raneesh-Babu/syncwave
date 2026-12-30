import React, { useState } from 'react';
import {
  ArrowRight,
  AtSign,
  Check,
  ClipboardPaste,
  Copy,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
  User,
  UserPlus,
} from 'lucide-react';
import {
  claimUniqueUsername,
  recoverAccountWithKey,
  type SocialProfile,
} from '../lib/socialClient.ts';

interface WelcomeAuthModalProps {
  initialDisplayName: string;
  onAuthenticated: (profile: SocialProfile, recoveryKey: string) => void;
  onContinueAsGuest: (displayName: string) => void;
}

export const WelcomeAuthModal: React.FC<WelcomeAuthModalProps> = ({
  initialDisplayName,
  onAuthenticated,
  onContinueAsGuest,
}) => {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [username, setUsername] = useState('');
  const [recoveryKeyInput, setRecoveryKeyInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 2 after Sign Up: show generated SWK-... Recovery Key before entering
  const [createdSession, setCreatedSession] = useState<{
    profile: SocialProfile;
    recoveryKey: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'signup') {
      const cleanDisplay = displayName.trim() || username.trim();
      if (!cleanDisplay) {
        setError('Please enter a display name.');
        return;
      }
      setLoading(true);
      try {
        const res = await claimUniqueUsername(username, cleanDisplay);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setCreatedSession({ profile: res.profile, recoveryKey: res.recoveryKey });
      } finally {
        setLoading(false);
      }
    } else {
      setLoading(true);
      try {
        const res = await recoverAccountWithKey(username, recoveryKeyInput);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        onAuthenticated(res.profile, res.recoveryKey);
      } finally {
        setLoading(false);
      }
    }
  };

  const canSubmit =
    mode === 'signup'
      ? !loading && username.length >= 3 && Boolean(displayName.trim())
      : !loading && username.length >= 3 && Boolean(recoveryKeyInput.trim());

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center p-4 bg-[#F4F7FB]">
      {/* Ambient Pastel Mesh Gradient Background */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 animate-mesh-drift"
        style={{
          background:
            'radial-gradient(circle at 18% 18%, rgba(167, 139, 250, 0.22) 0%, transparent 48%), radial-gradient(circle at 85% 22%, rgba(6, 182, 212, 0.22) 0%, transparent 46%), radial-gradient(circle at 75% 82%, rgba(56, 189, 248, 0.16) 0%, transparent 48%)',
        }}
      />

      <div className="relative w-full max-w-md space-y-4 my-auto">
        {/* Top Hero Brand Card */}
        <div className="animate-card-cascade rounded-3xl p-5 space-y-3.5 bg-white/80 backdrop-blur-xl border border-cyan-500/20 shadow-[0_12px_40px_rgba(8,145,178,0.10)]">
          <div className="flex items-center gap-3.5">
            <img
              src="/icon.svg"
              alt="SyncWave logo"
              className="w-12 h-12 rounded-2xl shrink-0 animate-logo-surge"
            />
            <div className="animate-field-swap">
              <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
                Sync<span className="text-[#0284C7]">Wave</span>
              </h1>
              <p className="text-xs text-slate-600">
                Watch together, listen together &amp; chat privately
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 pt-0.5 text-[11px]">
            <div
              className="group animate-field-swap rounded-2xl bg-sky-50/90 border border-sky-200/80 p-2.5 text-center transition-transform duration-200 hover:-translate-y-0.5"
              style={{ animationDelay: '40ms' }}
            >
              <Sparkles className="w-4 h-4 text-[#0284C7] mx-auto mb-1 transition-transform duration-300 group-hover:scale-110" />
              <span className="text-slate-700 font-medium leading-tight block">
                Synced Video &amp; Music
              </span>
            </div>
            <div
              className="group animate-field-swap rounded-2xl bg-emerald-50/90 border border-emerald-200/80 p-2.5 text-center transition-transform duration-200 hover:-translate-y-0.5"
              style={{ animationDelay: '100ms' }}
            >
              <Lock className="w-4 h-4 text-emerald-600 mx-auto mb-1 transition-transform duration-300 group-hover:-rotate-6" />
              <span className="text-slate-700 font-medium leading-tight block">
                Zero-Storage E2EE Chat
              </span>
            </div>
            <div
              className="group animate-field-swap rounded-2xl bg-violet-50/90 border border-violet-200/80 p-2.5 text-center transition-transform duration-200 hover:-translate-y-0.5"
              style={{ animationDelay: '160ms' }}
            >
              <ShieldCheck className="w-4 h-4 text-violet-600 mx-auto mb-1 transition-transform duration-300 group-hover:scale-110" />
              <span className="text-slate-700 font-medium leading-tight block">
                Crypto Key Identity
              </span>
            </div>
          </div>
        </div>

        {/* Bottom Auth Card */}
        {createdSession ? (
          <div className="animate-modal-pop rounded-3xl p-5 space-y-4 bg-white/95 backdrop-blur-xl border border-emerald-500/30 shadow-[0_16px_48px_rgba(15,23,42,0.08)]">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-700 shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">Save Your Recovery Key</h2>
                <p className="text-[11px] text-slate-600">
                  Use <span className="font-mono text-[#0284C7]">@{createdSession.profile.username}</span> + this key to log back in anytime.
                </p>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-100 border border-slate-200 flex items-center gap-2">
              <code className="flex-1 text-xs font-mono text-emerald-700 break-all">
                {createdSession.recoveryKey}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(createdSession.recoveryKey);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  } catch {
                    // ignore
                  }
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-[#0284C7] text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition-transform active:scale-95"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>

            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
              Note: Accounts inactive for 30 days are automatically removed and the @username is released.
            </p>

            <button
              type="button"
              onClick={() => onAuthenticated(createdSession.profile, createdSession.recoveryKey)}
              className="w-full py-3 rounded-xl syncwave-cyan-btn font-bold text-sm inline-flex items-center justify-center gap-2"
            >
              Continue to SyncWave <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="animate-card-slide-up rounded-3xl p-5 space-y-4 bg-white/95 backdrop-blur-xl border border-slate-200/80 shadow-[0_16px_48px_rgba(15,23,42,0.08)]">
            {/* Sliding Capsule Switcher */}
            <div className="relative grid grid-cols-2 p-1 rounded-full bg-slate-100 border border-slate-200/80">
              <div
                aria-hidden="true"
                className="auth-pill-slider absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] pointer-events-none"
                style={{
                  transform: mode === 'signup' ? 'translateX(0%)' : 'translateX(100%)',
                }}
              >
                <div
                  key={mode}
                  className="w-full h-full rounded-full syncwave-cyan-btn animate-capsule-stretch"
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setError(null);
                }}
                style={
                  mode === 'signup'
                    ? { color: '#FFFFFF' }
                    : undefined
                }
                className={`relative z-10 py-2 rounded-full text-xs font-semibold transition-colors duration-200 ${
                  mode === 'signup' ? '' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Create Account
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                style={
                  mode === 'login'
                    ? { color: '#FFFFFF' }
                    : undefined
                }
                className={`relative z-10 py-2 rounded-full text-xs font-semibold transition-colors duration-200 ${
                  mode === 'login' ? '' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Log In with Key
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {/* Field 1: Display Name (Sign Up) <-> Username (Log In) */}
              <div>
                <label
                  key={`label1-${mode}`}
                  className="animate-field-swap block text-xs font-medium text-slate-700 mb-1.5"
                >
                  {mode === 'signup' ? 'Display Name' : 'Username'}
                </label>
                <div className="relative flex items-center">
                  <span
                    key={`icon1-${mode}`}
                    className="animate-field-swap absolute left-3.5 text-slate-400 pointer-events-none"
                  >
                    <User className="w-4 h-4" />
                  </span>
                  {mode === 'signup' ? (
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="e.g. Raneesh Babu"
                      maxLength={32}
                      required
                      className="w-full bg-slate-50 border border-slate-200 focus:border-[#0284C7] focus:bg-white rounded-xl pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-colors"
                    />
                  ) : (
                    <input
                      type="text"
                      value={username}
                      onChange={(e) =>
                        setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))
                      }
                      placeholder="@username"
                      maxLength={20}
                      required
                      className="w-full bg-slate-50 border border-slate-200 focus:border-[#0284C7] focus:bg-white rounded-xl pl-10 pr-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 outline-none transition-colors"
                    />
                  )}
                </div>
              </div>

              {/* Field 2: Username (Sign Up) <-> Recovery Key (Log In) */}
              <div>
                <label
                  key={`label2-${mode}`}
                  className="animate-field-swap block text-xs font-medium text-slate-700 mb-1.5"
                >
                  {mode === 'signup' ? 'Username' : 'Recovery Key'}
                </label>
                <div className="relative flex items-center">
                  <span
                    key={`icon2-${mode}`}
                    className="animate-field-swap absolute left-3.5 text-slate-400 pointer-events-none"
                  >
                    {mode === 'signup' ? (
                      <AtSign className="w-4 h-4" />
                    ) : (
                      <KeyRound className="w-4 h-4" />
                    )}
                  </span>
                  {mode === 'signup' ? (
                    <input
                      type="text"
                      value={username}
                      onChange={(e) =>
                        setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))
                      }
                      placeholder="@username"
                      maxLength={20}
                      required
                      className="w-full bg-slate-50 border border-slate-200 focus:border-[#0284C7] focus:bg-white rounded-xl pl-10 pr-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 outline-none transition-colors"
                    />
                  ) : (
                    <>
                      <input
                        type="password"
                        value={recoveryKeyInput}
                        onChange={(e) => setRecoveryKeyInput(e.target.value)}
                        placeholder="SWK-XXXX-XXXX..."
                        required
                        className="w-full bg-slate-50 border border-slate-200 focus:border-[#0284C7] focus:bg-white rounded-xl pl-10 pr-20 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 outline-none transition-colors"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const text = await navigator.clipboard.readText();
                            if (text.trim()) {
                              setRecoveryKeyInput(text.trim());
                              setError(null);
                            }
                          } catch {
                            setError('Clipboard access denied — please paste manually.');
                          }
                        }}
                        className="absolute right-1.5 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-[#0284C7] text-[11px] font-semibold inline-flex items-center gap-1 shadow-xs transition-transform active:scale-95"
                        title="Paste Recovery Key"
                      >
                        <ClipboardPaste className="w-3.5 h-3.5" />
                        Paste
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Smoothly collapsing 30-day inactivity notice */}
              <div className="auth-collapse" data-collapsed={mode === 'login'}>
                <div>
                  <p className="text-[11px] text-slate-500 leading-relaxed pt-0.5">
                    Inactive accounts with no activity for 30 days are automatically removed.
                  </p>
                </div>
              </div>

              {error && <p className="text-xs text-rose-700 animate-fade-in">{error}</p>}

              <button
                type="submit"
                disabled={!canSubmit}
                className="w-full py-3 rounded-xl syncwave-cyan-btn disabled:opacity-40 font-bold text-sm inline-flex items-center justify-center gap-2 transition-all active:scale-[0.985]"
              >
                <span key={`btn-content-${mode}`} className="animate-field-swap inline-flex items-center gap-2">
                  {mode === 'signup' ? (
                    <UserPlus className="w-4 h-4" />
                  ) : (
                    <KeyRound className="w-4 h-4" />
                  )}
                  {loading
                    ? mode === 'signup'
                      ? 'Creating Account…'
                      : 'Verifying Key…'
                    : mode === 'signup'
                      ? 'Create Secure Account'
                      : 'Log In & Restore Account'}
                </span>
              </button>
            </form>

            <div className="text-center pt-0.5">
              <button
                type="button"
                onClick={() => onContinueAsGuest(displayName.trim() || 'Guest')}
                className="group inline-flex items-center gap-1.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors"
              >
                <span className="relative">
                  Continue as Guest for now
                  <span className="absolute left-0 -bottom-0.5 w-full h-px bg-slate-400 scale-x-100 origin-left transition-transform duration-200 group-hover:bg-slate-900" />
                </span>
                <ArrowRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-[3px]" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
