interface OrkevaMarkProps {
  size?: number;
  className?: string;
}

/**
 * Refined geometric emblem for Orkeva — a minimalist living-graph triad
 * rendered in studio obsidian/graphite with subtle depth (no neon clichés).
 */
export function OrkevaMark({ size = 24, className = '' }: OrkevaMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="orkeva-studio-bg" x1="3" y1="2" x2="29" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#262932" />
          <stop offset="100%" stopColor="#14161b" />
        </linearGradient>
      </defs>

      <rect x="1.5" y="1.5" width="29" height="29" rx="8.5" fill="url(#orkeva-studio-bg)" />
      <rect
        x="2"
        y="2"
        width="28"
        height="28"
        rx="8"
        stroke="white"
        strokeOpacity="0.14"
        strokeWidth="1"
      />

      {/* Living graph triad edges */}
      <path
        d="M16 9.6L10.3 20.5M16 9.6L21.7 20.5M11.8 21.1H20.2"
        stroke="#e5e7eb"
        strokeOpacity="0.82"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Apex orchestrator node (crisp sapphire accent) */}
      <circle cx="16" cy="9.4" r="3" fill="#3b82f6" />
      <circle cx="16" cy="9.4" r="1.2" fill="#ffffff" />
      {/* Branch execution nodes */}
      <circle cx="10.2" cy="20.9" r="2.4" fill="#f3f4f6" />
      <circle cx="21.8" cy="20.9" r="2.4" fill="#f3f4f6" />
    </svg>
  );
}
