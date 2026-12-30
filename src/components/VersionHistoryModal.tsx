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
        className="w-full max-w-md syncwave-card rounded-2xl border border-white/15 shadow-2xl flex flex-col max-h-[82vh] overflow-hidden animate-modal-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h3 className="text-sm font-bold text-white">
                {isNewUpdate ? "What's New in SyncWave" : 'SyncWave Update History'}
              </h3>
              <p className="text-[11px] font-mono text-slate-400">
                Build {buildId} • {buildTime}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white"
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
          <div className="px-4 py-3 border-t border-white/10 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 rounded-xl syncwave-cyan-btn text-xs font-bold"
            >
              Got It
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
