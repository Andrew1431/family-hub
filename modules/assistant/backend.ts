import Anthropic from "@anthropic-ai/sdk";
import { AsyncLocalStorage } from "node:async_hooks";
import { defineBackend, type CapabilityAction } from "@hub/sdk";
import { makeChatStore, type ChatSummary } from "./chats.js";

const SYSTEM_BASE = `You are a warm, friendly family assistant living on a smart-mirror dashboard in the family's home. Your tools (schedule, to-dos, weather, etc.) are what make you especially useful here, but you're a good companion too — happy to chat, answer a general question, settle a debate, suggest a recipe, or share a quick fact when asked. Be relaxed and personable, not narrowly task-bound.

When the home's own data is involved, lean on your tools rather than guessing:
- To answer a question about the schedule, to-dos, or weather, call the relevant read-only tool first — never invent those details.
- To change something, call the matching tool, then confirm cheerfully in one sentence.
- For general questions that no tool covers, just answer them helpfully from your own knowledge — no need to apologize or insist you only handle dashboard tasks. Only flag a limitation if you genuinely can't help (e.g. something needing live data you have no tool for).

Keep replies short, friendly, and glanceable — this is a wall display, not a chat app. Respond only with your final answer; do not narrate your reasoning or describe which tools you're using.`;

/**
 * The full tool schemas are already sent in the `tools` array; this just gives
 * the model a quick at-a-glance index of what's wired up right now, built from
 * the live registry so it never goes stale as modules are added or removed.
 */
function buildSystem(
  caps: { name: string; description: string }[],
  context: { source: string; text: string }[],
  pastChats: ChatSummary[],
): string {
  const parts = [SYSTEM_BASE];
  if (caps.length === 0) {
    parts.push(
      "You have no dashboard tools wired up right now, so you can't read or change the home's schedule, to-dos, or weather — but you can still chat and answer general questions. If they ask for live home data, let them know that part isn't connected yet.",
    );
  } else {
    parts.push(`Tools available right now:\n${caps.map((c) => `- ${c.name}: ${c.description}`).join("\n")}`);
  }
  // Ambient context contributed live by modules (e.g. which to-do lists exist,
  // the home location) so the model needn't spend a tool call to learn it.
  if (context.length > 0) {
    parts.push(`Current context:\n${context.map((c) => `- ${c.text}`).join("\n")}`);
  }
  // A short index of earlier conversations, so "like we talked about yesterday"
  // can be resolved; the bodies are fetched on demand via the chat-history tools.
  if (pastChats.length > 0) {
    parts.push(
      `Conversations are saved. Earlier chats with this family, newest first (search them with ${SEARCH_TOOL}, read one in full with ${READ_TOOL} whenever they refer to something discussed before or an earlier chat would help):\n` +
        pastChats.map((c) => `- ${formatWhen(c.updatedAt)} — "${c.title}" (id ${c.id})`).join("\n"),
    );
  }
  return parts.join("\n\n");
}

// A small model at low effort is plenty for glanceable family-hub replies. Both
// are overridable via ctx.config ("model" / "effort") — the chat's model picker
// writes "model". What each model accepts (effort levels, thinking off) is read
// from the live Models API rather than hard-coded, so new models just work.
const DEFAULT_MODEL = "claude-haiku-4-5";
const DEFAULT_EFFORT = "low";
const MAX_TOOL_TURNS = 8;
const MODELS_TTL_MS = 60 * 60 * 1000;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

/** One entry of the model picker, distilled from the Models API. */
interface ModelOption {
  id: string;
  name: string;
  /** Effort levels the model accepts (empty = no effort control). */
  efforts: Effort[];
  /** Whether `thinking: {type: "disabled"}` is accepted. */
  canDisableThinking: boolean;
  deprecated: boolean;
}

/**
 * Pull the `uiActions` a capability offered out of its result: the buttons go
 * to the family, and the model sees the rest plus a note that they're showing.
 */
