import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { EFFORT_LABEL, totalTime, type Effort, type Recipe } from "../types";
import { imageUrl } from "./api";

/*
 * Small shared pieces of the recipes UI. Everything is coloured from theme
 * tokens (primary / base-content mixes) so each palette, light or dark, works.
 */

export const btnPrimary = "btn btn-sm btn-primary";
export const btnQuiet = "btn btn-sm btn-ghost";

const FLAME_COUNT: Record<Effort, number> = { fast: 1, regular: 2, allday: 3 };

/** The effort marker: one to three small flames — "how long the fire burns". */
export function Flames({ effort, size = 12 }: { effort: Effort; size?: number }) {
  return (
    <span
      className="inline-flex items-center gap-px text-primary"
      title={`${EFFORT_LABEL[effort]} cooking`}
      aria-label={`${EFFORT_LABEL[effort]} cooking`}
    >
      {Array.from({ length: 3 }, (_, i) => (
        <svg
          key={i}
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          className={i < FLAME_COUNT[effort] ? "" : "opacity-20"}
          aria-hidden
        >
          <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
        </svg>
      ))}
    </span>
  );
}

/** "45 min · serves 4" — whichever parts the recipe has. */
export function metaLine(r: Recipe): string {
  return [totalTime(r), r.servings ? `serves ${r.servings}` : undefined].filter(Boolean).join(" · ");
}

/** The recipe's photo, or a quiet serif initial when it has none. */
export function Photo({ recipe, className }: { recipe: Recipe; className?: string }) {
  return recipe.image ? (
    <img
      src={imageUrl(recipe.image)}
      alt=""
      loading="lazy"
      draggable={false}
      className={`object-cover ${className ?? ""}`}
    />
  ) : (
    <div
      className={`grid place-items-center bg-primary/10 font-serif text-5xl text-primary/40 ${className ?? ""}`}
      aria-hidden
    >
      {recipe.name.charAt(0).toUpperCase()}
    </div>
  );
}

export function Tag({ children }: { children: string }) {
  return (
    <span className="rounded-full bg-base-content/[0.07] px-2 py-0.5 text-[11px] text-base-content/60">
      {children}
    </span>
  );
}

/** A dim keyboard hint: `<Key>Q</Key> queue`. */
export function Key({ children }: { children: string }) {
  return <kbd className="kbd kbd-xs">{children}</kbd>;
}

/** Recipe method, markdown — elements styled directly so they inherit the theme. */
export function Method({ markdown }: { markdown: string }) {
  return (
    <div className="font-sans text-[15px] leading-relaxed text-base-content/85">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: (p) => <h3 className="mb-2 mt-4 font-serif text-lg font-semibold text-base-content first:mt-0" {...p} />,
          h2: (p) => <h4 className="mb-1.5 mt-3 font-serif text-base font-semibold text-base-content first:mt-0" {...p} />,
          h3: (p) => <h5 className="mb-1 mt-3 font-sans text-sm font-semibold text-base-content first:mt-0" {...p} />,
          p: (p) => <p className="mb-2.5 last:mb-0" {...p} />,
          ul: (p) => <ul className="mb-2.5 list-disc space-y-1.5 pl-5" {...p} />,
          ol: (p) => <ol className="mb-2.5 list-decimal space-y-1.5 pl-5" {...p} />,
          li: (p) => <li className="marker:text-primary/70" {...p} />,
          strong: (p) => <strong className="font-semibold text-base-content" {...p} />,
          a: (p) => <a className="text-primary underline underline-offset-2" target="_blank" rel="noreferrer" {...p} />,
          code: (p) => <code className="rounded bg-base-content/10 px-1 py-0.5 font-mono text-[0.85em]" {...p} />,
          blockquote: (p) => (
            <blockquote className="mb-2.5 border-l-2 border-primary/40 pl-3 font-serif italic text-base-content/70" {...p} />
          ),
          hr: () => <hr className="my-3 border-base-content/10" />,
          table: (p) => <table className="mb-2.5 w-full border-collapse text-[0.9em]" {...p} />,
          th: (p) => <th className="border-b border-base-content/20 py-1 pr-3 text-left font-semibold" {...p} />,
          td: (p) => <td className="border-b border-base-content/5 py-1 pr-3 align-top" {...p} />,
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
