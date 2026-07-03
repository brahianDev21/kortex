// SPDX-License-Identifier: AGPL-3.0-or-later
// Top-level flow: no token → connect; then read onboarding status → onboarding or the workspace. Kept as
// three plain states rather than a router — that's the whole surface for now (SPEC §8.1).
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "./state/auth";
import { api } from "./lib/api";
import { applyPaletteTokens } from "./lib/theme";
import { usePalettes } from "./lib/queries";
import { Brand, Spinner, Button } from "./ui";
import { ConnectGate } from "./screens/ConnectGate";
import { Onboarding } from "./screens/Onboarding";
import { Shell } from "./screens/Shell";

export function App(): JSX.Element {
  const token = useAuth((s) => s.token);
  if (!token) return <ConnectGate />;
  return <Authed />;
}

function Authed(): JSX.Element {
  const statusQ = useQuery({ queryKey: ["status"], queryFn: api.status });

  if (statusQ.isLoading) return <Splash />;
  if (statusQ.isError) {
    return <ErrorScreen message={(statusQ.error as Error).message} onRetry={() => void statusQ.refetch()} />;
  }

  const status = statusQ.data!;
  return (
    <>
      <PersistedTheme paletteId={status.paletteId} />
      {status.onboarded ? <Shell status={status} /> : <Onboarding initial={status} />}
    </>
  );
}

/** Apply the workspace's saved palette on load (onboarding drives its own live preview separately). */
function PersistedTheme({ paletteId }: { paletteId: string | null }): null {
  const { data: palettes } = usePalettes();
  useEffect(() => {
    if (!paletteId || !palettes) return;
    const match = palettes.find((p) => p.id === paletteId);
    if (match) applyPaletteTokens(match.tokens);
  }, [paletteId, palettes]);
  return null;
}

function Splash(): JSX.Element {
  return (
    <div className="grid min-h-full place-items-center">
      <div className="flex flex-col items-center gap-5 animate-fade-in">
        <Brand size={28} />
        <Spinner label="Waking the workspace…" />
      </div>
    </div>
  );
}

function ErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }): JSX.Element {
  return (
    <div className="grid min-h-full place-items-center px-6">
      <div className="themed max-w-prose rounded-lg border border-border bg-surface p-6 text-center">
        <p className="text-sm text-muted">Couldn’t reach your workspace.</p>
        <p className="mt-1 text-text">{message}</p>
        <div className="mt-5">
          <Button variant="ghost" onClick={onRetry}>
            Try again
          </Button>
        </div>
      </div>
    </div>
  );
}