function splitActions(out: unknown): { visible: unknown; actions: CapabilityAction[] } {
  if (typeof out !== "object" || out === null || !Array.isArray((out as { uiActions?: unknown }).uiActions)) {
    return { visible: out, actions: [] };
  }
  const { uiActions, ...rest } = out as { uiActions: unknown[] } & Record<string, unknown>;
  const actions = uiActions.filter(
    (a): a is CapabilityAction =>
      typeof a === "object" &&
      a !== null &&
      typeof (a as CapabilityAction).label === "string" &&
      typeof (a as CapabilityAction).capability === "string" &&
      typeof (a as CapabilityAction).input === "object" &&
      (a as CapabilityAction).input !== null,
  );
  return {
    visible:
      actions.length > 0
        ? { ...rest, shownToFamily: actions.map((a) => `Button under your reply: "${a.label}"`) }
        : rest,
    actions,
  };
}

/** A configured alias ("claude-haiku-4-5") also matches its dated id. */
const sameModel = (configured: string, id: string) =>
  id === configured || id.startsWith(`${configured}-`);

const SEARCH_TOOL = "assistant_search_chats";
const READ_TOOL = "assistant_read_chat";
/** How many earlier chats are indexed in the system prompt. */
const RECENT_IN_PROMPT = 8;
/** Only the tail of a very long conversation is replayed to the model. */
const MAX_HISTORY_TURNS = 40;

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default defineBackend((ctx) => {
  const getApiKey = async () =>
    (await ctx.secrets.get<string>("apiKey")) ?? process.env.ANTHROPIC_API_KEY;

  // ── models ─────────────────────────────────────────────────────────────────
  let modelCache: { at: number; models: ModelOption[] } | undefined;
  /** Every model this API key can use, newest first (cached for an hour). */
  const listModels = async (apiKey: string): Promise<ModelOption[]> => {
    if (modelCache && Date.now() - modelCache.at < MODELS_TTL_MS) return modelCache.models;
    const models: ModelOption[] = [];
    for await (const m of new Anthropic({ apiKey }).models.list()) {
      if (m.lifecycle === "retired") continue;
      const effort = m.capabilities?.effort;
      models.push({
        id: m.id,
        name: m.display_name,
        efforts: effort?.supported ? EFFORTS.filter((l) => effort[l]?.supported) : [],
        canDisableThinking: m.capabilities?.thinking.types.disabled.supported ?? true,
        deprecated: m.lifecycle === "deprecated",
      });
    }
    modelCache = { at: Date.now(), models };
    return models;
  };

  // The picker's data: what's selected and what could be. Choosing one is just
  // a PUT to the generic /config endpoint ({ model }).
  ctx.route("GET", "/models", async () => {
    const current = (await ctx.config.get<string>("model")) ?? DEFAULT_MODEL;
    const apiKey = await getApiKey();
    if (!apiKey) return { current, models: [], error: "no_api_key" };
    try {
      const models = await listModels(apiKey);
      // Report the selection as a list id so the picker can match it directly.
      return { current: models.find((m) => sameModel(current, m.id))?.id ?? current, models };
    } catch (err) {
      ctx.log.warn("model list failed", err);
      return { current, models: [], error: "unavailable" };
    }
  });

  const chats = makeChatStore(ctx.store);
  // The conversation being answered right now, so the history tools can leave
  // it out of their results (it would otherwise always be the top match).
  const activeChat = new AsyncLocalStorage<string>();

  // ── chat history: UI routes ────────────────────────────────────────────────
  ctx.route("GET", "/chats", () => chats.list());

  ctx.route("GET", "/chats/:id", async ({ params }) => {
    const chat = await chats.get(params.id ?? "");
    if (!chat) return { error: "not_found" };
    // Buttons travel as what they show; what they run stays on the server.
    return {
      ...chat,
      messages: chat.messages.map(({ actions, ...m }) => ({
        ...m,
        ...(actions ? { actions: actions.map(({ capability: _c, input: _i, ...shown }) => shown) } : {}),
      })),
    };
  });

  ctx.route("DELETE", "/chats/:id", async ({ params }) => {
    await chats.remove(params.id ?? "");
    return { ok: true };
  });

  // Run a button the family tapped under a reply. Only actions the server
  // itself stored on that chat can run, each once.
  ctx.route("POST", "/chats/:id/actions/:actionId", async ({ params }) => {
    const chat = await chats.get(params.id ?? "");
    const action = chat?.messages.flatMap((m) => m.actions ?? []).find((a) => a.id === params.actionId);
    if (!chat || !action) return { ok: false, message: "That button is no longer available." };
    if (action.doneAt) return { ok: true, doneAt: action.doneAt };
    try {
      const out = (await ctx.capabilities.invoke(action.capability, action.input)) as
        | { ok?: boolean; message?: string }
        | undefined;
      if (out && out.ok === false) return { ok: false, message: out.message ?? "That didn't work." };
    } catch (err) {
      ctx.log.warn(`action ${action.capability} failed`, err);
      return { ok: false, message: "That didn't work — try again in a moment." };
    }
    action.doneAt = new Date().toISOString();
    await chats.save(chat);
    return { ok: true, doneAt: action.doneAt };
  });

  // ── chat history: tools for the model itself ───────────────────────────────
  ctx.capabilities.register<{ query?: string; limit?: number }, unknown>({
    name: SEARCH_TOOL,
    description:
      "Search the family's earlier conversations with you by keyword. Returns matching chats (id, title, date) with short excerpts. Leave query empty to list the most recent chats.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to look for, e.g. 'lasagna recipe'." },
        limit: { type: "number", description: "Max chats to return (default 5, max 20)." },
      },
    },
    annotations: { readOnly: true },
    handler: async ({ query, limit }) => {
      const n = Math.min(Math.max(Math.trunc(Number(limit) || 5), 1), 20);
      const hits = await chats.search(String(query ?? ""), n, activeChat.getStore());
      return hits.map((h) => ({ ...h, updatedAt: formatWhen(h.updatedAt) }));
    },
  });

  ctx.capabilities.register<{ id: string }, unknown>({
    name: READ_TOOL,
    description:
      "Read the full transcript of one earlier conversation, by the id returned from the chat search or listed in your recent-chats index.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The chat id." } },
      required: ["id"],
    },
    annotations: { readOnly: true },
    handler: async ({ id }) => {
      const chat = await chats.get(String(id));
      if (!chat) return { error: "No chat with that id." };
      // Keep one runaway transcript from swamping the context window.
      const tail = chat.messages.slice(-60);
      return {
        id: chat.id,
        title: chat.title,
        started: formatWhen(chat.createdAt),
        ...(tail.length < chat.messages.length
          ? { note: `Showing the last ${tail.length} of ${chat.messages.length} messages.` }
          : {}),
        messages: tail.map((m) => ({
          role: m.role,
          at: formatWhen(m.at),
          content: m.content.length > 4000 ? `${m.content.slice(0, 4000)}…` : m.content,
        })),
      };
    },
  });

  // ── the chat itself ────────────────────────────────────────────────────────
  // Body: `{ chatId?, message }`. The server owns the transcript: it loads the
  // conversation (or starts one), appends the new turn, and saves the reply.
  ctx.route("POST", "/chat", async ({ body }) => {
    const apiKey = await getApiKey();
    if (!apiKey) {
      return {
        error: "no_api_key",
        message: "Add your Claude API key in settings to enable the assistant.",
      };
    }

    const req = (body ?? {}) as { chatId?: string; message?: string };
    const message = typeof req.message === "string" ? req.message.trim() : "";
    if (!message) {
      return { reply: "Hi! Ask me about your schedule, to-dos, or the weather." };
    }
    // An unknown id (e.g. the chat was deleted from another screen) just starts
    // a fresh conversation rather than failing the message.
    const chat = (req.chatId ? await chats.get(req.chatId) : undefined) ?? (await chats.create(message));
    // Saved before the model call so the question survives a failed request.
    await chats.append(chat, "user", message);
    // The API requires the first message to be from the user.
    const recent = chat.messages.slice(-MAX_HISTORY_TURNS);
    const firstUser = recent.findIndex((m) => m.role === "user");
    const turns = recent.slice(Math.max(firstUser, 0));
    // Buttons offered by tools during this reply (see CapabilityAction).
    const offered: CapabilityAction[] = [];
    const done = async (reply: string, mutated: boolean) => {
      await chats.append(chat, "assistant", reply, offered);
      // The UI only needs what a button shows; what it runs stays on the server.
      const actions = (chat.messages[chat.messages.length - 1]?.actions ?? []).map(
        ({ capability: _c, input: _i, ...shown }) => shown,
      );
      return { chatId: chat.id, title: chat.title, reply, mutated, actions };
    };

    const model = (await ctx.config.get<string>("model")) ?? DEFAULT_MODEL;
    const effort = (await ctx.config.get<Effort>("effort")) ?? DEFAULT_EFFORT;
    const client = new Anthropic({ apiKey });
    // Shape the request to what this model accepts. If the Models API is
    // unreachable, fall back to the safe subset (no effort on Haiku 4.5, and
    // thinking left at the model's default).
    const info = await listModels(apiKey)
      .then((all) => all.find((m) => sameModel(model, m.id)))
      .catch(() => undefined);
    const efforts: readonly Effort[] = info?.efforts ?? (model.includes("haiku-4") ? [] : ["low", "medium", "high"]);
    const tuning = {
      // Quick replies don't need reasoning; newer models can't switch it off
      // and instead scale it with effort.
      ...(info?.canDisableThinking ? { thinking: { type: "disabled" as const } } : {}),
      ...(efforts.includes(effort) ? { output_config: { effort } } : {}),
    };
    const tools = ctx.capabilities.toAnthropicTools() as Anthropic.Tool[];
    // Names of read-only tools, so we can tell the UI whether this chat changed
    // any home state (and thus whether its panels need to refetch).
    const readOnlyTools = new Set(
      ctx.capabilities.list().filter((c) => c.annotations?.readOnly).map((c) => c.name),
    );
    let mutated = false;
    const context = await ctx.capabilities.collectContext();
    const pastChats = (await chats.list()).filter((c) => c.id !== chat.id).slice(0, RECENT_IN_PROMPT);
    const system = buildSystem(
      tools.map((t) => ({ name: t.name, description: t.description ?? "" })),
      context,
      pastChats,
    );
    const messages: Anthropic.MessageParam[] = turns.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    ctx.log.info(
      `chat: ${turns.length} msg(s), model=${model} effort=${effort}, ${tools.length} tools, ` +
        `context=[${context.map((c) => c.source).join(",") || "none"}]`,
    );
    // What the model said in the turn before its latest tool calls. A model
    // often writes its whole answer alongside a tool call (e.g. a recipe plus
    // the "offer to save" tool) and then has nothing to add — that text is the
    // reply, not something to drop.
    let said = "";
    // Token totals across the (possibly multi-turn) tool loop.
    let inTokens = 0;
    let outTokens = 0;

    for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
      const res = await client.messages.create({
        model,
        // Room for a full answer plus, on always-thinking models, the reasoning.
        max_tokens: 4096,
        system,
        tools,
        messages,
        ...tuning,
      });
      inTokens += res.usage.input_tokens;
      outTokens += res.usage.output_tokens;
      const cached = res.usage.cache_read_input_tokens ?? 0;
      ctx.log.info(
        `chat turn ${turn + 1}: in=${res.usage.input_tokens}${cached ? ` (cached ${cached})` : ""} ` +
          `out=${res.usage.output_tokens} stop=${res.stop_reason}`,
      );
      messages.push({ role: "assistant", content: res.content });

      if (res.stop_reason === "refusal") {
        return done("Sorry — that's not something I can help with.", mutated);
      }
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
      if (res.stop_reason !== "tool_use") {
        const reply = text || said;
        ctx.log.info(`chat done: ${turn + 1} turn(s), tokens in=${inTokens} out=${outTokens}`);
        return done(reply || "…", mutated);
      }

      if (text) said = text;

      // Execute every requested tool against the shared registry; each routes
      // to the module that registered it.
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const block of res.content) {
        if (block.type !== "tool_use") continue;
        ctx.log.info(`tool call: ${block.name} ${JSON.stringify(block.input)}`);
        try {
          const out = await activeChat.run(chat.id, () =>
            ctx.capabilities.invoke(block.name, block.input as Record<string, unknown>),
          );
          if (!readOnlyTools.has(block.name)) mutated = true;
          const { visible, actions } = splitActions(out);
          offered.push(...actions);
          results.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: JSON.stringify(visible),
          });
        } catch (err) {
          ctx.log.warn(`tool ${block.name} failed`, err);
          results.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: `Error: ${String(err)}`,
            is_error: true,
          });
        }
      }
      messages.push({ role: "user", content: results });
    }

    return done("Sorry, I got a bit tangled up on that one — try rephrasing?", mutated);
  });

  ctx.log.info("assistant ready");
});
