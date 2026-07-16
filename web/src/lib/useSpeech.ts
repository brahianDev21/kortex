// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser-native speech-to-text for the chat composer (SPEC §8.6: "Web Speech API first"). A thin,
// feature-detecting wrapper over `SpeechRecognition` — zero dependency, zero server/deployment weight,
// no plaintext audio touching our backend. Unsupported browsers (e.g. Firefox, which ships no
// `SpeechRecognition`) report `supported: false` so the caller can simply hide the mic button.
//
// This is input only. Reading agent replies aloud (`speechSynthesis`, keyed off an agent turn's text) is
// a deliberate follow-up, not built here.
import { useCallback, useEffect, useRef, useState } from "react";

// --- Minimal Web Speech API types --------------------------------------------------------------------
// The Web Speech API is not in TypeScript's DOM lib and there is no AGPL-safe @types package worth adding
// for four fields, so we declare just the surface we touch. Kept local to this file on purpose.
interface SpeechRecognitionAlternative {
  transcript: string;
}
interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternative;
}
interface SpeechRecognitionResultList {
  readonly length: number;
  [index: number]: SpeechRecognitionResult;
}
interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultList;
}
interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface SpeechInput {
  /** False when the browser has no SpeechRecognition — the caller should hide the mic entirely. */
  supported: boolean;
  listening: boolean;
  /** The live, not-yet-final transcript, for an on-screen "listening…" preview. Empty when idle. */
  interim: string;
  start: () => void;
  stop: () => void;
}

export interface UseSpeechOptions {
  /** Called with each finalized transcript chunk. The caller appends it to the composer draft. */
  onFinal: (text: string) => void;
  /** BCP-47 language tag; defaults to the browser UI language. */
  lang?: string;
}

/**
 * Dictation for a text composer. `start()` opens the mic and streams results until `stop()` (or the
 * browser auto-ends after silence). Final chunks go to `onFinal`; interim text is exposed via `interim`
 * for preview. Errors and auto-end reset `listening`/`interim` cleanly rather than surfacing — a denied
 * mic permission or a silent timeout should just quietly stop the mic, not throw at the UI.
 */
export function useSpeech({ onFinal, lang }: UseSpeechOptions): SpeechInput {
  const [supported] = useState<boolean>(() => getRecognitionCtor() !== null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  // Mirror onFinal in a ref so the recognition handlers stay stable and always see the latest callback.
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  const ensureRecognition = useCallback((): SpeechRecognitionLike | null => {
    if (recognitionRef.current) return recognitionRef.current;
    const Ctor = getRecognitionCtor();
    if (!Ctor) return null;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = lang ?? (typeof navigator !== "undefined" ? navigator.language : "en-US");
    rec.onresult = (e) => {
      let interimText = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result) continue;
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) {
          const trimmed = text.trim();
          if (trimmed) onFinalRef.current(trimmed);
        } else {
          interimText += text;
        }
      }
      setInterim(interimText);
    };
    rec.onerror = () => {
      // Benign (no-speech, aborted) or a real failure (not-allowed) alike: just stop cleanly.
      setListening(false);
      setInterim("");
    };
    rec.onend = () => {
      setListening(false);
      setInterim("");
    };
    recognitionRef.current = rec;
    return rec;
  }, [lang]);

  const start = useCallback(() => {
    const rec = ensureRecognition();
    if (!rec || listening) return;
    try {
      rec.start();
      setListening(true);
    } catch {
      // start() throws if called while already active — treat as a no-op.
    }
  }, [ensureRecognition, listening]);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
    setListening(false);
    setInterim("");
  }, []);

  // Tear the mic down on unmount so a navigated-away panel never keeps the microphone open.
  useEffect(() => {
    return () => {
      const rec = recognitionRef.current;
      if (!rec) return;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.abort();
    };
  }, []);

  return { supported, listening, interim, start, stop };
}
