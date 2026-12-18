import { useEffect, useMemo, useRef, useState } from "react";
import type { PanelProps } from "@hub/sdk";
import {
  EmptyState,
  ErrorState,
  IconCheck,
  IconPlus,
  IconX,
  LoadingState,
  ScrollView,
  TextInput,
  Title,
  useCard,
  useModuleHotkeys,
} from "@hub/components";
import type { Recipe } from "../types";
import { useRecipes } from "./api";
import { btnPrimary, btnQuiet, Flames, Key, metaLine, Photo, Tag } from "./bits";
import { GroceryModal } from "./GroceryModal";
import { RecipeEditor } from "./RecipeEditor";
import { RecipeView } from "./RecipeView";

type Open =
  | { kind: "view"; id: string }
  | { kind: "edit"; id: string | null }
  | { kind: "grocery" }
  | null;

/**
 * The recipes tab: a searchable wall of recipe cards. Tap (or Enter) opens one;
 * the round button (or Q) queues it for the next grocery list; the bar at the
 * bottom sends the queue's ingredients to a to-do list.
 */
export function RecipesPanel(_props: PanelProps) {
  const [open, setOpen] = useState<Open>(null);
  // Poll while a saved recipe is being edited, so a phone photo shows up.
  const { query, refresh, setQueue } = useRecipes(open?.kind === "edit" && open.id !== null);
  const { focused } = useCard();

  const recipes = query.data?.recipes ?? [];
  const queue = query.data?.queue ?? [];
  const byId = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);
  const queued = queue.map((id) => byId.get(id)).filter((r): r is Recipe => r !== undefined);

  const [search, setSearch] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const tags = useMemo(() => {
    const count = new Map<string, number>();
    for (const r of recipes) for (const t of r.tags) count.set(t, (count.get(t) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
  }, [recipes]);

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return recipes.filter(
      (r) =>
        (!tag || r.tags.includes(tag)) &&
        words.every((w) => `${r.name} ${r.tags.join(" ")} ${r.ingredients.join(" ")}`.toLowerCase().includes(w)),
    );
  }, [recipes, search, tag]);

  const at = Math.min(cursor, Math.max(shown.length - 1, 0));
  const current = shown[at];

  const toggleQueue = (id: string) =>
    void setQueue(queue.includes(id) ? queue.filter((q) => q !== id) : [...queue, id]);

  /** Move the keyboard cursor; up/down step by however many cards fit a row. */
  const move = (dx: number, dy: number) => {
    const cols = gridRef.current
      ? getComputedStyle(gridRef.current).gridTemplateColumns.split(" ").filter(Boolean).length
      : 1;
    setCursor(Math.max(0, Math.min(shown.length - 1, at + dx + dy * Math.max(cols, 1))));
  };

  useEffect(() => {
    if (!focused) return;
    gridRef.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at, focused]);

  useModuleHotkeys({
    arrowleft: () => move(-1, 0),
    arrowright: () => move(1, 0),
    arrowup: () => move(0, -1),
    arrowdown: () => move(0, 1),
    enter: () => current && setOpen({ kind: "view", id: current.id }),
    q: () => current && toggleQueue(current.id),
    e: () => current && setOpen({ kind: "edit", id: current.id }),
    n: () => setOpen({ kind: "edit", id: null }),
    g: () => queued.length > 0 && setOpen({ kind: "grocery" }),
    "/": () => searchRef.current?.focus(),
  });

  const viewing = open?.kind === "view" ? byId.get(open.id) : undefined;
  const editing = open?.kind === "edit" && open.id !== null ? byId.get(open.id) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* ── Header: title, search, tag filter, new ── */}
      <div className="flex items-center gap-3">
        <Title>Recipes</Title>
        <TextInput
          ref={searchRef}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "ArrowDown") e.currentTarget.blur();
          }}
          placeholder="Search recipes or ingredients…"
          aria-label="Search recipes"
          className="w-[clamp(180px,22vw,320px)]"
        />
        <ScrollView axis="x" className="flex min-w-0 flex-1 items-center gap-1.5">
          {tags.map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={t === tag}
              onClick={() => {
                setTag(t === tag ? null : t);
                setCursor(0);
              }}
              className={`shrink-0 rounded-full border px-3 py-1 text-xs transition-colors ${
                t === tag
                  ? "border-primary/40 bg-primary/15 font-medium text-primary"
                  : "border-base-content/10 text-base-content/60 hover:bg-base-content/5"
              }`}
            >
              {t}
            </button>
          ))}
        </ScrollView>
        <button type="button" className={btnPrimary} onClick={() => setOpen({ kind: "edit", id: null })}>
          <IconPlus size={14} /> New recipe
        </button>
      </div>

      {/* ── The wall of cards ── */}
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState>Couldn't load the recipes.</ErrorState>
      ) : recipes.length === 0 ? (
        <EmptyState>No recipes yet. Add your first with “New recipe”, or ask the assistant for an idea and save it.</EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState>Nothing matches that search.</EmptyState>
      ) : (
        <ScrollView className="min-h-0 flex-1">
          <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3 p-0.5">
            {shown.map((r, i) => {
              const isQueued = queue.includes(r.id);
              const meta = metaLine(r);
              return (
                <article
                  key={r.id}
                  data-index={i}
                  className={`relative overflow-hidden rounded-[var(--radius-box)] border bg-base-content/[0.03] transition-colors ${
                    isQueued ? "border-primary/60" : "border-base-content/10"
                  } ${focused && i === at ? "outline outline-2 outline-offset-1 outline-primary" : ""}`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCursor(i);
                      setOpen({ kind: "view", id: r.id });
                    }}
                    className="block w-full text-left"
                  >
                    <Photo recipe={r} className="aspect-[4/3] w-full" />
                    <div className="flex flex-col gap-1.5 p-3">
                      <h3 className="truncate font-serif text-[17px] font-semibold leading-tight text-base-content">
                        {r.name}
                      </h3>
                      <div className="flex items-center gap-2 text-xs text-base-content/55">
                        <Flames effort={r.effort} />
                        {meta && <span className="truncate">{meta}</span>}
                      </div>
                      {r.tags.length > 0 && (
                        <div className="flex h-[22px] flex-wrap gap-1 overflow-hidden">
                          {r.tags.map((t) => (
                            <Tag key={t}>{t}</Tag>
                          ))}
                        </div>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleQueue(r.id)}
                    aria-pressed={isQueued}
                    aria-label={isQueued ? `Remove ${r.name} from the grocery queue` : `Queue ${r.name} for groceries`}
                    title={isQueued ? "Queued for groceries" : "Queue for groceries"}
                    className={`absolute right-2 top-2 grid h-9 w-9 place-items-center rounded-full border shadow-sm transition-colors ${
                      isQueued
                        ? "border-primary bg-primary text-primary-content"
                        : "border-base-content/15 bg-base-200 text-base-content/60 hover:text-primary"
                    }`}
                  >
                    {isQueued ? <IconCheck size={16} /> : <IconPlus size={16} />}
                  </button>
                </article>
              );
            })}
          </div>
        </ScrollView>
      )}

      {/* ── Footer: the grocery queue (and, while focused, the keys) ── */}
      {(queued.length > 0 || focused) && (
        <div className="flex items-center gap-3 border-t border-base-content/10 pt-3">
          {queued.length > 0 ? (
            <>
              <span className="panel-label shrink-0">Queued</span>
              <ScrollView axis="x" className="flex min-w-0 flex-1 items-center gap-1.5">
                {queued.map((r) => (
                  <span
                    key={r.id}
                    className="flex shrink-0 items-center gap-1 rounded-full bg-primary/10 py-1 pl-3 pr-1 text-xs text-primary"
                  >
                    {r.name}
                    <button
                      type="button"
                      onClick={() => toggleQueue(r.id)}
                      aria-label={`Remove ${r.name} from the grocery queue`}
                      className="grid h-5 w-5 place-items-center rounded-full hover:bg-primary/20"
                    >
                      <IconX size={10} />
                    </button>
                  </span>
                ))}
              </ScrollView>
            </>
          ) : (
            <span className="flex-1" />
          )}
          {focused && (
            <span className="hidden shrink-0 items-center gap-3 text-[11px] text-base-content/50 xl:flex">
              <span><Key>↑</Key><Key>↓</Key><Key>←</Key><Key>→</Key> move</span>
              <span><Key>enter</Key> open</span>
              <span><Key>Q</Key> queue</span>
              <span><Key>N</Key> new</span>
              <span><Key>/</Key> search</span>
              {queued.length > 0 && <span><Key>G</Key> groceries</span>}
            </span>
          )}
          {queued.length > 0 && (
            <>
              <button type="button" className={btnQuiet} onClick={() => void setQueue([])}>
                Clear
              </button>
              <button type="button" className={btnPrimary} onClick={() => setOpen({ kind: "grocery" })}>
                Add to grocery list
              </button>
            </>
          )}
        </div>
      )}

      {/* ── One dialog at a time ── */}
      {viewing && (
        <RecipeView
          recipe={viewing}
          queued={queue.includes(viewing.id)}
          onToggleQueue={() => toggleQueue(viewing.id)}
          onEdit={() => setOpen({ kind: "edit", id: viewing.id })}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "edit" && (open.id === null || editing) && (
        <RecipeEditor
          // Re-seed the form when a new recipe becomes a saved one.
          key={open.id ?? "new"}
          recipe={editing ?? null}
          lanUrl={query.data?.lanUrl ?? ""}
          onCreated={(id) => setOpen({ kind: "edit", id })}
          onChanged={() => void refresh()}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "grocery" && (
        <GroceryModal recipes={queued} onClose={() => setOpen(null)} onSent={() => void refresh()} />
      )}
    </div>
  );
}
