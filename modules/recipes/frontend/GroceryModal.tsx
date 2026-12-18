import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IconCheck, LoadingState, Modal, TextInput } from "@hub/components";
import {
  groceryTitle,
  mergeGroceries,
  normalizeGrocery,
  type CommitResponse,
  type Recipe,
} from "../types";
import { fetchGroceryLists, sendGroceries } from "./api";
import { btnPrimary, btnQuiet, Key } from "./bits";

interface Entry {
  id: number;
  text: string;
  /** Recipes it came from (empty for something typed in by hand). */
  from: string[];
}

const isField = (el: EventTarget | null) =>
  el instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A"].includes(el.tagName);

/**
 * The grocery hand-off, built to be driven entirely from the keyboard: the
 * merged ingredients of the queued recipes as a checklist, a choice of to-do
 * list, and a flag on anything that list already has. Nothing is sent until
 * Enter (or the Add button).
 */
export function GroceryModal({
  recipes,
  onClose,
  onSent,
}: {
  recipes: Recipe[];
  onClose: () => void;
  onSent: () => void;
}) {
  const qc = useQueryClient();
  const listsQuery = useQuery({
    queryKey: ["recipes", "grocery-lists"],
    queryFn: fetchGroceryLists,
    staleTime: 0,
    gcTime: 0,
  });
  const lists = listsQuery.data?.lists ?? [];

  const [entries, setEntries] = useState<Entry[]>(() =>
    mergeGroceries(recipes).map((e, id) => ({ id, text: groceryTitle(e), from: e.from })),
  );
  // Ticks the user set by hand; everything else follows the default (on,
  // unless the chosen list already has it).
  const [overrides, setOverrides] = useState<Record<number, boolean>>({});
  const [listId, setListId] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [editing, setEditing] = useState<{ id: number; value: string } | null>(null);
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CommitResponse | null>(null);
  const extraRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<number, HTMLElement>());
  const nextId = useRef(entries.length);

  // Chosen here → used last time → the first one that sounds like groceries → the first.
  const list =
    lists.find((l) => l.id === listId) ??
    lists.find((l) => l.id === listsQuery.data?.lastListId) ??
    lists.find((l) => /grocer|shopping/i.test(l.title)) ??
    lists[0];

  const onList = useMemo(() => {
    const have = new Map((list?.open ?? []).map((t) => [normalizeGrocery(t), t]));
    return (text: string) => have.get(normalizeGrocery(text));
  }, [list]);

  const included = (e: Entry) => overrides[e.id] ?? !onList(e.text);
  const chosen = entries.filter(included);

  const toggle = (e: Entry) => setOverrides((o) => ({ ...o, [e.id]: !included(e) }));
  const toggleAll = () => {
    const on = chosen.length < entries.length;
    setOverrides(Object.fromEntries(entries.map((e) => [e.id, on])));
  };
  const move = (by: number) => setCursor((c) => Math.max(0, Math.min(entries.length - 1, c + by)));
  const cycleList = (by: number) => {
    if (lists.length < 2 || !list) return;
    const i = lists.findIndex((l) => l.id === list.id);
    setListId(lists[(i + by + lists.length) % lists.length]!.id);
  };

  const commitEdit = () => {
    if (!editing) return;
    const text = editing.value.trim().replace(/\s+/g, " ");
    if (text) setEntries((es) => es.map((e) => (e.id === editing.id ? { ...e, text } : e)));
    setEditing(null);
  };

  const addExtra = () => {
    const text = extra.trim().replace(/\s+/g, " ");
    if (!text) return;
    const id = nextId.current++;
    setEntries((es) => [...es, { id, text, from: [] }]);
    setOverrides((o) => ({ ...o, [id]: true }));
    setCursor(entries.length);
    setExtra("");
  };

  const send = async () => {
    if (busy || !list || chosen.length === 0) return;
    setBusy(true);
    try {
      const out = await sendGroceries(list.id, chosen.map((e) => e.text));
      setDone(out);
      if (out.ok) onSent();
      // The to-do widget should show the new items straight away.
      void qc.invalidateQueries();
    } catch {
      setDone({ ok: false, results: [], message: "Couldn't reach the hub — nothing was added." });
    }
    setBusy(false);
  };

  // Keep the highlighted row in view.
  useEffect(() => {
    const id = entries[cursor]?.id;
    if (id !== undefined) rowRefs.current.get(id)?.scrollIntoView({ block: "nearest" });
  }, [cursor, entries]);

  // The keyboard. Listens on the window so it works wherever focus happens to
  // be; fields and buttons keep their own keys.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (done) {
      if (e.key === "Enter" && !isField(e.target)) onClose();
      return;
    }
    if (isField(e.target) || editing) return;
    const current = entries[cursor];
    const act: Record<string, (() => void) | undefined> = {
      ArrowDown: () => move(1),
      j: () => move(1),
      ArrowUp: () => move(-1),
      k: () => move(-1),
      Home: () => setCursor(0),
      End: () => setCursor(entries.length - 1),
      " ": () => current && toggle(current),
      x: () => current && toggle(current),
      a: toggleAll,
      e: () => current && setEditing({ id: current.id, value: current.text }),
      ArrowLeft: () => cycleList(-1),
      ArrowRight: () => cycleList(1),
      "+": () => extraRef.current?.focus(),
      Enter: () => void send(),
    };
    const fn = act[e.key];
    if (!fn) return;
    e.preventDefault();
    fn();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ── After sending: what landed where ───────────────────────────────────────
  if (done) {
    const failed = done.results.filter((r) => !r.ok);
    const added = done.results.length - failed.length;
    return (
      <Modal
        title="Grocery list"
        onClose={onClose}
        footer={
          <div className="flex justify-end">
            <button type="button" className={btnPrimary} onClick={onClose} autoFocus>
              Done
            </button>
          </div>
        }
      >
        {added > 0 && (
          <p className="flex items-center gap-2 text-[15px] text-base-content/85">
            <IconCheck size={16} className="text-success" />
            Added {added} item{added === 1 ? "" : "s"} to <span className="font-semibold">{list?.title}</span>.
          </p>
        )}
        {done.message && <p className="mt-2 text-sm text-error/80">{done.message}</p>}
        {failed.length > 0 && (
          <div className="mt-3">
            <div className="panel-label mb-1">Didn't make it</div>
            <ul className="space-y-1 text-sm text-error/80">
              {failed.map((r, i) => (
                <li key={i}>
                  {r.title} — {r.message ?? "failed"}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-base-content/50">The recipes are still queued, so you can try again.</p>
          </div>
        )}
      </Modal>
    );
  }

  // ── The checklist ──────────────────────────────────────────────────────────
  return (
    <Modal
      title="Add to grocery list"
      subtitle={recipes.map((r) => r.name).join(" · ")}
      onClose={onClose}
      width="min(680px, 96vw)"
      height="min(820px, 85vh)"
      footer={
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-base-content/50">
            <span><Key>↑</Key> <Key>↓</Key> move</span>
            <span><Key>space</Key> tick</span>
            <span><Key>A</Key> all / none</span>
            <span><Key>E</Key> edit</span>
            {lists.length > 1 && <span><Key>←</Key> <Key>→</Key> list</span>}
            <span><Key>+</Key> add item</span>
            <span><Key>enter</Key> send</span>
            <span><Key>esc</Key> cancel</span>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button type="button" className={btnQuiet} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className={btnPrimary}
              onClick={() => void send()}
              disabled={busy || !list || chosen.length === 0}
            >
              {busy
                ? "Adding…"
                : `Add ${chosen.length} item${chosen.length === 1 ? "" : "s"}${list ? ` to ${list.title}` : ""}`}
            </button>
          </div>
        </div>
      }
    >
      {listsQuery.isLoading ? (
        <LoadingState />
      ) : !list ? (
        <p className="text-sm text-error/80">
          {listsQuery.data?.message ?? "There are no to-do lists to add to yet — connect one in the to-do widget's settings."}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="panel-label mr-1">List</span>
            {lists.map((l) => (
              <button
                key={l.id}
                type="button"
                aria-pressed={l.id === list.id}
                onClick={(e) => {
                  setListId(l.id);
                  e.currentTarget.blur(); // hand the keyboard back to the checklist
                }}
                className={`rounded-full border px-3 py-1 text-[13px] transition-colors ${
                  l.id === list.id
                    ? "border-primary/40 bg-primary/15 font-medium text-primary"
                    : "border-base-content/10 text-base-content/60 hover:bg-base-content/5"
                }`}
              >
                {l.title}
              </button>
            ))}
          </div>

          {entries.length === 0 ? (
            <p className="font-serif text-sm italic text-base-content/50">
              The queued recipes don't list any ingredients yet — add items below, or edit the recipes.
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5" role="listbox" aria-label="Grocery items" aria-multiselectable>
              {entries.map((e, i) => {
                const on = included(e);
                const existing = onList(e.text);
                const active = i === cursor;
                return (
                  <li
                    key={e.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(e.id, el);
                      else rowRefs.current.delete(e.id);
                    }}
                    role="option"
                    aria-selected={on}
                    onClick={() => {
                      setCursor(i);
                      if (!editing) toggle(e);
                    }}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg border px-2.5 py-2 ${
                      active ? "border-primary/40 bg-primary/10" : "border-transparent hover:bg-base-content/5"
                    }`}
                  >
                    <span
                      className={`grid h-5 w-5 shrink-0 place-items-center rounded-md border ${
                        on ? "border-primary bg-primary text-primary-content" : "border-base-content/30"
                      }`}
                      aria-hidden
                    >
                      {on && <IconCheck size={13} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      {editing?.id === e.id ? (
                        <TextInput
                          autoFocus
                          value={editing.value}
                          onChange={(ev) => setEditing({ id: e.id, value: ev.target.value })}
                          onClick={(ev) => ev.stopPropagation()}
                          onBlur={commitEdit}
                          onKeyDown={(ev) => {
                            if (ev.key === "Enter") commitEdit();
                            else if (ev.key === "Escape") setEditing(null);
                            else return;
                            ev.preventDefault();
                            ev.stopPropagation(); // don't send, don't close the popup
                          }}
                          aria-label="Edit item"
                          className="w-full"
                        />
                      ) : (
                        <div className={`truncate text-[15px] ${on ? "text-base-content/90" : "text-base-content/40 line-through"}`}>
                          {e.text}
                        </div>
                      )}
                      {existing !== undefined ? (
                        <div className="truncate text-[11px] text-warning">Already on {list.title}: “{existing}”</div>
                      ) : (
                        e.from.length > 0 && (
                          <div className="truncate text-[11px] text-base-content/40">{e.from.join(" · ")}</div>
                        )
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex gap-2">
            <TextInput
              ref={extraRef}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addExtra();
                else if (e.key === "Escape" || (e.key === "ArrowUp" && !extra)) e.currentTarget.blur();
                else return;
                e.preventDefault();
                e.stopPropagation();
              }}
              placeholder="Add something else…"
              aria-label="Add another grocery item"
              className="flex-1"
            />
            <button type="button" className={btnQuiet} onClick={addExtra} disabled={!extra.trim()}>
              Add
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
