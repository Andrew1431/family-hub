import { useEffect, useRef, useState } from "react";
import { Field, FormFooter, Modal, Segmented, TextArea, TextInput } from "@hub/components";
import { EFFORTS, EFFORT_LABEL, type Effort, type Recipe } from "../types";
import { API, deleteImage, deleteRecipe, saveRecipe, uploadImage } from "./api";
import { btnQuiet, Photo } from "./bits";
import { Qr } from "./Qr";

const EFFORT_OPTIONS = EFFORTS.map((value) => ({ value, label: EFFORT_LABEL[value] }));

/**
 * Create or edit a recipe. `recipe` is the live copy from the list (so a photo
 * sent from a phone appears while this is open); the text fields are a local
 * draft seeded from it once.
 */
export function RecipeEditor({
  recipe,
  lanUrl,
  onCreated,
  onChanged,
  onClose,
}: {
  /** The recipe being edited, or `null` for a new one. */
  recipe: Recipe | null;
  lanUrl: string;
  /** A new recipe was saved but the editor stays open (to add a photo). */
  onCreated: (id: string) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(recipe?.name ?? "");
  const [effort, setEffort] = useState<Effort>(recipe?.effort ?? "regular");
  const [prep, setPrep] = useState(recipe?.prepMinutes ? String(recipe.prepMinutes) : "");
  const [cook, setCook] = useState(recipe?.cookMinutes ? String(recipe.cookMinutes) : "");
  const [servings, setServings] = useState(recipe?.servings ? String(recipe.servings) : "");
  const [tags, setTags] = useState((recipe?.tags ?? []).join(", "));
  const [sourceUrl, setSourceUrl] = useState(recipe?.sourceUrl ?? "");
  const [ingredients, setIngredients] = useState((recipe?.ingredients ?? []).join("\n"));
  const [instructions, setInstructions] = useState(recipe?.instructions ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function save(andStay = false) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await saveRecipe(recipe?.id ?? null, {
        name,
        effort,
        // Blank clears the value (0 is treated as "not set" by the hub).
        prepMinutes: Number(prep) || 0,
        cookMinutes: Number(cook) || 0,
        servings: Number(servings) || 0,
        tags,
        sourceUrl,
        ingredients,
        instructions,
      });
      if (!out.ok) throw new Error(out.message);
      onChanged();
      if (andStay) onCreated(out.recipe.id);
      else onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the recipe.");
    }
    setBusy(false);
  }

  async function remove() {
    if (!recipe) return;
    setBusy(true);
    await deleteRecipe(recipe.id).catch(() => undefined);
    onChanged();
    onClose();
  }

  async function pickPhoto(file: File | undefined) {
    if (!recipe || !file) return;
    setBusy(true);
    setError(null);
    try {
      const out = await uploadImage(recipe.id, file);
      if (!out.ok) throw new Error(out.message ?? "Couldn't save that photo.");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that photo.");
    }
    setBusy(false);
  }

  // Ctrl/⌘+Enter saves from anywhere in the form.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const uploadUrl = recipe ? `${lanUrl}${API}/upload/${recipe.id}` : "";

  return (
    <Modal
      title={recipe ? `Edit ${recipe.name}` : "New recipe"}
      onClose={onClose}
      width="min(1080px, 94vw)"
      height="85vh"
      footer={
        <FormFooter
          onCancel={onClose}
          onSave={() => void save()}
          saving={busy}
          disabled={!name.trim()}
          saveLabel={recipe ? "Save" : "Save recipe"}
          start={
            recipe &&
            (confirmDelete ? (
              <button type="button" className="btn btn-sm btn-error" onClick={() => void remove()} onBlur={() => setConfirmDelete(false)} autoFocus>
                Really delete?
              </button>
            ) : (
              <button type="button" className="btn btn-sm btn-ghost text-error/80" onClick={() => setConfirmDelete(true)}>
                Delete
              </button>
            ))
          }
        />
      }
    >
      <div className="grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex flex-col gap-4">
          <Field label="Name">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} autoFocus={!recipe} placeholder="Slow-cooker chili" className="w-full" />
          </Field>

          <div className="flex flex-col gap-1">
            <span className="panel-label">Effort</span>
            <Segmented value={effort} options={EFFORT_OPTIONS} onChange={setEffort} />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Field label="Prep (min)">
              <TextInput type="number" min={0} inputMode="numeric" value={prep} onChange={(e) => setPrep(e.target.value)} className="w-full" />
            </Field>
            <Field label="Cook (min)">
              <TextInput type="number" min={0} inputMode="numeric" value={cook} onChange={(e) => setCook(e.target.value)} className="w-full" />
            </Field>
            <Field label="Serves">
              <TextInput type="number" min={0} inputMode="numeric" value={servings} onChange={(e) => setServings(e.target.value)} className="w-full" />
            </Field>
          </div>

          <Field label="Tags (comma-separated)">
            <TextInput value={tags} onChange={(e) => setTags(e.target.value)} placeholder="chicken, slow cooker, kid-friendly" className="w-full" />
          </Field>

          <Field label="Source link">
            <TextInput type="url" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" className="w-full" />
          </Field>

          <div className="flex flex-col gap-2">
            <span className="panel-label">Photo</span>
            {recipe ? (
              <div className="flex gap-4">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Photo recipe={recipe} className="aspect-[4/3] w-full rounded-[var(--radius-box)]" />
                  <div className="flex gap-2">
                    <button type="button" className={btnQuiet} onClick={() => fileRef.current?.click()} disabled={busy}>
                      {recipe.image ? "Replace…" : "Choose a file…"}
                    </button>
                    {recipe.image && (
                      <button
                        type="button"
                        className={btnQuiet}
                        disabled={busy}
                        onClick={() => void deleteImage(recipe.id).then(onChanged)}
                      >
                        Remove
                      </button>
                    )}
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        void pickPhoto(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </div>
                </div>
                <div className="flex w-[148px] shrink-0 flex-col gap-2">
                  <Qr value={uploadUrl} />
                  <p className="text-[11px] leading-snug text-base-content/55">
                    Scan with a phone on the home Wi-Fi to take or pick a photo. It appears here by itself.
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3 rounded-[var(--radius-box)] border border-dashed border-base-content/15 p-3">
                <p className="flex-1 text-xs text-base-content/55">
                  A photo can be added once the recipe is saved — from this screen or from your phone.
                </p>
                <button type="button" className={btnQuiet} onClick={() => void save(true)} disabled={busy || !name.trim()}>
                  Save &amp; add photo
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <Field label="Ingredients (one per line — these become grocery items)">
            <TextArea
              value={ingredients}
              onChange={(e) => setIngredients(e.target.value)}
              rows={9}
              placeholder={"2 lbs chicken thighs\n1 onion\n2 cans diced tomatoes"}
              className="w-full font-sans leading-relaxed"
            />
          </Field>
          <Field label="Method (markdown)" className="flex-1">
            <TextArea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              rows={14}
              placeholder={"1. Brown the chicken…\n2. Add the onion…"}
              className="w-full flex-1 font-sans leading-relaxed"
            />
          </Field>
          {error && <p className="text-sm text-error/80">{error}</p>}
        </div>
      </div>
    </Modal>
  );
}
