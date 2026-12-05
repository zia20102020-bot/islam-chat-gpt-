import React from 'react';

interface FatimaLogoProps {
  size?: number;
  className?: string;
}

export const FatimaLogo: React.FC<FatimaLogoProps> = ({
  size = 32,
  className = '',
}) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="ZARA AI"
    >
      <defs>
        <linearGradient
          id="fatimaLogoBg"
          x1="0"
          y1="0"
          x2="64"
          y2="64"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#065F46" />
          <stop offset="55%" stopColor="#0F766E" />
          <stop offset="100%" stopColor="#0B2E2C" />
        </linearGradient>
        <linearGradient
          id="fatimaGoldStroke"
          x1="12"
          y1="12"
          x2="52"
          y2="52"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="50%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#FEF3C7" />
        </linearGradient>
      </defs>

      <rect width="64" height="64" rx="16" fill="url(#fatimaLogoBg)" />
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="14"
        stroke="url(#fatimaGoldStroke)"
        strokeOpacity="0.4"
        strokeWidth="1.2"
      />

      {/* Rub el Hizb 8-point Islamic geometric star */}
      <rect
        x="18.5"
        y="18.5"
        width="27"
        height="27"
        rx="3"
        stroke="url(#fatimaGoldStroke)"
        strokeWidth="2.2"
        fill="#10B981"
        fillOpacity="0.14"
      />
      <rect
        x="18.5"
        y="18.5"
        width="27"
        height="27"
        rx="3"
        transform="rotate(45 32 32)"
        stroke="url(#fatimaGoldStroke)"
        strokeWidth="2.2"
        fill="#14B8A6"
        fillOpacity="0.12"
      />

      {/* Luminous crescent & acoustic spark */}
      <path
        d="M35.5 23.2C30.8 23.2 27 27 27 31.8C27 36.6 30.8 40.4 35.5 40.4C32.4 39.2 30.6 35.9 30.6 31.8C30.6 27.7 32.4 24.4 35.5 23.2Z"
        fill="#FEF3C7"
      />
      <circle cx="38" cy="31.8" r="2.2" fill="#34D399" />
    </svg>
  );
};
