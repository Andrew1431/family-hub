/**
 * Shared recipe shapes, imported by both backend.ts and the frontend so the
 * wire format has one source of truth.
 */

/** How much of your day a recipe eats: quick weeknight → weekend project. */
export type Effort = "fast" | "regular" | "allday";

export const EFFORTS: Effort[] = ["fast", "regular", "allday"];

export const EFFORT_LABEL: Record<Effort, string> = {
  fast: "Fast",
  regular: "Regular",
  allday: "All-day",
};

export interface Recipe {
  id: string;
  name: string;
  effort: Effort;
  /** Lowercase free-form labels ("chicken", "slow cooker") used to filter the list. */
  tags: string[];
  prepMinutes?: number;
  cookMinutes?: number;
  servings?: number;
  /** Where the recipe came from (http/https link). */
  sourceUrl?: string;
  /** One grocery line each, free text ("2 lbs chicken thighs"). */
  ingredients: string[];
  /** Method, markdown. */
  instructions: string;
  /** Photo file name, served from `/api/m/recipes/image/<image>`. */
  image?: string;
  createdAt: string;
  updatedAt: string;
}

/** The editable fields of a recipe — what create/update accept. */
export type RecipeInput = Partial<
  Pick<
    Recipe,
    "name" | "effort" | "prepMinutes" | "cookMinutes" | "servings" | "sourceUrl" | "instructions"
  >
> & {
  /** An array, or one string with commas / new lines. */
  tags?: string[] | string;
  /** An array, or one string with a line per ingredient. */
  ingredients?: string[] | string;
};

/** What GET /recipes returns: everything the tab needs in one round trip. */
export interface RecipesResponse {
  recipes: Recipe[];
  /** Ids of recipes queued for the next grocery list, in the order queued. */
  queue: string[];
  /** Hub address reachable from a phone on the same network (for photo-upload QR codes). */
  lanUrl: string;
}

/** A to-do list the groceries can go to, with what's already waiting on it. */
export interface GroceryList {
  id: string;
  title: string;
  /** Titles of tasks not yet checked off. */
  open: string[];
}

export interface GroceryListsResponse {
  ok: boolean;
  lists: GroceryList[];
  /** The list groceries went to last time, if it still exists. */
  lastListId?: string;
  message?: string;
}

/** Per-item outcome of sending groceries (mirrors todo_add_tasks results). */
export interface CommitResult {
  ok: boolean;
  title: string;
  list?: string;
  message?: string;
}

export interface CommitResponse {
  ok: boolean;
  results: CommitResult[];
  message?: string;
}

// ── Grocery merging (shared: the popup and the assistant's capability must
//    collapse duplicates identically) ─────────────────────────────────────────

/** Comparison key for a grocery line: case, spacing and a "×2" suffix don't count. */
export const normalizeGrocery = (s: string): string =>
  s
    .replace(/\s*[×x]\s*\d+\s*$/i, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

export interface MergedGrocery {
  text: string;
  /** How many of the recipes asked for this exact line. */
  count: number;
  /** Names of the recipes it came from. */
  from: string[];
}

/** Merge ingredient lines across recipes, counting exact duplicates; first spelling wins. */
export function mergeGroceries(recipes: Pick<Recipe, "name" | "ingredients">[]): MergedGrocery[] {
  const out: MergedGrocery[] = [];
  const byKey = new Map<string, MergedGrocery>();
  for (const r of recipes) {
    for (const raw of r.ingredients) {
      const text = raw.trim().replace(/\s+/g, " ");
      if (!text) continue;
      const key = normalizeGrocery(text);
      const prior = byKey.get(key);
      if (prior) {
        prior.count++;
        if (!prior.from.includes(r.name)) prior.from.push(r.name);
      } else {
        const entry = { text, count: 1, from: [r.name] };
        byKey.set(key, entry);
        out.push(entry);
      }
    }
  }
  return out;
}

/** Task title for a merged entry: "eggs" / "1 onion ×2". */
export const groceryTitle = (e: Pick<MergedGrocery, "text" | "count">): string =>
  e.count > 1 ? `${e.text} ×${e.count}` : e.text;

/** "45 min" / "1 h 20 min" — total of prep + cook, or undefined when neither is set. */
export function totalTime(r: Pick<Recipe, "prepMinutes" | "cookMinutes">): string | undefined {
  const total = (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0);
  return total > 0 ? formatMinutes(total) : undefined;
}

export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}
