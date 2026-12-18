import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { binary, defineBackend, html, type CapabilityAction, type JSONSchema } from "@hub/sdk";
import {
  EFFORTS,
  groceryTitle,
  mergeGroceries,
  type CommitResponse,
  type CommitResult,
  type Effort,
  type GroceryListsResponse,
  type Recipe,
  type RecipeInput,
  type RecipesResponse,
} from "./types.js";
import { uploadPage } from "./uploadPage.js";

/**
 * Recipes module — the family's saved recipes, a queue of the ones being shopped
 * for, and the handoff of their ingredients to a to-do list.
 *
 * Storage: each recipe is one value in the module's private data store
 * (`recipe:<id>`), the queue is a list of ids, photos are files in the module's
 * data folder. Nothing lives in config, so the generic /config endpoint never
 * carries recipe data.
 *
 * The grocery handoff is a cross-module call made the only way modules may talk:
 * through capabilities (`todo_list_tasks`, `todo_add_tasks`). This module knows
 * those names, never the to-do module itself.
 */

const KEY_PREFIX = "recipe:";
const IMAGE_TYPES = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;
type ImageExt = keyof typeof IMAGE_TYPES;

// ── Input cleaning ───────────────────────────────────────────────────────────

const squash = (s: string) => s.trim().replace(/\s+/g, " ");

