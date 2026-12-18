import { randomUUID } from "node:crypto";
import type { CapabilityAction, KVStore } from "@hub/sdk";

/**
 * Persisted chat history for the assistant. Each conversation is one JSON value
 * in the module's private data store (`chat:<id>`). Only the visible text turns
 * are kept — tool calls are re-derivable and would just bloat the history.
 */
/** A one-tap follow-up offered under a reply (see `CapabilityAction`). */
export interface StoredAction extends CapabilityAction {
  id: string;
  /** ISO timestamp of when it was tapped; absent while still on offer. */
  doneAt?: string;
}

export interface StoredMessage {
  role: "user" | "assistant";
  content: string;
  /** ISO timestamp. */
  at: string;
  /** Buttons shown under an assistant reply. */
  actions?: StoredAction[];
}

export interface StoredChat {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: StoredMessage[];
}

/** What the sidebar (and the model's "recent chats" index) needs — no bodies. */
export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  /** Start of the latest assistant reply. */
  preview: string;
}

export interface ChatSearchHit {
  id: string;
  title: string;
  updatedAt: string;
  /** Matching excerpts, most relevant first. */
  excerpts: { role: "user" | "assistant"; at: string; text: string }[];
}

const KEY_PREFIX = "chat:";
/** Oldest conversations beyond this are pruned when a new one starts. */
const MAX_CHATS = 300;
const TITLE_MAX = 60;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function summarize(c: StoredChat): ChatSummary {
  const lastReply = [...c.messages].reverse().find((m) => m.role === "assistant");
  return {
    id: c.id,
    title: c.title,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    messageCount: c.messages.length,
    // Plain text for the sidebar — drop markdown emphasis/heading/code marks.
    preview: clip(squash((lastReply?.content ?? "").replace(/[*_`#>]+/g, "")), 120),
  };
}

/** A window of `text` centred on `index`, trimmed to roughly `radius` chars a side. */
function excerptAround(text: string, index: number, radius = 140): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

export function makeChatStore(store: KVStore) {
  const loadAll = async (): Promise<StoredChat[]> => {
    const all = await store.all<StoredChat>();
    return Object.entries(all)
      .filter(([k]) => k.startsWith(KEY_PREFIX))
      .map(([, v]) => v)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  };

  return {
    async list(): Promise<ChatSummary[]> {
      return (await loadAll()).map(summarize);
    },

    get(id: string): Promise<StoredChat | undefined> {
      return store.get<StoredChat>(KEY_PREFIX + id);
    },

    /** Start a conversation, titled from its opening message. */
    async create(firstMessage: string): Promise<StoredChat> {
      const existing = await loadAll();
      for (const old of existing.slice(MAX_CHATS - 1)) await store.delete(KEY_PREFIX + old.id);
      const now = new Date().toISOString();
      return {
        id: randomUUID(),
        title: clip(squash(firstMessage), TITLE_MAX) || "New chat",
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
    },

    /** Append a turn and persist. Mutates and returns `chat`. */
    async append(
      chat: StoredChat,
      role: StoredMessage["role"],
      content: string,
      actions: CapabilityAction[] = [],
    ): Promise<StoredChat> {
      const at = new Date().toISOString();
      chat.messages.push({
        role,
        content,
        at,
        ...(actions.length > 0 ? { actions: actions.map((a) => ({ ...a, id: randomUUID() })) } : {}),
      });
      chat.updatedAt = at;
      await store.set(KEY_PREFIX + chat.id, chat);
      return chat;
    },

    /** Persist in-place changes to a loaded chat (e.g. an action marked done). */
    async save(chat: StoredChat): Promise<void> {
      await store.set(KEY_PREFIX + chat.id, chat);
    },

    async remove(id: string): Promise<void> {
      await store.delete(KEY_PREFIX + id);
    },

    /**
     * Keyword search over every stored conversation. Chats are ranked by how
     * many distinct query words they contain (then recency). An empty query
     * just returns the most recent chats.
     */
    async search(query: string, limit: number, excludeId?: string): Promise<ChatSearchHit[]> {
      const chats = (await loadAll()).filter((c) => c.id !== excludeId);
      const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
      if (terms.length === 0) {
        return chats.slice(0, limit).map((c) => ({
          id: c.id,
          title: c.title,
          updatedAt: c.updatedAt,
          excerpts: [],
        }));
      }

      const scored: { hit: ChatSearchHit; score: number }[] = [];
      for (const c of chats) {
        const matched = new Set<string>();
        const excerpts: { role: StoredMessage["role"]; at: string; text: string; n: number }[] = [];
        if (terms.some((t) => c.title.toLowerCase().includes(t))) {
          for (const t of terms) if (c.title.toLowerCase().includes(t)) matched.add(t);
        }
        for (const m of c.messages) {
          const lower = m.content.toLowerCase();
          const found = terms.filter((t) => lower.includes(t));
          if (found.length === 0) continue;
          for (const t of found) matched.add(t);
          const first = Math.min(...found.map((t) => lower.indexOf(t)));
          excerpts.push({ role: m.role, at: m.at, text: excerptAround(squash(m.content), first), n: found.length });
        }
        if (matched.size === 0) continue;
        excerpts.sort((a, b) => b.n - a.n);
        scored.push({
          score: matched.size,
          hit: {
            id: c.id,
            title: c.title,
            updatedAt: c.updatedAt,
            excerpts: excerpts.slice(0, 3).map(({ role, at, text }) => ({ role, at, text })),
          },
        });
      }
      // Stable sort: `chats` is already newest-first, so ties stay recency-ordered.
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, limit).map((s) => s.hit);
    },
  };
}

export type ChatStore = ReturnType<typeof makeChatStore>;
