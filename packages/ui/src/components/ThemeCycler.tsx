import { useEffect, useMemo, useRef, useState } from "react";
import { useHotkey } from "@hub/components";
import { updateConfig, type HubConfig } from "../lib/api";
import { discoverThemes } from "../lib/themes";
import { resolveTheme, themeSlot } from "../lib/useTheme";

const PERSIST_MS = 700; // let a run of presses settle before saving
const SHOW_MS = 1600;

/**
 * `,` / `.` step to the previous / next theme — only from the idle top level
 * (no card focused, no modal or screensaver up). The pick is applied at once
 * and saved to the hub config shortly after, into whichever slot is driving
 * the theme right now (`theme`, or `themeDay`/`themeNight` in auto mode).
 * A small toast names the new theme, drawn in that theme's own type.
 */
export function ThemeCycler({
  config,
  onChange,
  disabled,
}: {
  config: HubConfig;
  onChange: (next: HubConfig) => void;
  disabled: boolean;
}) {
  const { focusedId } = useHotkey();
  const themes = useMemo(() => discoverThemes().map((t) => t.name), []);
  const [toast, setToast] = useState<{ name: string; key: number } | null>(null);

  // Latest values for the key handler, without re-binding it on every change.
  const live = useRef({ config, onChange });
  live.current = { config, onChange };
  const persistTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef<Partial<HubConfig> | null>(null);

  const idle = !disabled && focusedId === null;

  useEffect(() => {
    if (!idle || themes.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "," && e.key !== ".") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) return;
      e.preventDefault();

      const { config, onChange } = live.current;
      const slot = themeSlot(config);
      const i = themes.indexOf(resolveTheme(config));
      const step = e.key === "." ? 1 : -1;
      const next = themes[(i + step + themes.length) % themes.length] ?? themes[0]!;

      onChange({ ...config, [slot]: next });
      setToast({ name: next, key: Date.now() });

      pending.current = { [slot]: next };
      clearTimeout(persistTimer.current);
      persistTimer.current = setTimeout(() => {
        const patch = pending.current;
        pending.current = null;
        if (patch) updateConfig(patch).catch((err) => console.warn("[theme] save failed", err));
      }, PERSIST_MS);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [idle, themes]);

  // Flush an unsaved pick if we unmount mid-run.
  useEffect(
    () => () => {
      clearTimeout(persistTimer.current);
      if (pending.current) void updateConfig(pending.current).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), SHOW_MS);
    return () => clearTimeout(t);
  }, [toast]);

  if (!toast) return null;
  const n = themes.indexOf(toast.name) + 1;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[clamp(20px,4vw,48px)] z-[900] flex justify-center">
      {/* Keyed so each press replays the pop-in. */}
      <div
        key={toast.key}
        role="status"
        className="hub-theme-toast panel flex items-center gap-4 px-6 py-3"
      >
        <span className="hotkey-hint">,</span>
        <span className="flex flex-col items-center gap-0.5">
          <span
            className="text-[clamp(18px,2vw,26px)] leading-tight text-base-content"
            style={{ fontFamily: "var(--hub-label-font)", letterSpacing: "var(--hub-label-tracking)" }}
          >
            {toast.name}
          </span>
          <span className="font-mono text-[11px] text-base-content/45">
            {n} / {themes.length}
          </span>
        </span>
        <span className="hotkey-hint">.</span>
      </div>
      <style>{`
        .hub-theme-toast {
          animation: hubThemeToast ${SHOW_MS}ms ease-out both;
        }
        @keyframes hubThemeToast {
          0% { opacity: 0; transform: translateY(-10px) scale(0.96); }
          10%, 75% { opacity: 1; transform: none; }
          100% { opacity: 0; transform: translateY(-4px); }
        }
        @media (prefers-reduced-motion: reduce) {
          .hub-theme-toast { animation: none; }
        }
      `}</style>
    </div>
  );
}
