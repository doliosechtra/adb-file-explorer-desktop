/** Brand mark: a white folder with a small phone cut-out on a flat cobalt tile. */
export function BrandMark({ size = 38 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M6.4 13.9c0-1.71 1.39-3.1 3.1-3.1h5.06c.9 0 1.75.39 2.34 1.06l1.15 1.3c.35.4.86.63 1.4.63h9.55c1.71 0 3.1 1.39 3.1 3.1v10.85c0 1.71-1.39 3.1-3.1 3.1H9.5c-1.71 0-3.1-1.39-3.1-3.1V13.9Z"
          fill="#FFFFFF"
        />
        <rect x="22.6" y="16.8" width="11" height="16" rx="2.8" fill="#1D4ED8" stroke="#FFFFFF" strokeWidth="1.4" />
        <rect x="25.2" y="19.7" width="5.8" height="8" rx="1.1" fill="#BFDBFE" />
        <circle cx="28.1" cy="30.1" r="0.95" fill="#FFFFFF" />
      </svg>
    </span>
  )
}