/** A positive whole number, or undefined for anything else (blank, 0, junk). */
function wholeNumber(v: unknown): number | undefined {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function lines(v: string[] | string | undefined, split: RegExp): string[] {
  const parts = Array.isArray(v) ? v : typeof v === "string" ? v.split(split) : [];
  return parts.map((p) => squash(String(p))).filter(Boolean);
}

function cleanUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || !v.trim()) return undefined;
  try {
    const url = new URL(v.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Apply `input` over `base` (or over blank defaults for a new recipe). Only the
 * fields present in `input` change, so a partial update leaves the rest alone.
 */
function applyInput(input: RecipeInput, base?: Recipe): Recipe | { error: string } {
  const has = (k: keyof RecipeInput) => input[k] !== undefined;
  const name = has("name") ? squash(String(input.name)) : (base?.name ?? "");
  if (!name) return { error: "A recipe needs a name." };

  const now = new Date().toISOString();
  const optional = <K extends "prepMinutes" | "cookMinutes" | "servings">(k: K) => {
    const v = has(k) ? wholeNumber(input[k]) : base?.[k];
    return v !== undefined ? { [k]: v } : {};
  };
  const sourceUrl = has("sourceUrl") ? cleanUrl(input.sourceUrl) : base?.sourceUrl;

  return {
    id: base?.id ?? randomUUID(),
    name,
    effort: has("effort") && EFFORTS.includes(input.effort as Effort) ? (input.effort as Effort) : (base?.effort ?? "regular"),
    tags: has("tags") ? [...new Set(lines(input.tags, /[,\n]/).map((t) => t.toLowerCase()))] : (base?.tags ?? []),
    ...optional("prepMinutes"),
    ...optional("cookMinutes"),
    ...optional("servings"),
    ...(sourceUrl ? { sourceUrl } : {}),
    ingredients: has("ingredients") ? lines(input.ingredients, /\n/) : (base?.ingredients ?? []),
    instructions: has("instructions") ? String(input.instructions).trim() : (base?.instructions ?? ""),
    ...(base?.image ? { image: base.image } : {}),
    createdAt: base?.createdAt ?? now,
    updatedAt: now,
  };
}

/** Identify an upload by its leading bytes — never trust the declared type. */
function sniffImage(bytes: Uint8Array): ImageExt | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  return undefined;
}

/** First non-loopback IPv4 address — how a phone on the Wi-Fi reaches this machine. */
function lanAddress(): string | undefined {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return undefined;
}

// ── JSON Schema shared by the assistant-facing tools ─────────────────────────

const RECIPE_FIELDS: Record<string, JSONSchema> = {
  name: { type: "string", description: "The recipe's name, e.g. 'Slow-cooker chili'." },
  effort: {
    type: "string",
    enum: EFFORTS,
    description: "How much of the day it takes: fast (quick weeknight), regular, or allday (a project).",
  },
  tags: {
    type: "array",
    items: { type: "string" },
    description: "Short labels to filter by, e.g. ['chicken', 'slow cooker', 'kid-friendly'].",
  },
  prepMinutes: { type: "number", description: "Hands-on prep time in minutes." },
  cookMinutes: { type: "number", description: "Cooking time in minutes." },
  servings: { type: "number", description: "How many people it serves." },
  sourceUrl: { type: "string", description: "Link to where the recipe came from, if any." },
  ingredients: {
    type: "array",
    items: { type: "string" },
    description:
      "One shopping line per ingredient, quantity first, e.g. '2 lbs chicken thighs'. These become grocery-list items.",
  },
  instructions: { type: "string", description: "The method, as markdown (numbered steps work well)." },
};

export default defineBackend((ctx) => {
  const imageDir = join(ctx.dataDir, "images");

  // ── Storage ────────────────────────────────────────────────────────────────
  const allRecipes = async (): Promise<Recipe[]> =>
    Object.entries(await ctx.store.all<Recipe>())
      .filter(([k]) => k.startsWith(KEY_PREFIX))
      .map(([, v]) => v)
      .sort((a, b) => a.name.localeCompare(b.name));
  const getRecipe = (id: string) => ctx.store.get<Recipe>(KEY_PREFIX + id);
  const putRecipe = (r: Recipe) => ctx.store.set(KEY_PREFIX + r.id, r);

  const getQueue = async () => (await ctx.store.get<string[]>("queue")) ?? [];
  const setQueue = (ids: string[]) => ctx.store.set("queue", [...new Set(ids)]);

  const removeImage = async (file: string | undefined) => {
    if (file) await unlink(join(imageDir, file)).catch(() => undefined);
  };

  async function createRecipe(input: RecipeInput) {
    const recipe = applyInput(input);
    if ("error" in recipe) return { ok: false as const, message: recipe.error };
    await putRecipe(recipe);
    return { ok: true as const, recipe };
  }

  async function updateRecipe(id: string, input: RecipeInput) {
    const base = await getRecipe(id);
    if (!base) return { ok: false as const, message: "That recipe no longer exists." };
    const recipe = applyInput(input, base);
    if ("error" in recipe) return { ok: false as const, message: recipe.error };
    await putRecipe(recipe);
    return { ok: true as const, recipe };
  }

  async function deleteRecipe(id: string) {
    const recipe = await getRecipe(id);
    if (!recipe) return { ok: false as const, message: "That recipe no longer exists." };
    await ctx.store.delete(KEY_PREFIX + id);
    await removeImage(recipe.image);
    await setQueue((await getQueue()).filter((q) => q !== id));
    return { ok: true as const };
  }

  /** Find by id, exact name, then a unique partial name (for the assistant). */
  async function findRecipe(ref: string | undefined): Promise<Recipe | undefined> {
    const needle = squash(ref ?? "").toLowerCase();
    if (!needle) return undefined;
    const recipes = await allRecipes();
    const exact = recipes.find((r) => r.id === ref || r.name.toLowerCase() === needle);
    if (exact) return exact;
    const partial = recipes.filter((r) => r.name.toLowerCase().includes(needle));
    return partial.length === 1 ? partial[0] : undefined;
  }

  // ── The to-do handoff ──────────────────────────────────────────────────────
  const TODO_DOWN = "Couldn't reach the to-do lists — is the to-do module connected to Google?";

  async function groceryLists(): Promise<GroceryListsResponse> {
    try {
      const lists = (await ctx.capabilities.invoke("todo_list_tasks", {})) as {
        id: string;
        title: string;
        tasks?: { title: string; status?: string }[];
      }[];
      const last = await ctx.store.get<string>("lastListId");
      return {
        ok: true,
        lists: lists.map((l) => ({
          id: l.id,
          title: l.title,
          open: (l.tasks ?? []).filter((t) => t.status !== "completed").map((t) => t.title),
        })),
        ...(last && lists.some((l) => l.id === last) ? { lastListId: last } : {}),
      };
    } catch (err) {
      ctx.log.warn(`listing to-do lists failed: ${String(err)}`);
      return { ok: false, lists: [], message: TODO_DOWN };
    }
  }

  async function sendGroceries(
    titles: string[],
    target: { listId?: string; listName?: string },
  ): Promise<CommitResponse> {
    const items = titles.map(squash).filter(Boolean);
    if (items.length === 0) return { ok: false, results: [], message: "Nothing to add." };
    try {
      const out = (await ctx.capabilities.invoke("todo_add_tasks", {
        tasks: items.map((title) => ({ title, ...target })),
      })) as { ok: boolean; results?: CommitResult[] };
      if (target.listId) await ctx.store.set("lastListId", target.listId);
      return { ok: out.ok, results: out.results ?? [] };
    } catch (err) {
      ctx.log.warn(`grocery handoff failed: ${String(err)}`);
      return { ok: false, results: [], message: TODO_DOWN };
    }
  }

  // ── Panel routes ───────────────────────────────────────────────────────────

  ctx.route("GET", "/recipes", async (): Promise<RecipesResponse> => {
    const recipes = await allRecipes();
    const known = new Set(recipes.map((r) => r.id));
    const configured = squash((await ctx.config.get<string>("publicUrl")) ?? "").replace(/\/+$/, "");
    return {
      recipes,
      queue: (await getQueue()).filter((id) => known.has(id)),
      lanUrl: configured || `http://${lanAddress() ?? "localhost"}:${process.env.PORT ?? 4000}`,
    };
  });

  ctx.route("POST", "/recipes", ({ body }) => createRecipe((body ?? {}) as RecipeInput));
  ctx.route("PUT", "/recipes/:id", ({ params, body }) => updateRecipe(params.id ?? "", (body ?? {}) as RecipeInput));
  ctx.route("DELETE", "/recipes/:id", ({ params }) => deleteRecipe(params.id ?? ""));

  ctx.route("PUT", "/queue", async ({ body }) => {
    const ids = (body as { ids?: unknown } | undefined)?.ids;
    await setQueue(Array.isArray(ids) ? ids.filter((i): i is string => typeof i === "string") : []);
    return { ok: true, queue: await getQueue() };
  });

  // Photos. The body arrives as raw bytes (core parses image/* uploads that way).
  ctx.route("POST", "/recipes/:id/image", async ({ params, body }) => {
    const recipe = await getRecipe(params.id ?? "");
    if (!recipe) return { ok: false, message: "That recipe no longer exists." };
    const ext = body instanceof Uint8Array ? sniffImage(body) : undefined;
    if (!ext) return { ok: false, message: "That file isn't a JPEG, PNG or WebP image." };
    // A fresh name per upload, so browsers can cache each photo forever.
    const file = `${recipe.id}-${Date.now()}.${ext}`;
    await mkdir(imageDir, { recursive: true });
    await writeFile(join(imageDir, file), body as Uint8Array);
    await removeImage(recipe.image);
    await putRecipe({ ...recipe, image: file, updatedAt: new Date().toISOString() });
    return { ok: true, image: file };
  });

  ctx.route("DELETE", "/recipes/:id/image", async ({ params }) => {
    const recipe = await getRecipe(params.id ?? "");
    if (!recipe) return { ok: false, message: "That recipe no longer exists." };
    await removeImage(recipe.image);
    const { image: _gone, ...rest } = recipe;
    await putRecipe({ ...rest, updatedAt: new Date().toISOString() });
    return { ok: true };
  });

  ctx.route("GET", "/image/:file", async ({ params }) => {
    const match = /^[\w-]+\.(jpg|png|webp)$/.exec(params.file ?? "");
    if (!match) return html("Not found", 404);
    try {
      const bytes = await readFile(join(imageDir, match[0]));
      return binary(bytes, IMAGE_TYPES[match[1] as ImageExt], 200, {
        "cache-control": "public, max-age=31536000, immutable",
      });
    } catch {
      return html("Not found", 404);
    }
  });

  // The page a phone lands on after scanning a recipe's QR code.
  ctx.route("GET", "/upload/:id", async ({ params }) => {
    const recipe = await getRecipe(params.id ?? "");
    return html(uploadPage(recipe), recipe ? 200 : 404);
  });

  ctx.route("GET", "/grocery-lists", () => groceryLists());

  // Send the chosen items to a list; a clean run empties the queue.
  ctx.route("POST", "/groceries", async ({ body }) => {
    const b = (body ?? {}) as { items?: unknown; listId?: string; clearQueue?: boolean };
    const items = Array.isArray(b.items) ? b.items.filter((i): i is string => typeof i === "string") : [];
    const out = await sendGroceries(items, b.listId ? { listId: b.listId } : {});
    if (out.ok && b.clearQueue) await setQueue([]);
    return out;
  });

  // ── Assistant: ambient context + tools ─────────────────────────────────────

  ctx.capabilities.registerContext(async () => {
    const recipes = await allRecipes();
    const names = recipes.slice(0, 60).map((r) => r.name).join("; ");
    return (
      `The family keeps saved recipes on the hub (${recipes.length} so far${names ? `: ${names}` : ""}). ` +
      "Whenever you write out a recipe for them in chat, also call recipes_offer_save for it so they get a one-tap button to keep it."
    );
  });

  ctx.capabilities.register<{ query?: string; tag?: string }, unknown>({
    name: "recipes_list",
    description:
      "List the family's saved recipes (id, name, tags, effort, times), optionally filtered by words in the name or by a tag. Use recipes_get for the ingredients and method of one.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for in the recipe name or tags." },
        tag: { type: "string", description: "Only recipes carrying this tag." },
      },
    },
    annotations: { readOnly: true },
    handler: async ({ query, tag }) => {
      const words = squash(query ?? "").toLowerCase().split(" ").filter(Boolean);
      const wanted = squash(tag ?? "").toLowerCase();
      const queue = new Set(await getQueue());
      return (await allRecipes())
        .filter((r) => !wanted || r.tags.includes(wanted))
        .filter((r) => words.every((w) => `${r.name} ${r.tags.join(" ")}`.toLowerCase().includes(w)))
        .map(({ id, name, tags, effort, prepMinutes, cookMinutes, servings }) => ({
          id,
          name,
          tags,
          effort,
          ...(prepMinutes ? { prepMinutes } : {}),
          ...(cookMinutes ? { cookMinutes } : {}),
          ...(servings ? { servings } : {}),
          queuedForGroceries: queue.has(id),
        }));
    },
  });

  ctx.capabilities.register<{ recipe: string }, unknown>({
    name: "recipes_get",
    description: "Read one saved recipe in full — ingredients, method, times — by its id or name.",
    inputSchema: {
      type: "object",
      properties: { recipe: { type: "string", description: "The recipe's id or name." } },
      required: ["recipe"],
    },
    annotations: { readOnly: true },
    handler: async ({ recipe }) =>
      (await findRecipe(recipe)) ?? { error: "No single saved recipe matches that — call recipes_list to see them." },
  });

  ctx.capabilities.register<RecipeInput, unknown>({
    name: "recipes_offer_save",
    description:
      "Show the family an 'Add to Saved Recipes' button under your reply for a recipe you are giving them in chat. " +
      "Call it once per recipe every time you write out a recipe (an idea, a suggestion, an adaptation), passing the " +
      "same recipe in structured form. The button is only an extra: the family reads the recipe in your reply, so " +
      "you must still write the full recipe (ingredients and steps) out in your message. This saves nothing by " +
      "itself — the family decides by tapping the button. Don't call it for recipes that are already saved.",
    inputSchema: { type: "object", properties: RECIPE_FIELDS, required: ["name", "ingredients", "instructions"] },
    annotations: { readOnly: true },
    handler: (input) => {
      const draft = applyInput(input);
      if ("error" in draft) return { ok: false, message: draft.error };
      const { id: _id, createdAt: _c, updatedAt: _u, ...fields } = draft;
      const action: CapabilityAction = {
        label: "Add to Saved Recipes",
        detail: draft.name,
        doneLabel: "Saved to recipes",
        capability: "recipes_add",
        input: fields,
      };
      return {
        ok: true,
        note: "Button added. Now write the full recipe out in your reply — the button does not show it.",
        uiActions: [action],
      };
    },
  });

  ctx.capabilities.register<RecipeInput, unknown>({
    name: "recipes_add",
    description:
      "Save a new recipe to the family's collection straight away. Use only when they explicitly ask you to save or add one; " +
      "when you are merely suggesting a recipe, use recipes_offer_save instead so they can choose.",
    inputSchema: { type: "object", properties: RECIPE_FIELDS, required: ["name"] },
    handler: async (input) => {
      const out = await createRecipe(input);
      return out.ok ? { ok: true, id: out.recipe.id, name: out.recipe.name } : out;
    },
  });

  ctx.capabilities.register<RecipeInput & { recipe: string }, unknown>({
    name: "recipes_update",
    description:
      "Change a saved recipe. Pass the recipe's id or name plus only the fields to change; lists (tags, ingredients) are replaced whole, so send the complete new list.",
    inputSchema: {
      type: "object",
      properties: { recipe: { type: "string", description: "The id or current name of the recipe to change." }, ...RECIPE_FIELDS },
      required: ["recipe"],
    },
    handler: async ({ recipe, ...fields }) => {
      const target = await findRecipe(recipe);
      if (!target) return { ok: false, message: "No single saved recipe matches that — call recipes_list to see them." };
      const out = await updateRecipe(target.id, fields);
      return out.ok ? { ok: true, id: out.recipe.id, name: out.recipe.name } : out;
    },
  });

  ctx.capabilities.register<{ recipe: string }, unknown>({
    name: "recipes_delete",
    description: "Permanently delete a saved recipe (and its photo) by id or name. Only when the family clearly asks.",
    inputSchema: {
      type: "object",
      properties: { recipe: { type: "string", description: "The id or name of the recipe to delete." } },
      required: ["recipe"],
    },
    annotations: { requiresConfirmation: true },
    handler: async ({ recipe }) => {
      const target = await findRecipe(recipe);
      if (!target) return { ok: false, message: "No single saved recipe matches that — call recipes_list to see them." };
      const out = await deleteRecipe(target.id);
      return out.ok ? { ok: true, deleted: target.name } : out;
    },
  });

  ctx.capabilities.register<{ recipes: string[]; listName?: string }, unknown>({
    name: "recipes_add_to_groceries",
    description:
      "Put the ingredients of one or more saved recipes on a to-do list as groceries (identical lines across recipes are merged, e.g. '1 onion ×2'). " +
      "Name the list if the family did; otherwise it goes to the list groceries went to last time.",
    inputSchema: {
      type: "object",
      properties: {
        recipes: { type: "array", items: { type: "string" }, description: "Ids or names of the saved recipes." },
        listName: { type: "string", description: "Optional to-do list name, e.g. 'Groceries'." },
      },
      required: ["recipes"],
    },
    handler: async ({ recipes, listName }) => {
      const found: Recipe[] = [];
      const missing: string[] = [];
      for (const ref of Array.isArray(recipes) ? recipes : []) {
        const r = await findRecipe(ref);
        if (r) found.push(r);
        else missing.push(ref);
      }
      if (found.length === 0) return { ok: false, message: "None of those match a saved recipe.", missing };
      const lastListId = await ctx.store.get<string>("lastListId");
      const target = listName ? { listName } : lastListId ? { listId: lastListId } : { listName: "Groceries" };
      const out = await sendGroceries(mergeGroceries(found).map(groceryTitle), target);
      return { ...out, recipes: found.map((r) => r.name), ...(missing.length ? { missing } : {}) };
    },
  });

  ctx.log.info("recipes ready");
});
