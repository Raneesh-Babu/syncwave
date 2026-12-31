import React from 'react';
import { Activity, Sparkles, X } from 'lucide-react';
import { SYNCWAVE_CHANGELOG } from '../lib/changelog.ts';

interface VersionHistoryModalProps {
  buildId: string;
  buildTime: string;
  isNewUpdate?: boolean;
  onClose: () => void;
}

export const VersionHistoryModal: React.FC<VersionHistoryModalProps> = ({
  buildId,
  buildTime,
  isNewUpdate = false,
  onClose,
}) => {
  return (
    <div
      className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md syncwave-card rounded-3xl border border-[#00E5FF]/35 shadow-2xl flex flex-col max-h-[82vh] overflow-hidden animate-modal-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-white/10 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                Release Notes
              </span>
              <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                {isNewUpdate ? "What's New in SyncWave" : 'SyncWave Update History'}
              </h3>
              <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                Build {buildId} • {buildTime}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {SYNCWAVE_CHANGELOG.map((entry, idx) => (
            <div
              key={entry.version}
              className={`rounded-xl p-3.5 border space-y-1.5 ${
                idx === 0
                  ? 'bg-[#00E5FF]/10 border-[#00E5FF]/30'
                  : 'bg-white/[0.03] border-white/10'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#00E5FF] shrink-0" />
                  <span className="text-xs font-bold text-white">{entry.title}</span>
                </div>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-[#00E5FF] shrink-0 inline-flex items-center gap-1">
                  {idx === 0 && isNewUpdate && (
                    <span className="px-1 py-0.2 rounded bg-emerald-500/25 text-emerald-300 text-[9px] font-bold">
                      NEW
                    </span>
                  )}
                  {entry.version}
                </span>
              </div>
              <p className="text-[10px] font-mono text-slate-400">{entry.date}</p>
              <ul className="space-y-1 pt-0.5">
                {entry.items.map((item) => (
                  <li key={item} className="text-xs text-slate-300 flex items-start gap-1.5">
                    <span className="text-[#00E5FF] mt-0.5">•</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {isNewUpdate && (
          <div className="px-6 py-4 border-t border-white/10 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="w-full py-3 rounded-2xl syncwave-cyan-btn text-xs font-bold"
            >
              Got It
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
