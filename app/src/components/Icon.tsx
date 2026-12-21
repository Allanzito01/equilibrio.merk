import type { SVGProps } from 'react';

/* Ícones SVG próprios (sem CDN: a CSP bloqueia fontes/scripts de terceiros). */

type IconProps = SVGProps<SVGSVGElement>;

const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

export function IconInfo(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4M12 8h.01" />
    </svg>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  );
}

export function IconWarning(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  );
}

export function IconError(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="m15 9-6 6M9 9l6 6" />
    </svg>
  );
}

export function IconBack(props: IconProps) {
  return (
    <svg {...base} width="24" height="24" {...props}>
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

/** Coração preenchido (substitui o "bxs-heart" do Boxicons do original). */
export function IconHeart(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden focusable={false} {...props}>
      <path d="M12 21.35 10.55 20C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35Z" />
    </svg>
  );
}

export function IconMic(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8" />
    </svg>
  );
}

export function IconDownload(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
    </svg>
  );
}

/* Marcas dos contatos do rodapé: desenhos próprios, preenchidos com a cor do texto. */
const brand = { viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true, focusable: false } as const;

export function IconWhatsApp(props: IconProps) {
  return (
    <svg {...brand} {...props}>
      <path
        fillRule="evenodd"
        d="M12 2a10 10 0 0 0-8.66 15l-1.3 4.77a.5.5 0 0 0 .62.61L7.5 21A10 10 0 1 0 12 2Zm0 1.9a8.1 8.1 0 1 1-4.13 15.07.95.95 0 0 0-.73-.1l-2.83.77.76-2.78a.95.95 0 0 0-.1-.74A8.1 8.1 0 0 1 12 3.9Z"
      />
      <path d="M8.6 7.2c.2-.2.5-.3.8-.3h.5c.2 0 .4.1.5.4l.8 1.9c.1.2 0 .5-.1.7l-.6.7c-.1.1-.1.3 0 .5.5.9 1.2 1.6 2 2.1.4.3.8.5 1.2.6.2.1.4 0 .5-.1l.7-.8c.2-.2.4-.2.6-.1l1.9.9c.2.1.4.3.4.5v.5c0 .4-.2.8-.5 1-.6.5-1.4.7-2.2.6-1.5-.2-3-1-4.3-2.2-1.2-1.2-2.1-2.6-2.4-4.1-.2-.9.1-1.8.6-2.4Z" />
    </svg>
  );
}

export function IconGitHub(props: IconProps) {
  return (
    <svg {...brand} {...props}>
      <path d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57l-.02-2.04c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .1-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .31.2.69.82.57A12 12 0 0 0 12 .3Z" />
    </svg>
  );
}

export function IconLinkedIn(props: IconProps) {
  return (
    <svg {...brand} {...props}>
      <path
        fillRule="evenodd"
        d="M4 2h16a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm1.6 7.6v9h2.9v-9H5.6Zm1.45-4.4a1.68 1.68 0 1 0 0 3.36 1.68 1.68 0 0 0 0-3.36Zm3.6 4.4v9h2.88v-4.6c0-1.2.23-2.37 1.73-2.37 1.48 0 1.5 1.4 1.5 2.45v4.52h2.88v-5.1c0-2.5-.54-4.42-3.46-4.42-1.4 0-2.34.77-2.72 1.5h-.04V9.6h-2.77Z"
      />
    </svg>
  );
}
