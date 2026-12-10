import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Pause, Play } from 'lucide-react';
import { base64AudioToBlob, formatVoiceDuration } from '../lib/voiceNote';

interface VoiceNotePlayerProps {
  base64Data?: string;
  audioUrl?: string;
  mimeType?: string;
  durationSec?: number;
  variant?: 'outgoing' | 'incoming';
}

const WAVE_BARS = [35, 65, 90, 50, 80, 100, 60, 45, 85, 70, 40, 95, 55, 75, 45, 60];

export function VoiceNotePlayer({
  base64Data,
  audioUrl,
  mimeType = 'audio/webm',
  durationSec = 0,
  variant = 'incoming',
}: VoiceNotePlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0); // 0..1
  const [currentSec, setCurrentSec] = useState(0);
  const [resolvedDurationSec, setResolvedDurationSec] = useState(durationSec);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    if (durationSec > 0) {
      setResolvedDurationSec(durationSec);
    }
  }, [durationSec]);

  const cleanup = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setPlaying(false);
    setProgress(0);
    setCurrentSec(0);
  }, []);

  useEffect(() => {
    return () => cleanup();
  }, [cleanup]);

  const handleToggle = () => {
    if (playing) {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setPlaying(false);
      return;
    }

    if (audioRef.current) {
      void audioRef.current.play().then(() => setPlaying(true)).catch(() => cleanup());
      return;
    }

    try {
      let srcUrl = '';
      if (base64Data && base64Data.length > 0) {
        const blob = base64AudioToBlob(base64Data, mimeType);
        srcUrl = URL.createObjectURL(blob);
        urlRef.current = srcUrl;
      } else if (audioUrl) {
        srcUrl = audioUrl;
      } else {
        return;
      }

      const audio = new Audio(srcUrl);
      audioRef.current = audio;

      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          setResolvedDurationSec(Math.max(1, Math.round(audio.duration)));
        }
      };
      audio.ontimeupdate = () => {
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : resolvedDurationSec || 1;
        setCurrentSec(audio.currentTime);
        setProgress(Math.min(1, audio.currentTime / dur));
      };
      audio.onended = () => {
        setPlaying(false);
        setProgress(0);
        setCurrentSec(0);
      };
      audio.onerror = () => cleanup();

      setPlaying(true);
      void audio.play().catch(() => cleanup());
    } catch {
      cleanup();
    }
  };

  const isOutgoing = variant === 'outgoing';

  return (
    <div
      className={`flex items-center gap-2.5 px-2.5 py-2 rounded-xl min-w-[205px] max-w-[270px] ${
        isOutgoing ? 'bg-white/10' : 'bg-slate-100/90'
      }`}
    >
      <button
        type="button"
        onClick={handleToggle}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
          isOutgoing
            ? 'bg-orange-500 hover:bg-orange-400 text-white'
            : 'bg-slate-900 hover:bg-slate-800 text-white'
        }`}
      >
        {playing ? (
          <Pause className="w-4 h-4 fill-current" />
        ) : (
          <Play className="w-4 h-4 fill-current ml-0.5" />
        )}
      </button>

      <div className="flex-1 min-w-0">
        <div className="flex items-end gap-[2.5px] h-5" aria-hidden="true">
          {WAVE_BARS.map((height, idx) => {
            const ratio = (idx + 1) / WAVE_BARS.length;
            const active = playing && ratio <= progress + 0.04;
            return (
              <span
                key={idx}
                style={{ height: `${Math.max(24, height)}%` }}
                className={`flex-1 rounded-full transition-colors ${
                  active
                    ? isOutgoing
                      ? 'bg-orange-400'
                      : 'bg-orange-600'
                    : isOutgoing
                      ? 'bg-white/35'
                      : 'bg-slate-300'
                }`}
              />
            );
          })}
        </div>
        <div
          className={`mt-1 flex items-center justify-between text-[10px] font-mono tabular-nums ${
            isOutgoing ? 'text-slate-300' : 'text-slate-500'
          }`}
        >
          <span>
            {playing ? formatVoiceDuration(currentSec) : formatVoiceDuration(resolvedDurationSec)}
          </span>
          <Mic className="w-2.5 h-2.5 opacity-70" />
        </div>
      </div>
    </div>
  );
}
