// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSpeech } from "./useSpeech";

// A controllable stand-in for the browser SpeechRecognition. Tests drive its handlers directly to
// simulate final/interim results and lifecycle events without any real microphone.
class MockRecognition {
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => this.onend?.());
  abort = vi.fn();

  // Test helper: fire a results event shaped like the Web Speech API's.
  emit(chunks: Array<{ transcript: string; isFinal: boolean }>): void {
    const results = chunks.map((c) => {
      const r = { 0: { transcript: c.transcript }, isFinal: c.isFinal, length: 1 };
      return r;
    }) as unknown as { length: number; [i: number]: unknown };
    (results as { length: number }).length = chunks.length;
    this.onresult?.({ resultIndex: 0, results });
  }
}

let instances: MockRecognition[];

function installRecognition(): void {
  instances = [];
  (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = vi.fn(() => {
    const m = new MockRecognition();
    instances.push(m);
    return m;
  });
}

function uninstallRecognition(): void {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
}

afterEach(() => {
  uninstallRecognition();
  vi.restoreAllMocks();
});

describe("useSpeech", () => {
  describe("feature detection", () => {
    it("reports unsupported when the browser has no SpeechRecognition", () => {
      uninstallRecognition();
      const { result } = renderHook(() => useSpeech({ onFinal: vi.fn() }));
      expect(result.current.supported).toBe(false);
    });

    it("reports supported when webkitSpeechRecognition exists", () => {
      (window as unknown as { webkitSpeechRecognition: unknown }).webkitSpeechRecognition = vi.fn(
        () => new MockRecognition()
      );
      const { result } = renderHook(() => useSpeech({ onFinal: vi.fn() }));
      expect(result.current.supported).toBe(true);
    });
  });

  describe("with a working recognition", () => {
    beforeEach(() => installRecognition());

    it("starts listening and configures continuous + interim results", () => {
      const { result } = renderHook(() => useSpeech({ onFinal: vi.fn(), lang: "es-ES" }));
      act(() => result.current.start());

      expect(result.current.listening).toBe(true);
      expect(instances).toHaveLength(1);
      expect(instances[0]!.start).toHaveBeenCalled();
      expect(instances[0]!.continuous).toBe(true);
      expect(instances[0]!.interimResults).toBe(true);
      expect(instances[0]!.lang).toBe("es-ES");
    });

    it("calls onFinal with trimmed final chunks and exposes interim text", () => {
      const onFinal = vi.fn();
      const { result } = renderHook(() => useSpeech({ onFinal }));
      act(() => result.current.start());

      act(() => instances[0]!.emit([{ transcript: "  buy milk  ", isFinal: true }]));
      expect(onFinal).toHaveBeenCalledWith("buy milk");

      act(() => instances[0]!.emit([{ transcript: "and eggs", isFinal: false }]));
      expect(result.current.interim).toBe("and eggs");
      expect(onFinal).toHaveBeenCalledTimes(1); // interim did not fire onFinal
    });

    it("ignores empty final chunks", () => {
      const onFinal = vi.fn();
      const { result } = renderHook(() => useSpeech({ onFinal }));
      act(() => result.current.start());
      act(() => instances[0]!.emit([{ transcript: "   ", isFinal: true }]));
      expect(onFinal).not.toHaveBeenCalled();
    });

    it("clears listening + interim on end", () => {
      const { result } = renderHook(() => useSpeech({ onFinal: vi.fn() }));
      act(() => result.current.start());
      act(() => instances[0]!.emit([{ transcript: "hi", isFinal: false }]));
      expect(result.current.interim).toBe("hi");

      act(() => instances[0]!.onend?.());
      expect(result.current.listening).toBe(false);
      expect(result.current.interim).toBe("");
    });

    it("clears listening on a recognition error (e.g. permission denied)", () => {
      const { result } = renderHook(() => useSpeech({ onFinal: vi.fn() }));
      act(() => result.current.start());
      act(() => instances[0]!.onerror?.({ error: "not-allowed" }));
      expect(result.current.listening).toBe(false);
    });

    it("stop() stops the recognition and resets state", () => {
      const { result } = renderHook(() => useSpeech({ onFinal: vi.fn() }));
      act(() => result.current.start());
      act(() => result.current.stop());
      expect(instances[0]!.stop).toHaveBeenCalled();
      expect(result.current.listening).toBe(false);
    });

    it("aborts the recognition on unmount", () => {
      const { result, unmount } = renderHook(() => useSpeech({ onFinal: vi.fn() }));
      act(() => result.current.start());
      const rec = instances[0]!;
      unmount();
      expect(rec.abort).toHaveBeenCalled();
    });
  });
});
