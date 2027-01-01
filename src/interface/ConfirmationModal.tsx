import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useAppStore } from '../shared/store';
import { multimodalEngine } from '../interaction/MultimodalEngine';

export const ConfirmationModal: React.FC = () => {
  const pending = useAppStore((s) => s.pendingConfirmation);
  if (!pending) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm">
      <div className="glass-panel rounded-2xl p-6 max-w-md w-full mx-4 border border-white/20">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-white/10 text-white">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-white">{pending.title}</h3>
            <p className="text-sm text-zinc-400 mt-1">{pending.description}</p>
            <p className="text-xs font-mono text-zinc-500 mt-2">
              Action: {pending.command.intent}
            </p>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2.5">
          <button
            data-gaze-id="confirm-cancel"
            onClick={() => multimodalEngine.cancelPendingAction()}
            className="px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-sm text-zinc-200 transition"
          >
            Cancel
          </button>
          <button
            data-gaze-id="confirm-proceed"
            onClick={() => multimodalEngine.confirmPendingAction()}
            className="px-4 py-2 rounded-xl bg-white hover:bg-zinc-200 text-black text-sm font-semibold transition"
          >
            Confirm Action
          </button>
        </div>
      </div>
    </div>
  );
};
