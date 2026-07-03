// SPDX-License-Identifier: AGPL-3.0-or-later
// First-run setup (SPEC §8.1). Three ordered steps: choose a palette, connect a model, then step into the
// workspace. The signature move lives here — selecting a palette repaints the whole screen live, so the
// promise "change it later just by asking" is demonstrated before you've asked anything.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type OnboardingStatus } from "../lib/api";
import { applyPaletteTokens, type Palette } from "../lib/theme";
import { usePalettes } from "../lib/queries";
import { useAuth } from "../state/auth";
import { Brand, Button, TextInput, Spinner } from "../ui";

type Step = "palette" | "model" | "done";
const STEP_ORDER: Step[] = ["palette", "model", "done"];

export function Onboarding({ initial }: { initial: OnboardingStatus }): JSX.Element {
  const [step, setStep] = useState<Step>("palette");
  const [paletteId, setPaletteId] = useState<string | null>(initial.paletteId);

  const index = STEP_ORDER.indexOf(step);
  return (
    <div className="grid min-h-full grid-rows-[auto_1fr]">
      <header className="flex items-center justify-between px-6 py-5 sm:px-10">
        <Brand />
        <span className="font-mono text-xs text-faint">step {index + 1} of {STEP_ORDER.length}</span>
      </header>

      <main className="grid place-items-center px-6 pb-16">
        <div key={step} className="w-full max-w-prose animate-rise-in">
          {step === "palette" && (
            <PaletteStep
              paletteId={paletteId}
              onPick={setPaletteId}
              onNext={() => setStep("model")}
            />
          )}
          {step === "model" && (
            <ModelStep defaultModel={initial.defaultModel} onNext={() => setStep("done")} />
          )}
          {step === "done" && <DoneStep />}
        </div>
      </main>
    </div>
  );
}

function StepHeading({ eyebrow, title, children }: { eyebrow: string; title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="font-mono text-xs uppercase tracking-widest text-accent">{eyebrow}</p>
      <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-3 leading-relaxed text-muted">{children}</p>
    </div>
  );
}

// --- Step 1: palette ------------------------------------------------------

function PaletteStep({
  paletteId,
  onPick,
  onNext,
}: {
  paletteId: string | null;
  onPick: (id: string) => void;
  onNext: () => void;
}): JSX.Element {
  const { data: palettes, isLoading } = usePalettes();
  const [saving, setSaving] = useState(false);
  const committed = useRef<Palette | null>(null);

  // Apply the committed palette whenever it changes (and on first load, once palettes arrive).
  useEffect(() => {
    if (!palettes) return;
    const current = palettes.find((p) => p.id === paletteId) ?? palettes[0]!;
    committed.current = current;
    applyPaletteTokens(current.tokens);
    if (!paletteId) onPick(current.id);
  }, [palettes, paletteId, onPick]);

  async function next(): Promise<void> {
    if (!paletteId || saving) return;
    setSaving(true);
    try {
      await api.setPalette(paletteId);
      onNext();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-8">
      <StepHeading eyebrow="Appearance" title="Make it yours">
        Pick a palette. The whole app changes as you try them — and later you can just ask the agent to
        “make it warmer.”
      </StepHeading>

      {isLoading || !palettes ? (
        <Spinner label="Loading palettes…" />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {palettes.map((p) => (
            <Swatch
              key={p.id}
              palette={p}
              selected={p.id === paletteId}
              onHover={() => applyPaletteTokens(p.tokens)}
              onLeave={() => committed.current && applyPaletteTokens(committed.current.tokens)}
              onSelect={() => {
                committed.current = p;
                applyPaletteTokens(p.tokens);
                onPick(p.id);
              }}
            />
          ))}
        </div>
      )}

      <div className="flex justify-end">
        <Button onClick={next} disabled={!paletteId || saving}>
          {saving ? "Saving…" : "Continue"}
        </Button>
      </div>
    </div>
  );
}

/** A swatch is a tiny mock of the workspace in that theme — you preview the product, not a colour chip. */
function Swatch({
  palette,
  selected,
  onHover,
  onLeave,
  onSelect,
}: {
  palette: Palette;
  selected: boolean;
  onHover: () => void;
  onLeave: () => void;
  onSelect: () => void;
}): JSX.Element {
  const t = palette.tokens;
  return (
    <button
      type="button"
      onClick={onSelect}
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
      onFocus={onHover}
      onBlur={onLeave}
      aria-pressed={selected}
      className="group text-left"
    >
      <div
        className="overflow-hidden rounded-lg border transition-[transform,box-shadow] duration-200 group-hover:-translate-y-0.5"
        style={{
          background: t["--color-bg"],
          borderColor: selected ? t["--color-accent"] : t["--color-border"],
          boxShadow: selected ? `0 0 0 1px ${t["--color-accent"]}` : "none",
        }}
      >
        <div className="flex h-20 flex-col justify-between p-2.5">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: t["--color-accent"] }} />
            <span className="h-1.5 w-8 rounded-full" style={{ background: t["--color-muted"] }} />
          </div>
          <div className="rounded-md p-1.5" style={{ background: t["--color-surface"] }}>
            <span className="block h-1.5 w-3/4 rounded-full" style={{ background: t["--color-text"] }} />
            <span className="mt-1 block h-1.5 w-1/2 rounded-full" style={{ background: t["--color-faint"] }} />
          </div>
        </div>
      </div>
      <div className="mt-2 px-0.5">
        <div className="text-sm font-medium text-text">{palette.name}</div>
        <div className="text-xs text-faint">{palette.note}</div>
      </div>
    </button>
  );
}

