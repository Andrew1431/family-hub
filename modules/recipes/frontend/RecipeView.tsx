import { useEffect, useRef } from "react";
import { IconCheck, IconPlus, Modal } from "@hub/components";
import { formatMinutes, type Recipe } from "../types";
import { btnPrimary, btnQuiet, Flames, Key, Method, Photo, Tag } from "./bits";

/** One recipe, read-only: photo and ingredients beside the method. */
export function RecipeView({
  recipe,
  queued,
  onToggleQueue,
  onEdit,
  onClose,
}: {
  recipe: Recipe;
  queued: boolean;
  onToggleQueue: () => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const facts = [
    recipe.prepMinutes ? `Prep ${formatMinutes(recipe.prepMinutes)}` : undefined,
    recipe.cookMinutes ? `Cook ${formatMinutes(recipe.cookMinutes)}` : undefined,
    recipe.servings ? `Serves ${recipe.servings}` : undefined,
  ].filter(Boolean);

  // E edits, Q queues — unless a button or link has the keyboard.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "e") onEdit();
    else if (key === "q") onToggleQueue();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  let sourceHost: string | undefined;
  try {
    sourceHost = recipe.sourceUrl ? new URL(recipe.sourceUrl).hostname.replace(/^www\./, "") : undefined;
  } catch {
    sourceHost = undefined;
  }

  return (
    <Modal
      title={recipe.name}
      {...(facts.length ? { subtitle: facts.join(" · ") } : {})}
      onClose={onClose}
      width="min(1080px, 94vw)"
      height="85vh"
      actions={<Flames effort={recipe.effort} size={15} />}
      footer={
        <div className="flex items-center gap-2">
          <span className="hidden items-center gap-3 text-[11px] text-base-content/50 sm:flex">
            <span><Key>E</Key> edit</span>
            <span><Key>Q</Key> {queued ? "unqueue" : "queue"}</span>
          </span>
          <div className="ml-auto flex gap-2">
            <button type="button" className={btnQuiet} onClick={onEdit}>
              Edit
            </button>
            <button type="button" className={queued ? "btn btn-sm btn-outline btn-primary" : btnPrimary} onClick={onToggleQueue}>
              {queued ? <IconCheck size={14} /> : <IconPlus size={14} />}
              {queued ? "Queued for groceries" : "Queue for groceries"}
            </button>
          </div>
        </div>
      }
    >
      <div className="grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex flex-col gap-4">
          <Photo recipe={recipe} className="aspect-[4/3] w-full rounded-[var(--radius-box)]" />
          {(recipe.tags.length > 0 || sourceHost) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {recipe.tags.map((t) => (
                <Tag key={t}>{t}</Tag>
              ))}
              {sourceHost && (
                <a
                  href={recipe.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto text-xs text-primary underline underline-offset-2"
                >
                  from {sourceHost}
                </a>
              )}
            </div>
          )}
          <section>
            <h3 className="panel-label mb-2">Ingredients</h3>
            {recipe.ingredients.length === 0 ? (
              <p className="font-serif text-sm italic text-base-content/50">None listed yet.</p>
            ) : (
              <ul className="flex flex-col text-[15px] text-base-content/85">
                {recipe.ingredients.map((line, i) => (
                  <li key={i} className="border-b border-base-content/[0.07] py-1.5 last:border-0">
                    {line}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <section>
          <h3 className="panel-label mb-2">Method</h3>
          {recipe.instructions ? (
            <Method markdown={recipe.instructions} />
          ) : (
            <p className="font-serif text-sm italic text-base-content/50">No method written down yet.</p>
          )}
        </section>
      </div>
    </Modal>
  );
}
