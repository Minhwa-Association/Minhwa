"use client";

/** A submit button that asks "are you sure?" first — for steps that can't be undone. */
export function ConfirmButton({ children, message, className, style, title, ariaLabel }: {
  children: React.ReactNode; message: string; className?: string; style?: React.CSSProperties; title?: string; ariaLabel?: string;
}) {
  return (
    <button type="submit" className={className} style={style} title={title} aria-label={ariaLabel}
      onClick={(e) => { if (!window.confirm(message)) e.preventDefault(); }}>
      {children}
    </button>
  );
}
