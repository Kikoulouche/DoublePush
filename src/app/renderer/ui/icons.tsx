import type { ReactNode } from 'react';

/** The lock and the globe are those of the brand guide. The others follow the same drawing. */
const PATHS = {
  lock: 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3 7h10v7H3z',
  globe:
    'M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM2 8h12M8 1.8c4 4 4 8.4 0 12.4M8 1.8c-4 4-4 8.4 0 12.4',
  check: 'M3 8.5l3.2 3.2L13 4.8',
  up: 'M8 13.5v-11M3.5 7L8 2.5 12.5 7',
  stop: 'M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM3.7 3.7l8.6 8.6',
  alert: 'M8 2L14.5 13.5h-13zM8 6.5v3.2M8 11.4v.6',
  down: 'M8 2.5v11M3.5 9L8 13.5 12.5 9',
  offline: 'M2 6a9 9 0 0 1 12 0M4.5 9a5 5 0 0 1 7 0M8 12.2v.4M2.5 2.5l11 11',
  folder: 'M1.8 4h4.4l1.5 1.8h6.5v7.4H1.8z',
  plus: 'M8 3v10M3 8h10',
  refresh: 'M13.5 8a5.5 5.5 0 1 1-1.7-4M13.5 1.8v3h-3',
  back: 'M13 8H3M7 3.5L2.5 8 7 12.5',
  external: 'M9.5 2.5h4v4M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4',
  projects: 'M2.5 2.5h11v4h-11zM2.5 9.5h11v4h-11z',
  journal: 'M3 2.5h10v11H3zM5.5 5.5h5M5.5 8h5M5.5 10.5h3',
  settings: 'M2 4.5h6M11.5 4.5H14M8 2.8h3.5v3.4H8zM2 11.5h2.5M8 11.5h6M4.5 9.8H8v3.4H4.5z',
  info: 'M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM8 7.2v4M8 4.6v.6',
  key: 'M9.8 6.2a3.4 3.4 0 1 0-3.3 2.6l1-.1 1.3 1.5h1.5v1.5h1.5v1.8h2.4v-2.3L9.7 7.4z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = '' }: { name: IconName; className?: string }): ReactNode {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={`inline-block size-[1.05em] flex-none align-[-0.15em] ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
