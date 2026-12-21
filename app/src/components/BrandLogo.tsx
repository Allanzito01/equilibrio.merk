/**
 * Logo B2 (sacola de compras com o "e" de equilibrio), o mesmo de src/assets/logo-b2.svg, inline e
 * decorativo: quem lê a tela ouve o título "equilibrio.merk" ao lado.
 */
export function BrandLogo({ size = 64, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <rect width="512" height="512" rx="112" fill="#17703c" />
      <g transform="translate(256 256) scale(0.88) translate(-256 -290)">
        <path d="M196 204v-34a60 60 0 0 1 120 0v34" fill="none" stroke="#ffffff" strokeWidth="32" strokeLinecap="round" />
        <path
          d="M146 196h220c10 0 18 8 19 18l14 180c1 13-9 24-22 24H135c-13 0-23-11-22-24l14-180c1-10 9-18 19-18z"
          fill="#ffffff"
        />
        <circle cx="196" cy="236" r="12" fill="#125a30" />
        <circle cx="316" cy="236" r="12" fill="#125a30" />
        <path d="M206 322h104" fill="none" stroke="#17703c" strokeWidth="30" strokeLinecap="round" />
        <path d="M310 322a54 54 0 1 0-12 34" fill="none" stroke="#17703c" strokeWidth="30" strokeLinecap="round" />
      </g>
    </svg>
  );
}
