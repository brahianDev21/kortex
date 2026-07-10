// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared primitives, kept few and quiet so the signature moments (the live-repaint, the command surface)
// carry the personality. Everything is authored against the themed CSS-variable colours.
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

function cx(...parts: Array<string | false | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * The Kortex mark: a block holding a smaller block — the nested-page tree — with a synapse dot for the
 * "cortex" it thinks with. Drawn in the current text/accent colours so it lives in every palette.
 */
export function Brand({ size = 20 }: { size?: number }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-2 select-none">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="6" stroke="currentColor" strokeWidth="1.6" opacity="0.9" />
        <rect x="7" y="7" width="7.5" height="7.5" rx="2.5" stroke="currentColor" strokeWidth="1.6" opacity="0.55" />
        <circle cx="16.5" cy="16.5" r="2.1" fill="var(--color-accent)" />
      </svg>
      <span className="font-display text-[1.05rem] font-semibold tracking-tight lowercase">kortex</span>
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost";
  children: ReactNode;
};

export function Button({ variant = "primary", className, children, ...props }: ButtonProps): JSX.Element {
  const base =
    "inline-flex items-center justify-center gap-2 rounded px-4 py-2 text-sm font-medium " +
    "transition-[background-color,border-color,transform,opacity] duration-150 " +
    "disabled:opacity-50 disabled:cursor-not-allowed active:translate-y-px";
  const styles =
    variant === "primary"
      ? "bg-accent text-accent-contrast hover:brightness-105"
      : "border border-border text-text hover:bg-surface-2";
  return (
    <button className={cx(base, styles, className)} {...props}>
      {children}
    </button>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { mono?: boolean };

export function TextInput({ mono, className, ...props }: InputProps): JSX.Element {
  return (
    <input
      className={cx(
        "w-full rounded border border-border bg-surface px-3 py-2 text-sm text-text",
        "placeholder:text-faint focus:border-ring",
        mono && "font-mono tracking-tight",
        className
      )}
      {...props}
    />
  );
}

/** A machine-identity tag (agent name, model id, keyboard hint) — mono on purpose. */
export function Tag({ children }: { children: ReactNode }): JSX.Element {
  return (
    <span className="inline-flex items-center rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[0.7rem] text-muted">
      {children}
    </span>
  );
}

export function Spinner({ label }: { label?: string }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted" role="status">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-border border-t-accent" />
      {label}
    </span>
  );
}

/**
 * The "agent is thinking" indicator shown inside an empty streaming bubble. Three dots fade in and
 * out in sequence — quieter than a spinner, reads as a conversation pause. Stagger is applied via
 * `animation-delay` so the three dots wave rather than blink in lockstep.
 */
export function TypingDots({ label }: { label?: string }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted" role="status">
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        <span
          className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted"
          style={{ animationDelay: "0ms" }}
        />
        <span
          className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted"
          style={{ animationDelay: "180ms" }}
        />
        <span
          className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted"
          style={{ animationDelay: "360ms" }}
        />
      </span>
      {label}
    </span>
  );
}
