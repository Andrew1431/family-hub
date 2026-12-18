import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CommitResponse,
  GroceryListsResponse,
  Recipe,
  RecipeInput,
  RecipesResponse,
} from "../types";

export const API = "/api/m/recipes";
const RECIPES_KEY = ["recipes", "all"] as const;

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

const send = <T,>(method: string, url: string, body?: unknown) =>
  json<T>(url, {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });

export const imageUrl = (file: string) => `${API}/image/${file}`;

type Saved = { ok: true; recipe: Recipe } | { ok: false; message: string };

export const saveRecipe = (id: string | null, input: RecipeInput) =>
  send<Saved>(id ? "PUT" : "POST", id ? `${API}/recipes/${id}` : `${API}/recipes`, input);
export const deleteRecipe = (id: string) => send<{ ok: boolean }>("DELETE", `${API}/recipes/${id}`);
export const deleteImage = (id: string) => send<{ ok: boolean }>("DELETE", `${API}/recipes/${id}/image`);
export const fetchGroceryLists = () => json<GroceryListsResponse>(`${API}/grocery-lists`);
export const sendGroceries = (listId: string, items: string[]) =>
  send<CommitResponse>("POST", `${API}/groceries`, { listId, items, clearQueue: true });

const MAX_EDGE = 1600;

/** Shrink a picked photo to a sensible size in the browser, then upload it. */
export async function uploadImage(id: string, file: File): Promise<{ ok: boolean; message?: string }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) return { ok: false, message: "Couldn't read that image." };
  return json(`${API}/recipes/${id}/image`, {
    method: "POST",
    headers: { "Content-Type": "image/jpeg" },
    body: blob,
  });
}

/**
 * The tab's data: every recipe plus the grocery queue. `watch` polls while the
 * editor is open so a photo sent from a phone shows up on its own.
 */
export function useRecipes(watch = false) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: RECIPES_KEY,
    queryFn: () => json<RecipesResponse>(`${API}/recipes`),
    refetchInterval: watch ? 2500 : false,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: RECIPES_KEY });

  /** Replace the queue, showing the change immediately. */
  const setQueue = async (ids: string[]) => {
    qc.setQueryData<RecipesResponse>(RECIPES_KEY, (prev) => (prev ? { ...prev, queue: ids } : prev));
    await send("PUT", `${API}/queue`, { ids }).catch(() => undefined);
    void refresh();
  };

  return { query, refresh, setQueue };
}
