import React, { useEffect, useId, useRef } from 'react';
import fatimaAvatarImg from '../assets/images/fatima_islamic_avatar_1795695129614.jpg';
import { AvatarEmotion } from '../utils/emotion';

export type AvatarPhase =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'error';

interface FatimaAvatarProps {
  size?: number;
  phase?: AvatarPhase;
  emotion?: AvatarEmotion;
  /** Optional external ref (0..1) read at 60fps during speaking/listening without React re-renders */
  audioLevelRef?: React.MutableRefObject<number>;
  className?: string;
}

const RADIAL_BAR_COUNT = 48;

export const FatimaAvatar: React.FC<FatimaAvatarProps> = ({
  size = 204,
  phase = 'idle',
  emotion = 'warm',
  audioLevelRef,
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');

  const stage3dRef = useRef<HTMLDivElement | null>(null);
  const haloGlowRef = useRef<HTMLDivElement | null>(null);
  const outerRingGroupRef = useRef<SVGGElement | null>(null);
  const innerHudGroupRef = useRef<SVGGElement | null>(null);
  const waveBarsRef = useRef<(SVGLineElement | null)[]>([]);

  // 60fps 3D holographic depth parallax, Islamic orbital rotation, and circular sound-wave ring
  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId: number | null = null;
    let smoothedLevel = 0;
    let smoothedScale = 1;
    const barSmoothed = new Float32Array(RADIAL_BAR_COUNT).fill(0.12);

    const tick = (nowMs: number) => {
      const t = nowMs / 1000;
      const rawLevel = audioLevelRef?.current ?? 0;

      let targetLevel = 0.06;
      if (phase === 'speaking') {
        const organicCadence =
          0.26 + 0.18 * Math.abs(Math.sin(t * 7.8)) + 0.1 * Math.sin(t * 13.4);
        targetLevel = rawLevel > 0.02 ? Math.min(1, rawLevel * 1.45) : organicCadence;
      } else if (phase === 'listening') {
        targetLevel = Math.max(0.1, Math.min(1, rawLevel * 1.35 + 0.08 * Math.sin(t * 2.8)));
      } else if (phase === 'thinking') {
        targetLevel = 0.22 + 0.14 * Math.sin(t * 4.2);
      } else if (phase === 'muted' || phase === 'error') {
        targetLevel = 0.04;
      } else {
        targetLevel = 0.08 + 0.04 * Math.sin(t * 1.6);
      }

      smoothedLevel = smoothedLevel * 0.65 + targetLevel * 0.35;

      // Subtle 3D perspective breathing & holographic tilt
      const targetScale =
        phase === 'speaking'
          ? 1 + Math.min(0.055, smoothedLevel * 0.05)
          : phase === 'listening'
            ? 1 + Math.min(0.035, smoothedLevel * 0.035)
            : 1 + 0.008 * Math.sin(t * 1.3);
      smoothedScale = smoothedScale * 0.8 + targetScale * 0.2;

      if (stage3dRef.current) {
        if (prefersReduced) {
          stage3dRef.current.style.transform = 'none';
        } else {
          const rotY =
            phase === 'speaking'
              ? Math.sin(t * 1.4) * 5.2
              : phase === 'listening'
                ? Math.sin(t * 0.9) * 3.2
                : Math.sin(t * 0.6) * 2.2;
          const rotX =
            phase === 'thinking'
              ? 3.2 + Math.cos(t * 1.2) * 1.8
              : Math.cos(t * 0.85) * 2.6;
          stage3dRef.current.style.transform = `perspective(720px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) scale(${smoothedScale.toFixed(3)})`;
        }
      }

      if (haloGlowRef.current) {
        const haloScale = 1 + smoothedLevel * 0.12;
        haloGlowRef.current.style.transform = `scale(${haloScale.toFixed(3)})`;
        haloGlowRef.current.style.opacity =
          phase === 'speaking'
            ? (0.68 + smoothedLevel * 0.32).toFixed(2)
            : phase === 'listening'
              ? (0.52 + smoothedLevel * 0.3).toFixed(2)
              : phase === 'thinking'
                ? '0.62'
                : '0.32';
      }

      if (!prefersReduced) {
        if (outerRingGroupRef.current) {
          const outerSpeed =
            phase === 'thinking' ? 28 : phase === 'speaking' ? 12 : 5.5;
          outerRingGroupRef.current.setAttribute(
            'transform',
            `rotate(${((t * outerSpeed) % 360).toFixed(2)} 120 120)`
          );
        }
        if (innerHudGroupRef.current) {
          const innerSpeed =
            phase === 'thinking' ? -38 : phase === 'speaking' ? -18 : -8;
          innerHudGroupRef.current.setAttribute(
            'transform',
            `rotate(${((t * innerSpeed) % 360).toFixed(2)} 120 120)`
          );
        }
      }

      // 48 radial circular sound-wave bars encircling the Islamic holographic core
      for (let i = 0; i < RADIAL_BAR_COUNT; i++) {
        const el = waveBarsRef.current[i];
        if (!el) continue;

        const angle = (i / RADIAL_BAR_COUNT) * Math.PI * 2;
        let barTarget = 0.08;

        if (phase === 'muted' || phase === 'error') {
          barTarget = 0.06;
        } else if (phase === 'thinking') {
          const sweep = 0.5 + 0.5 * Math.sin(t * 5.2 - angle * 3);
          barTarget = 0.14 + sweep * 0.55;
        } else if (phase === 'speaking' || phase === 'listening') {
          const harmonic =
            0.55 +
            0.3 * Math.sin(t * 9.2 + angle * 4) +
            0.15 * Math.cos(t * 14.5 - angle * 7);
          barTarget = Math.min(1, Math.max(0.12, smoothedLevel * (0.65 + harmonic * 0.65)));
        } else {
          barTarget = 0.08 + 0.06 * (0.5 + 0.5 * Math.sin(t * 1.9 + angle * 4));
        }

        barSmoothed[i] = barSmoothed[i] * 0.62 + barTarget * 0.38;
        const barLen = 3.2 + barSmoothed[i] * (phase === 'speaking' ? 12.5 : 10.5);
        const rInner = 101;
        const rOuter = rInner + barLen;
        const cos = Math.cos(angle - Math.PI / 2);
        const sin = Math.sin(angle - Math.PI / 2);

        el.setAttribute('x1', (120 + cos * rInner).toFixed(2));
        el.setAttribute('y1', (120 + sin * rInner).toFixed(2));
        el.setAttribute('x2', (120 + cos * rOuter).toFixed(2));
        el.setAttribute('y2', (120 + sin * rOuter).toFixed(2));
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [audioLevelRef, phase]);

  const accentStroke =
    phase === 'error'
      ? '#f59e0b'
      : phase === 'muted'
        ? '#64748b'
        : phase === 'speaking'
          ? '#34d399'
          : phase === 'thinking'
            ? '#fcd34d'
            : '#10b981';

  const auraBg =
    phase === 'speaking'
      ? 'bg-[radial-gradient(circle,rgba(16,185,129,0.42)_0%,rgba(245,158,11,0.18)_52%,transparent_74%)]'
      : phase === 'listening'
        ? 'bg-[radial-gradient(circle,rgba(20,184,166,0.36)_0%,rgba(16,185,129,0.12)_55%,transparent_74%)]'
        : phase === 'thinking'
          ? 'bg-[radial-gradient(circle,rgba(245,158,11,0.34)_0%,rgba(16,185,129,0.16)_55%,transparent_74%)]'
          : phase === 'error'
            ? 'bg-[radial-gradient(circle,rgba(245,158,11,0.28)_0%,transparent_70%)]'
            : 'bg-[radial-gradient(circle,rgba(16,185,129,0.2)_0%,transparent_70%)]';

  const borderFrameClass =
    phase === 'speaking'
      ? 'border-emerald-400/80 shadow-[0_0_52px_rgba(16,185,129,0.36)]'
      : phase === 'listening'
        ? 'border-teal-400/75 shadow-[0_0_42px_rgba(20,184,166,0.28)]'
        : phase === 'thinking'
          ? 'border-amber-400/70 shadow-[0_0_38px_rgba(245,158,11,0.24)]'
          : phase === 'error'
            ? 'border-amber-500/70'
            : phase === 'muted'
              ? 'border-neutral-400/50 dark:border-neutral-700'
              : 'border-emerald-500/45 shadow-[0_12px_36px_rgba(6,78,59,0.28)]';

  return (
    <div
      className={`relative inline-flex shrink-0 items-center justify-center select-none ${className}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label={`ZARA AI holographic avatar (${phase}, ${emotion})`}
    >
      {/* Peaceful Mosque Atmospheric Aura */}
      <div
        ref={haloGlowRef}
        aria-hidden="true"
        className={`pointer-events-none absolute -inset-4 rounded-full blur-md transition-opacity duration-300 ${auraBg}`}
      />

      {/* 3D Interactive Mosque & Holographic Islamic Star Core */}
      <div
        ref={stage3dRef}
        className="relative flex h-[86%] w-[86%] items-center justify-center"
        style={{ willChange: 'transform', transformStyle: 'preserve-3d' }}
      >
        <div
          className={`relative h-full w-full overflow-hidden rounded-full border-2 bg-[#071917] transition-colors duration-300 ${borderFrameClass}`}
        >
          <img
            src={fatimaAvatarImg}
            alt="ZARA AI luminous holographic avatar"
            className="h-full w-full object-cover object-center scale-[1.03]"
            draggable={false}
          />
          {/* Subtle glass reflection overlay for 3D spherical depth */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full bg-[radial-gradient(circle_at_32%_24%,rgba(255,255,255,0.18)_0%,transparent_48%),linear-gradient(180deg,transparent_58%,rgba(2,24,20,0.45)_100%)]"
          />
        </div>
      </div>

      {/* Outer Holographic HUD Rings + 48 Circular Sound-Wave Bars */}
      <svg
        viewBox="0 0 240 240"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`${uid}-goldArc`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FDE68A" stopOpacity="0.92" />
            <stop offset="50%" stopColor="#34D399" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.72" />
          </linearGradient>
        </defs>

        {/* Rotating 8-point Khatam geometric orbital ring */}
        <g ref={outerRingGroupRef} transform="rotate(0 120 120)">
          <circle
            cx="120"
            cy="120"
            r="114"
            fill="none"
            stroke={`url(#${uid}-goldArc)`}
            strokeWidth="1.2"
            strokeDasharray="18 10 4 10"
            strokeOpacity="0.75"
          />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <circle
              key={deg}
              cx={120 + Math.cos((deg * Math.PI) / 180) * 114}
              cy={120 + Math.sin((deg * Math.PI) / 180) * 114}
              r="1.9"
              fill="#FDE68A"
              fillOpacity="0.9"
            />
          ))}
        </g>

        {/* Counter-rotating subtle holographic HUD arc */}
        <g ref={innerHudGroupRef} transform="rotate(0 120 120)">
          <circle
            cx="120"
            cy="120"
            r="98"
            fill="none"
            stroke={accentStroke}
            strokeWidth="1"
            strokeDasharray="28 16 8 16"
            strokeOpacity="0.55"
          />
        </g>

        {/* 48 radial circular sound-wave bars */}
        <g stroke={accentStroke} strokeLinecap="round" strokeWidth="2.1" strokeOpacity="0.88">
          {Array.from({ length: RADIAL_BAR_COUNT }, (_, idx) => {
            const angle = (idx / RADIAL_BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            return (
              <line
                key={idx}
                ref={(node) => {
                  waveBarsRef.current[idx] = node;
                }}
                x1={(120 + cos * 101).toFixed(2)}
                y1={(120 + sin * 101).toFixed(2)}
                x2={(120 + cos * 105).toFixed(2)}
                y2={(120 + sin * 105).toFixed(2)}
              />
            );
          })}
        </g>
      </svg>
    </div>
  );
};
