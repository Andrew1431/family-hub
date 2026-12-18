import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IconCheck, IconPlus, IconX, Modal } from "@hub/components";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/** A one-tap follow-up a tool offered under a reply (e.g. "Add to Saved Recipes"). */
interface MsgAction {
  id: string;
  label: string;
  detail?: string;
  doneLabel?: string;
  doneAt?: string;
}

interface Msg {
  role: "user" | "assistant";
  content: string;
  actions?: MsgAction[];
}

/** A saved conversation as listed by `GET /api/m/assistant/chats`. */
interface ChatSummary {
  id: string;
  title: string;
  updatedAt: string;
  preview: string;
}

interface ModelOption {
  id: string;
  name: string;
  deprecated: boolean;
}

interface ModelsResponse {
  current: string;
  models: ModelOption[];
}

const API = "/api/m/assistant";
const CHATS_KEY = ["assistant", "chats"] as const;
const MODELS_KEY = ["assistant", "models"] as const;
/** Reopening the assistant this soon after the last message picks the chat back up. */
const RESUME_WINDOW_MS = 10 * 60 * 1000;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json() as Promise<T>;
}

// Compact markdown styling tuned for chat bubbles on the warm theme.
// Kept here (not @tailwindcss/typography) so colors inherit the bubble instead
// of fighting `prose`.
const MD_COMPONENTS: Components = {
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="mb-2 list-disc pl-4 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 list-decimal pl-4 last:mb-0">{children}</ol>,
  li: ({ children }) => <li className="mb-0.5">{children}</li>,
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noreferrer" className="text-primary underline">
      {children}
    </a>
  ),
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  code: ({ children }) => (
    <code className="rounded bg-base-content/10 px-1 py-0.5 font-mono text-[0.85em]">{children}</code>
  ),
  pre: ({ children }) => (
    <pre className="mb-2 overflow-x-auto rounded-lg bg-base-content/10 p-2.5 font-mono text-[0.85em] last:mb-0">
      {children}
    </pre>
  ),
  h1: ({ children }) => <h1 className="mb-1.5 text-[1.1em] font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="mb-1.5 text-[1.05em] font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="mb-1.5 font-semibold">{children}</h3>,
  blockquote: ({ children }) => (
    <blockquote className="mb-2 border-l-2 border-primary/40 pl-2.5 italic opacity-90 last:mb-0">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="mb-2 overflow-x-auto last:mb-0">
      <table className="border-collapse text-[0.9em]">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-base-content/15 px-2 py-1 text-left">{children}</th>,
  td: ({ children }) => <td className="border border-base-content/15 px-2 py-1">{children}</td>,
};

const GREETING =
  "Hey there! I'm your family assistant — I know your schedule, to-dos, and the weather, and I remember our earlier chats. Ask me anything, or tell me what you need. 🏡";

const SUGGESTIONS = [
  "What's on the schedule today?",
  "Add 'call the plumber' to the to-do list",
  "What's the weather looking like?",
  "What tasks are still pending?",
];

function OrbBadge({ size = "lg" }: { size?: "sm" | "lg" }) {
  const cls =
    size === "lg"
      ? "h-9 w-9 shadow-[0_0_16px_color-mix(in_oklab,var(--color-primary)_40%,transparent)]"
      : "h-7 w-7 text-xs";
  return (
    <div
      className={`grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-primary to-warning text-primary-content ${cls}`}
      aria-hidden
    >
      ✦
    </div>
  );
}

// ── action buttons under a reply ─────────────────────────────────────────────