// --- Step 2: model --------------------------------------------------------

const MODEL_SUGGESTIONS = [
  "anthropic/claude-sonnet-5",
  "anthropic/claude-3.7-sonnet",
  "openai/gpt-4o",
  "google/gemini-2.0-flash-001",
  "meta-llama/llama-3.3-70b-instruct",
];

function ModelStep({
  defaultModel,
  onNext,
}: {
  defaultModel: string | null;
  onNext: () => void;
}): JSX.Element {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(defaultModel ?? MODEL_SUGGESTIONS[0]!);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function connect(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (busy || !apiKey.trim() || !model.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.connectModel(apiKey.trim(), model.trim());
      onNext();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn’t save that. Check the key and try again.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={connect} className="space-y-8">
      <StepHeading eyebrow="Model" title="Connect a model">
        Kortex talks to models through OpenRouter. Your key is encrypted on your server and never sent back
        to this screen.
      </StepHeading>

      <div className="space-y-5">
        <div className="space-y-2">
          <label htmlFor="key" className="block text-sm text-muted">
            OpenRouter API key
          </label>
          <TextInput
            id="key"
            mono
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="sk-or-…"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </div>

        <div className="space-y-2">
          <label htmlFor="model" className="block text-sm text-muted">
            Default model
          </label>
          <TextInput
            id="model"
            mono
            list="model-options"
            spellCheck={false}
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
          <datalist id="model-options">
            {MODEL_SUGGESTIONS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <p className="text-xs text-faint">The master agent uses this unless a page sets its own.</p>
        </div>

        {error && (
          <p className="text-sm text-accent" role="alert">
            {error}
          </p>
        )}
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={busy || !apiKey.trim() || !model.trim()}>
          {busy ? "Connecting…" : "Continue"}
        </Button>
      </div>
    </form>
  );
}

// --- Step 3: done ---------------------------------------------------------

function DoneStep(): JSX.Element {
  const token = useAuth((s) => s.token) ?? "";
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function enter(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.complete();
      // Success unmounts this screen (status flips to onboarded → the shell renders), so no reset needed.
      await queryClient.invalidateQueries({ queryKey: ["status"] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn’t finish setup. Try again.");
      setBusy(false);
    }
  }

  async function copy(): Promise<void> {
    await navigator.clipboard.writeText(token);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="space-y-8">
      <StepHeading eyebrow="Ready" title="You’re set">
        One more thing to keep: your access token. Use this same token to sign in on the Android app.
      </StepHeading>

      <div className="themed rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-muted">Access token</span>
          <button
            type="button"
            onClick={copy}
            className="font-mono text-xs text-accent hover:brightness-110"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <code className="mt-2 block break-all font-mono text-sm text-text">{token}</code>
      </div>

      <div className="flex items-center justify-end gap-4">
        {error && (
          <p className="text-sm text-accent" role="alert">
            {error}
          </p>
        )}
        <Button onClick={enter} disabled={busy}>
          {busy ? "Opening…" : "Enter workspace"}
        </Button>
      </div>
    </div>
  );
}
