import React, { useState } from 'react';
import { Loader2, Mic, MicOff, Send, Sparkles } from 'lucide-react';
import { useAppStore } from '../shared/store';
import { voiceEngine } from '../voice/VoiceEngine';

export const VoiceCommandBar: React.FC = () => {
  const [input, setInput] = useState('');
  const voiceStatus = useAppStore((s) => s.voiceStatus);
  const voiceError = useAppStore((s) => s.voiceError);
  const geminiConfigured = useAppStore((s) => s.geminiConfigured);
  const lastTranscript = useAppStore((s) => s.lastTranscript);
  const lastVoiceCommand = useAppStore((s) => s.lastVoiceCommand);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    const text = input.trim();
    setInput('');
    await voiceEngine.interpretTranscript(text);
  };

  const toggleMic = () => {
    if (voiceEngine.isListening()) {
      voiceEngine.stopSpeechRecognition();
    } else {
      voiceEngine.startSpeechRecognition();
    }
  };

  const isProcessing = voiceStatus === 'processing';

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 w-[min(660px,calc(100vw-2rem))]">
      <div className="glass-panel rounded-2xl p-2 flex flex-col gap-1.5">
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <button
            type="button"
            data-gaze-id="voice-mic-toggle"
            onClick={toggleMic}
            className={`p-2.5 rounded-xl transition flex items-center justify-center ${
              voiceStatus === 'listening'
                ? 'bg-white text-black'
                : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white'
            }`}
            title={voiceStatus === 'listening' ? 'Stop voice recognition' : 'Start voice recognition'}
          >
            {voiceStatus === 'listening' ? <Mic className="w-4 h-4 animate-pulse" /> : <MicOff className="w-4 h-4" />}
          </button>

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder='Speak or type: "Build a futuristic rocket", "Add sky", "Make it fly", "Make the nose cone gold"...'
            className="flex-1 bg-transparent px-2.5 py-2 text-sm text-white placeholder:text-zinc-500 focus:outline-none"
          />

          <button
            type="submit"
            disabled={isProcessing}
            className="p-2.5 rounded-xl bg-white hover:bg-zinc-200 disabled:opacity-60 text-black transition"
            title="Send command to Gemini"
          >
            {isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </form>

        {(lastTranscript || voiceError || lastVoiceCommand) && (
          <div className="px-2.5 pb-0.5 flex items-center justify-between gap-3 text-[11px] text-zinc-400 border-t border-white/10 pt-1.5">
            <div className="truncate flex items-center gap-2">
              <Sparkles className="w-3 h-3 text-white shrink-0" />
              {voiceError ? (
                <span className="text-zinc-300 truncate">{voiceError}</span>
              ) : (
                <span className="truncate">
                  “{lastTranscript}”
                  {lastVoiceCommand && (
                    <span className="ml-2 font-mono text-white">
                      → {lastVoiceCommand.intent}
                    </span>
                  )}
                </span>
              )}
            </div>
            <span className="shrink-0 font-mono text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-white/10">
              {isProcessing ? 'Gemini Sculpting...' : geminiConfigured ? 'Gemini 2.5 Flash' : 'Local Parser'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