function ActionButton({ chatId, action }: { chatId: string; action: MsgAction }) {
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "busy" | "done">(action.doneAt ? "done" : "idle");
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setState("busy");
    setError(null);
    try {
      const res = await fetch(`${API}/chats/${chatId}/actions/${action.id}`, { method: "POST" });
      const out = (await res.json()) as { ok: boolean; message?: string };
      if (!out.ok) throw new Error(out.message ?? "That didn't work.");
      setState("done");
      // The action changed home state — let every panel pick it up.
      void qc.invalidateQueries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
      setState("idle");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <button
        type="button"
        onClick={() => void run()}
        disabled={state !== "idle"}
        className={`flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
          state === "done"
            ? "border-success/30 bg-success/10 text-success"
            : "border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 disabled:opacity-60"
        }`}
      >
        {state === "done" ? <IconCheck size={13} /> : <IconPlus size={13} />}
        {state === "done" ? (action.doneLabel ?? "Done") : state === "busy" ? "Working…" : action.label}
      </button>
      {action.detail && <span className="truncate text-xs text-base-content/50">{action.detail}</span>}
      {error && <span className="text-xs text-error/80">{error}</span>}
    </div>
  );
}

// ── recent chats (sidebar) ───────────────────────────────────────────────────

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Bucket chats (already newest-first) under Today / Yesterday / This week / Earlier. */
function groupByDay(chats: ChatSummary[]): { label: string; chats: ChatSummary[] }[] {
  const today = startOfDay(new Date());
  const DAY = 86_400_000;
  const groups: { label: string; chats: ChatSummary[] }[] = [];
  for (const c of chats) {
    const age = today - startOfDay(new Date(c.updatedAt));
    const label =
      age <= 0 ? "Today" : age <= DAY ? "Yesterday" : age <= 6 * DAY ? "This week" : "Earlier";
    const last = groups[groups.length - 1];
    if (last?.label === label) last.chats.push(c);
    else groups.push({ label, chats: [c] });
  }
  return groups;
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return startOfDay(d) === startOfDay(new Date())
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function ChatList({
  chats,
  activeId,
  onSelect,
  onNew,
  onDelete,
}: {
  chats: ChatSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
}) {
  // Deleting takes two taps: the first arms the row, the second confirms.
  const [armed, setArmed] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={onNew}
        className="flex items-center justify-center gap-2 rounded-xl border border-primary/25 bg-primary/10 px-3 py-2.5
                   text-sm font-medium text-primary transition-colors hover:bg-primary/20"
      >
        <IconPlus size={14} /> New chat
      </button>

      {chats.length === 0 && (
        <p className="px-1 font-serif text-[13px] italic text-base-content/50">
          Your conversations will be kept here.
        </p>
      )}

      {groupByDay(chats).map((g) => (
        <div key={g.label} className="flex flex-col gap-0.5">
          <div className="panel-label px-2 pb-1">{g.label}</div>
          {g.chats.map((c) => {
            const active = c.id === activeId;
            return (
              <div
                key={c.id}
                className={`group flex items-center rounded-lg transition-colors ${
                  active ? "bg-primary/15" : "hover:bg-base-content/5"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelect(c.id)}
                  aria-current={active ? "true" : undefined}
                  className="min-w-0 flex-1 px-2.5 py-2 text-left"
                >
                  <div
                    className={`truncate text-[13px] ${
                      active ? "font-medium text-base-content" : "text-base-content/80"
                    }`}
                  >
                    {c.title}
                  </div>
                  <div className="truncate text-[11px] text-base-content/45">
                    {formatWhen(c.updatedAt)}
                    {c.preview && ` · ${c.preview}`}
                  </div>
                </button>
                {armed === c.id ? (
                  <button
                    type="button"
                    onClick={() => {
                      setArmed(null);
                      onDelete(c.id);
                    }}
                    onBlur={() => setArmed(null)}
                    autoFocus
                    className="mr-1.5 shrink-0 rounded-md bg-error/15 px-2 py-1 text-[11px] font-medium text-error"
                  >
                    Delete?
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setArmed(c.id)}
                    aria-label={`Delete chat: ${c.title}`}
                    className="mr-1.5 grid h-7 w-7 shrink-0 place-items-center rounded-md text-base-content/30
                               transition-colors hover:bg-base-content/10 hover:text-base-content"
                  >
                    <IconX size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ── model picker (header) ────────────────────────────────────────────────────

function ModelPicker() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: MODELS_KEY,
    queryFn: () => getJson<ModelsResponse>(`${API}/models`),
    staleTime: 5 * 60 * 1000,
  });
  if (!data || data.models.length === 0) return null;

  const choose = async (model: string) => {
    // Show the choice immediately; the next message uses it.
    qc.setQueryData<ModelsResponse>(MODELS_KEY, { ...data, current: model });
    await fetch(`${API}/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
    void qc.invalidateQueries({ queryKey: MODELS_KEY });
  };

  const known = data.models.some((m) => m.id === data.current);
  return (
    <select
      value={data.current}
      onChange={(e) => void choose(e.target.value)}
      aria-label="Assistant model"
      title="Model used for replies"
      className="h-8 max-w-[11rem] shrink-0 rounded-lg border border-base-content/10 bg-base-content/5 px-2
                 text-xs text-base-content/80 outline-none transition-colors hover:text-base-content"
    >
      {!known && <option value={data.current}>{data.current}</option>}
      {data.models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name.replace(/^Claude /, "")}
          {m.deprecated ? " (deprecated)" : ""}
        </option>
      ))}
    </select>
  );
}

// ── the modal ────────────────────────────────────────────────────────────────

export function ChatModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  // `null` = a fresh conversation that hasn't been saved yet (no message sent).
  const [chatId, setChatId] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Bumped whenever the visible conversation changes, so a reply (or transcript)
  // that lands after the user has moved on isn't painted into the wrong chat.
  const view = useRef(0);
  const touched = useRef(false);

  const { data: chats } = useQuery({
    queryKey: CHATS_KEY,
    queryFn: () => getJson<ChatSummary[]>(`${API}/chats`),
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [chatId]);

  const newChat = () => {
    touched.current = true;
    view.current++;
    setChatId(null);
    setTitle(null);
    setMessages([]);
    setLoading(false);
    setOpening(false);
    inputRef.current?.focus();
  };

  const openChat = async (id: string) => {
    touched.current = true;
    const token = ++view.current;
    setChatId(id);
    setMessages([]);
    setLoading(false);
    setOpening(true);
    try {
      const chat = await getJson<{ title?: string; messages?: Msg[] }>(`${API}/chats/${id}`);
      if (token !== view.current) return;
      setTitle(chat.title ?? null);
      setMessages(
        (chat.messages ?? []).map(({ role, content, actions }) => ({
          role,
          content,
          ...(actions?.length ? { actions } : {}),
        })),
      );
    } catch {
      if (token === view.current) newChat();
    }
    if (token === view.current) setOpening(false);
  };

  // Coming back within a few minutes continues the conversation; after that the
  // assistant opens fresh (older chats are one tap away in the sidebar).
  useEffect(() => {
    if (touched.current || !chats) return;
    touched.current = true;
    const latest = chats[0];
    if (latest && Date.now() - new Date(latest.updatedAt).getTime() < RESUME_WINDOW_MS) {
      void openChat(latest.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chats]);

  const removeChat = async (id: string) => {
    if (id === chatId) newChat();
    qc.setQueryData<ChatSummary[]>(CHATS_KEY, (prev) => prev?.filter((c) => c.id !== id));
    await fetch(`${API}/chats/${id}`, { method: "DELETE" }).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: CHATS_KEY });
  };

  const send = async (text?: string) => {
    const msg = (text ?? input).trim();
    if (!msg || loading || opening) return;
    touched.current = true;
    const token = view.current;
    setInput("");
    setMessages((prev) => [...prev, { role: "user", content: msg }]);
    setLoading(true);
    let reply: string;
    let actions: MsgAction[] = [];
    try {
      const res = await fetch(`${API}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(chatId ? { chatId } : {}), message: msg }),
      });
      const data = await res.json();
      reply = data.reply ?? data.message ?? "Sorry, I couldn't get a response.";
      actions = Array.isArray(data.actions) ? data.actions : [];
      if (token === view.current && data.chatId) {
        setChatId(data.chatId);
        setTitle(data.title ?? null);
      }
      // The assistant changed home state (added a to-do, created an event, …);
      // refetch every panel so the dashboard reflects it without the 5-min wait.
      if (data.mutated) void qc.invalidateQueries();
    } catch {
      reply = "Hmm, something went wrong. Try again in a moment!";
    }
    void qc.invalidateQueries({ queryKey: CHATS_KEY });
    if (token !== view.current) return;
    setMessages((prev) => [
      ...prev,
      { role: "assistant", content: reply, ...(actions.length ? { actions } : {}) },
    ]);
    setLoading(false);
  };

  const fresh = messages.length === 0 && !opening;

  return (
    <Modal
      title="Family Assistant"
      subtitle={title ?? "Knows your schedule, tasks & weather"}
      icon={<OrbBadge />}
      onClose={onClose}
      width="min(1280px, 94vw)"
      height="85vh"
      bodyClassName="flex flex-col gap-4"
      actions={<ModelPicker />}
      aside={
        <ChatList
          chats={chats ?? []}
          activeId={chatId}
          onSelect={(id) => void openChat(id)}
          onNew={newChat}
          onDelete={(id) => void removeChat(id)}
        />
      }
      footer={
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-2.5">
          {fresh && (
            <div className="flex flex-wrap gap-1.5">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="rounded-full border border-primary/25 bg-primary/10 px-3.5 py-1.5 text-xs text-primary
                             transition-colors hover:bg-primary/20"
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Ask about your schedule, add to-dos, get ideas…"
              rows={1}
              className="max-h-[140px] flex-1 resize-none rounded-2xl border border-base-content/15 bg-base-content/5 px-4 py-3 text-[15px] text-base-content outline-none"
            />
            <button
              onClick={() => send()}
              disabled={!input.trim() || loading || opening}
              aria-label="Send"
              className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-primary to-warning text-xl text-primary-content disabled:opacity-40"
            >
              ↑
            </button>
          </div>
        </div>
      }
    >
      <div className="mx-auto flex w-full max-w-[860px] flex-1 flex-col gap-4">
        {opening && (
          <div className="grid flex-1 place-items-center">
            <span className="loading loading-dots loading-md text-primary" />
          </div>
        )}
        {fresh && (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
            <OrbBadge />
            <p className="max-w-[460px] font-serif text-lg italic leading-relaxed text-base-content/75">
              {GREETING}
            </p>
          </div>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            className={`flex items-end gap-2.5 ${m.role === "user" ? "justify-end" : "justify-start"}`}
          >
            {m.role === "assistant" && <OrbBadge size="sm" />}
            <div
              className={`max-w-[80%] px-4 py-3 text-[15px] leading-relaxed ${
                m.role === "user"
                  ? "whitespace-pre-wrap rounded-[18px_18px_4px_18px] bg-primary text-primary-content"
                  : "rounded-[18px_18px_18px_4px] border border-base-content/10 bg-base-content/5 text-base-content"
              }`}
            >
              {m.role === "assistant" ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>
                  {m.content}
                </ReactMarkdown>
              ) : (
                m.content
              )}
              {chatId && m.actions && m.actions.length > 0 && (
                <div className="mt-3 flex flex-col gap-2 border-t border-base-content/10 pt-3">
                  {m.actions.map((a) => (
                    <ActionButton key={a.id} chatId={chatId} action={a} />
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex items-end gap-2.5">
            <OrbBadge size="sm" />
            <div className="rounded-[18px_18px_18px_4px] border border-base-content/10 bg-base-content/5 px-4 py-3">
              <span className="loading loading-dots loading-sm text-primary" />
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </Modal>
  );
}
