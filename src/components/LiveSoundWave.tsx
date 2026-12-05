import React, { useEffect, useRef } from 'react';
import { AvatarPhase } from './FatimaAvatar';

interface LiveSoundWaveProps {
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  phase: AvatarPhase;
  isMuted?: boolean;
  /** Optional ref updated each frame with normalized 0..1 audio energy */
  onLevelSample?: (level: number) => void;
  height?: number;
  barCount?: number;
  className?: string;
}

export const LiveSoundWave: React.FC<LiveSoundWaveProps> = ({
  analyserRef,
  phase,
  isMuted = false,
  onLevelSample,
  height = 56,
  barCount = 28,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedBarsRef = useRef<Float32Array>(new Float32Array(barCount).fill(0.12));
  const onLevelSampleRef = useRef(onLevelSample);

  useEffect(() => {
    onLevelSampleRef.current = onLevelSample;
  }, [onLevelSample]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const freqData = new Uint8Array(64);
    let rafId: number | null = null;

    const renderFrame = (nowMs: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssWidth = canvas.clientWidth || 320;
      const cssHeight = height;

      if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
        canvas.width = Math.round(cssWidth * dpr);
        canvas.height = Math.round(cssHeight * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      const analyser = !isMuted ? analyserRef.current : null;
      let totalEnergy = 0;

      if (analyser) {
        analyser.getByteFrequencyData(freqData);
      }

      const t = nowMs / 1000;
      const bars = smoothedBarsRef.current;
      const midIndex = (barCount - 1) / 2;

      for (let i = 0; i < barCount; i++) {
        // Mirror symmetry from center outward so voice waveform looks natural
        const distFromCenter = Math.abs(i - midIndex) / Math.max(1, midIndex);
        let target = 0.1;

        if (phase === 'muted' || isMuted || phase === 'error') {
          target = 0.08;
        } else if (phase === 'thinking') {
          const wave = 0.5 + 0.5 * Math.sin(t * 4.5 - distFromCenter * 3.8);
          target = 0.12 + wave * 0.28 * (1 - distFromCenter * 0.45);
        } else if (analyser) {
          const binIdx = Math.min(
            freqData.length - 1,
            1 + Math.floor(distFromCenter * 18)
          );
          const rawBin = (freqData[binIdx] ?? 0) / 225;
          const boosted = Math.min(1, Math.pow(rawBin, 0.85) * (1.12 - distFromCenter * 0.25));
          target = Math.max(0.1, boosted);
        } else {
          const gentle = 0.5 + 0.5 * Math.sin(t * 2.4 + i * 0.45);
          target = 0.1 + gentle * 0.12;
        }

        bars[i] = bars[i] * 0.65 + target * 0.35;
        totalEnergy += bars[i];
      }

      const avgEnergy = totalEnergy / barCount;
      onLevelSampleRef.current?.(
        phase === 'speaking' || phase === 'listening'
          ? Math.max(0, Math.min(1, (avgEnergy - 0.1) * 1.65))
          : 0
      );

      const isDark = document.documentElement.classList.contains('dark');
      const barColor =
        phase === 'speaking'
          ? isDark
            ? '#34d399'
            : '#047857'
          : phase === 'listening'
            ? isDark
              ? '#2dd4bf'
              : '#0f766e'
            : phase === 'thinking'
              ? isDark
                ? '#fbbf24'
                : '#d97706'
              : phase === 'error'
                ? '#f59e0b'
                : isDark
                  ? '#475569'
                  : '#94a3b8';

      ctx.fillStyle = barColor;
      const gap = Math.max(3, Math.floor(cssWidth / (barCount * 2.35)));
      const totalGaps = gap * (barCount - 1);
      const barWidth = Math.max(2.5, Math.min(6, (cssWidth - totalGaps) / barCount));
      const startX = (cssWidth - (barCount * barWidth + totalGaps)) / 2;

      for (let i = 0; i < barCount; i++) {
        const barH = Math.max(4, bars[i] * (cssHeight - 6));
        const x = startX + i * (barWidth + gap);
        const y = (cssHeight - barH) / 2;
        const radius = Math.min(barWidth / 2, barH / 2);

        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, barWidth, barH, radius);
        } else {
          ctx.rect(x, y, barWidth, barH);
        }
        ctx.fill();
      }

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [analyserRef, barCount, height, isMuted, phase]);

  return (
    <canvas
      ref={canvasRef}
      style={{ height }}
      className={`w-full max-w-sm ${className}`}
      aria-hidden="true"
    />
  );
};
