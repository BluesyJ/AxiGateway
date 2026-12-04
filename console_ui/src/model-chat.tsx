import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Eraser,
  LoaderCircle,
  MessageSquare,
  PanelRight,
  Plus,
  Send,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { api, failed, type Model } from "./models";
import { Value, localApi, tokenText } from "./monitor";
import "./chat-workbench.css";

type Message = { role: "user" | "assistant"; content: string };
type Conversation = {
  id: string;
  title: string;
  name: string;
  model: string;
  revision: number;
  turns: number;
  updated_at: string;
};
type Transcript = Conversation & { messages: Message[] };
type LastCall = { model: string; id: string; elapsed: number; notice: string };
type Usage = {
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  usage_source: string;
};
const activeKey = "axi.playground.conversation";
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "long" });

function groupByDay(rows: Conversation[]) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const groups = new Map<string, Conversation[]>();
  for (const row of [...rows].sort(
    (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
  )) {
    const updated = new Date(row.updated_at);
    const label =
      updated.toDateString() === today.toDateString()
        ? "今天"
        : updated.toDateString() === yesterday.toDateString()
          ? "昨天"
          : dateFormat.format(updated);
    const group = groups.get(label);
    if (group) group.push(row);
    else groups.set(label, [row]);
  }
  return groups;
}

function CallUsage({
  call,
  onViewRecords,
}: {
  call: LastCall;
  onViewRecords?: () => void;
}) {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read(attempt: number) {
      try {
        const { record } = await localApi(`records/${call.model}/${call.id}`);
        if (done) return;
        setUsage(record);
        if (record.total_tokens != null) return;
      } catch {
        // Spend log ingestion can finish after the response.
      }
      if (!done && attempt < 2)
        timer = setTimeout(() => void read(attempt + 1), 700);
    }
    void read(0);
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [call]);
  return (
    <div className="monitor-chat-usage mc-usage">
      <span>
        本次耗时 {call.elapsed} ms · 输入{" "}
        <Value value={tokenText(usage?.prompt_tokens, usage?.usage_source)} /> ·
        输出{" "}
        <Value
          value={tokenText(usage?.completion_tokens, usage?.usage_source)}
        />{" "}
        · 总 token{" "}
        <Value value={tokenText(usage?.total_tokens, usage?.usage_source)} />
        {usage?.usage_source === "unknown" &&
          usage.total_tokens != null &&
          "（来源未知）"}
      </span>
      {onViewRecords && (
        <button type="button" className="mc-link" onClick={onViewRecords}>
          查看调用记录
        </button>
      )}
      {call.notice && <p role="status">{call.notice}</p>}
    </div>
  );
}

function HistoryPanel({
  rows,
  currentId,
  busy,
  loading,
  onOpen,
  onRemove,
}: {
  rows: Conversation[];
  currentId?: string;
  busy: boolean;
  loading: boolean;
  onOpen: (id: string) => Promise<void>;
  onRemove: (ids: string[], batch: boolean) => Promise<boolean>;
}) {
  const [managing, setManaging] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [confirmation, setConfirmation] = useState<string[]>([]);
  const selected = rows
    .filter((row) => selection.includes(row.id))
    .map((row) => row.id);
  const selectedAll = !!rows.length && selected.length === rows.length;
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate = !!selected.length && !selectedAll;
  }, [selected.length, selectedAll, managing]);
  // A new request or a refresh invalidates an unfinished confirmation.
  useEffect(() => {
    if (busy) setConfirmation([]);
  }, [busy]);
  const grouped = groupByDay(rows);

  return (
    <section className="mc-history" aria-label="历史对话" id="mc-history">
      <div className="mc-history-head">
        <h2>历史对话</h2>
        <button
          className="mc-link"
          type="button"
          disabled={busy || !rows.length}
          onClick={() => {
            setManaging(!managing);
            setSelection([]);
            setConfirmation([]);
          }}
        >
          {managing ? "完成" : "管理"}
        </button>
      </div>
      {managing && (
        <div className="mc-history-tools">
          <label>
            <input
              ref={selectAll}
              type="checkbox"
              checked={selectedAll}
              disabled={busy || !rows.length}
              onChange={() => {
                setSelection(selectedAll ? [] : rows.map((row) => row.id));
                setConfirmation([]);
              }}
            />
            全选
          </label>
          <button
            className="mc-link"
            type="button"
            disabled={busy || !selected.length}
            onClick={() => setConfirmation(selected)}
          >
            删除所选
          </button>
        </div>
      )}
      {confirmation.length > 0 && (
        <div role="group" aria-label="确认删除历史对话" className="mc-confirm">
          <p>
            {confirmation.length === 1
              ? `永久删除「${rows.find((row) => row.id === confirmation[0])?.title ?? "这段对话"}」？`
              : `永久删除选中的 ${confirmation.length} 段历史对话？`}
            调用记录和单独保存的正文会保留。
          </p>
          <div>
            <button type="button" onClick={() => setConfirmation([])}>
              取消
            </button>
            <button
              type="button"
              className="mc-danger"
              disabled={busy}
              onClick={async () => {
                if (await onRemove(confirmation, managing)) {
                  setSelection([]);
                  setConfirmation([]);
                }
              }}
            >
              确认删除
            </button>
          </div>
        </div>
      )}
      <div className="mc-history-list">
        {loading && (
          <p role="status" className="mc-muted">
            正在读取历史…
          </p>
        )}
        {!loading && !rows.length && <p className="mc-muted">暂无历史对话</p>}
        {[...grouped].map(([day, items]) => (
          <div key={day} role="group" aria-label={day} className="mc-day">
            <h3>{day}</h3>
            {items.map((row) => (
              <div
                key={row.id}
                className="mc-history-row"
                data-current={row.id === currentId}
              >
                {managing && (
                  <input
                    type="checkbox"
                    checked={selection.includes(row.id)}
                    disabled={busy}
                    aria-label={`选择 ${row.title}`}
                    onChange={(e) => {
                      setConfirmation([]);
                      setSelection(
                        e.target.checked
                          ? [...selection, row.id]
                          : selection.filter((id) => id !== row.id),
                      );
                    }}
                  />
                )}
                <button
                  type="button"
                  className="mc-history-open"
                  aria-pressed={row.id === currentId}
                  disabled={busy}
                  onClick={() => {
                    setConfirmation([]);
                    void onOpen(row.id);
                  }}
                >
                  {row.title}
                </button>
                {!managing && (
                  <button
                    type="button"
                    className="mc-remove"
                    aria-label={`删除 ${row.title}`}
                    title="删除对话"
                    disabled={busy}
                    onClick={() => setConfirmation([row.id])}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="mc-history-count">{rows.length} 个对话</div>
    </section>
  );
}

type ModelChatProps = {
  models: Model[];
  initialModel?: string;
  active?: boolean;
  refresh?: number;
  onModelSelectionHandled?: () => void;
  onViewRecords?: () => void;
  onSendingChange?: (value: boolean) => void;
};

export function ModelChat({
  models,
  initialModel,
  active = true,
  refresh = 0,
  onModelSelectionHandled,
  onViewRecords,
  onSendingChange,
}: ModelChatProps) {
  const [selected, setSelected] = useState("");
  const [current, setCurrent] = useState<Transcript | null>(null);
  const [rows, setRows] = useState<Conversation[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [retry, setRetry] = useState(0);
  const [operation, setOperation] = useState<"open" | "delete" | "send" | null>(
    null,
  );
  const working = useRef(false);
  const restoreRequest = useRef(0);
  const handledModel = useRef<string | undefined>(undefined);
  const [prompt, setPrompt] = useState("");
  const [tokens, setTokens] = useState("512");
  const [saveContent, setSaveContent] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [chatError, setChatError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastCall, setLastCall] = useState<LastCall | null>(null);
  const [configOpen, setConfigOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(true);
  const pane = useRef<HTMLDivElement>(null);
  const modelId = current?.model ?? (selected || models[0]?.id || "");
  const model = models.find((m) => m.id === modelId);
  const stale = !!current && (!model || model.revision !== current.revision);
  const busy = historyLoading || !!operation;
  const sending = operation === "send";
  const maxTokens = Number(tokens);
  const canSend =
    !busy &&
    !initialModel &&
    !stale &&
    !unsaved &&
    !!model &&
    !!prompt.trim() &&
    Number.isInteger(maxTokens) &&
    maxTokens >= 1 &&
    maxTokens <= 4096 &&
    (current?.messages.length ?? 0) < 32;

  function show(chat: Transcript | null, nextModel = modelId) {
    setCurrent(chat);
    setSelected(chat?.model ?? nextModel);
    if (!chat || chat.id !== current?.id) setPrompt("");
    setSaveContent(false);
    setUnsaved(false);
    setChatError("");
    setNotice("");
    setLastCall(null);
    if (chat) sessionStorage.setItem(activeKey, chat.id);
    else sessionStorage.removeItem(activeKey);
  }

  useEffect(() => {
    if (!active || working.current) return;
    const ticket = ++restoreRequest.current;
    setHistoryLoading(true);
    setHistoryError("");
    async function load() {
      try {
        const items: Conversation[] = (await api("conversations")).items;
        if (ticket !== restoreRequest.current) return;
        setRows(items);
        const remembered = sessionStorage.getItem(activeKey);
        if (!remembered) return;
        const summary = items.find((item) => item.id === remembered);
        if (!summary) {
          show(null);
          return;
        }
        if (summary.id === current?.id && summary.turns === current.turns)
          return;
        const transcript: Transcript = await api("conversations/" + remembered);
        if (
          ticket === restoreRequest.current &&
          sessionStorage.getItem(activeKey) === remembered
        )
          show(transcript);
      } catch (e) {
        if (ticket === restoreRequest.current) setHistoryError(failed(e));
      } finally {
        if (ticket === restoreRequest.current) setHistoryLoading(false);
      }
    }
    void load();
    return () => {
      ++restoreRequest.current;
    };
  }, [active, refresh, retry]);

  useEffect(() => {
    if (!initialModel) {
      handledModel.current = undefined;
      return;
    }
    if (!active || busy || handledModel.current === initialModel) return;
    handledModel.current = initialModel;
    show(null, initialModel);
    onModelSelectionHandled?.();
  }, [active, busy, initialModel, onModelSelectionHandled]);

  useEffect(() => {
    if (active && pane.current)
      pane.current.scrollTop = pane.current.scrollHeight;
  }, [current?.id, current?.messages.length, sending, active]);

  function begin(kind: "open" | "delete" | "send") {
    if (working.current || busy) return false;
    working.current = true;
    setOperation(kind);
    return true;
  }
  function finish() {
    working.current = false;
    setOperation(null);
  }
  function remember(summary: Conversation) {
    setRows((list) => [
      summary,
      ...list.filter((row) => row.id !== summary.id),
    ]);
  }
  async function openChat(id: string) {
    if (id === current?.id || !begin("open")) return;
    setHistoryError("");
    try {
      show(await api("conversations/" + id));
    } catch (e) {
      setHistoryError(failed(e));
    } finally {
      finish();
    }
  }
  async function remove(ids: string[], batch: boolean) {
    if (!ids.length || !begin("delete")) return false;
    setHistoryError("");
    try {
      if (batch) await api("conversations", "DELETE", { ids });
      else await api("conversations/" + ids[0], "DELETE");
      setRows((list) => list.filter((row) => !ids.includes(row.id)));
      if (current && ids.includes(current.id)) show(null);
      setNotice(`已删除 ${ids.length} 段历史对话。`);
      return true;
    } catch (e) {
      setHistoryError(failed(e));
      return false;
    } finally {
      finish();
    }
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!model || !canSend || !begin("send")) return;
    onSendingChange?.(true);
    setChatError("");
    setNotice("");
    setLastCall(null);
    try {
      const chat: Transcript =
        current ??
        (await api("conversations", "POST", {
          model: model.id,
          revision: model.revision,
        }));
      if (!current) {
        setCurrent(chat);
        remember(chat);
        sessionStorage.setItem(activeKey, chat.id);
      }
      const next: Message[] = [
        ...chat.messages.map(({ role, content }) => ({ role, content })),
        { role: "user", content: prompt },
      ];
      const result = await api("chat", "POST", {
        conversation_id: chat.id,
        model: model.id,
        revision: model.revision,
        messages: next,
        max_tokens: maxTokens,
        save_content: saveContent,
      });
      const messages: Message[] = [
        ...chat.messages,
        { role: "user", content: result.user_message },
        { role: "assistant", content: result.reply },
      ];
      if (result.history_save_failed) {
        setUnsaved(true);
        setCurrent({ ...chat, messages });
      } else {
        const summary: Conversation = result.conversation;
        setCurrent({ ...summary, messages });
        remember(summary);
      }
      setPrompt("");
      setLastCall({
        model: model.id,
        id: result.call_id,
        elapsed: result.duration_ms,
        notice: result.recording_failed
          ? "调用已完成，但记录保存失败。"
          : result.content_status === "save_failed"
            ? "调用已完成，但正文保存失败。"
            : result.content_status === "saved"
              ? "本次正文已附到调用记录。"
              : "",
      });
    } catch (e) {
      setChatError(failed(e));
    } finally {
      setSaveContent(false);
      finish();
      onSendingChange?.(false);
    }
  }

  return (
    <section className="mc-workbench" aria-label="模型对话">
      <header className="mc-head">
        <h1>模型对话</h1>
        <div className="mc-tools">
          <button
            type="button"
            aria-expanded={configOpen}
            aria-controls="mc-config"
            onClick={() => setConfigOpen(!configOpen)}
          >
            <SlidersHorizontal size={15} />
            配置
          </button>
          <button type="button" disabled={busy} onClick={() => show(null)}>
            <Plus size={15} />
            新建对话
          </button>
          <button
            type="button"
            aria-expanded={historyOpen}
            aria-controls="mc-history"
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            <PanelRight size={15} />
            历史
          </button>
          <button
            type="button"
            disabled={busy}
            title="清空当前窗口，保留历史对话"
            onClick={() => {
              show(null);
              setNotice("窗口已清空，历史对话保留。");
            }}
          >
            <Eraser size={15} />
            清空窗口
          </button>
        </div>
      </header>
      {historyError && (
        <div role="alert" className="mc-warning">
          {historyError}{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => setRetry(retry + 1)}
          >
            重新读取历史
          </button>
        </div>
      )}
      <div
        className="mc-layout"
        data-config={configOpen}
        data-history={historyOpen}
      >
        {configOpen && (
          <section className="mc-config" id="mc-config" aria-label="对话配置">
            <div className="mc-config-group">
              <h2>模型</h2>
              <select
                aria-label="对话模型"
                value={modelId}
                disabled={busy || !models.length}
                onChange={(e) => show(null, e.target.value)}
              >
                {!modelId && <option value="">请选择模型</option>}
                {modelId && !model && (
                  <option value={modelId}>
                    {current ? current.name + "（已删除）" : "所选模型暂不可用"}
                  </option>
                )}
                {models.map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name} · {m.model}
                  </option>
                ))}
              </select>
            </div>
            <div className="mc-config-group">
              <h2>生成参数</h2>
              <label>
                最大输出 token
                <input
                  min={1}
                  max={4096}
                  type="number"
                  value={tokens}
                  onChange={(e) => setTokens(e.target.value)}
                  disabled={busy}
                />
              </label>
            </div>
            <div className="mc-config-group">
              <h2>记录设置</h2>
              <label className="mc-consent">
                <input
                  type="checkbox"
                  checked={saveContent}
                  disabled={busy || stale}
                  onChange={(e) => setSaveContent(e.target.checked)}
                />
                将本次对话内容附到调用记录
              </label>
            </div>
          </section>
        )}
        <div className="mc-center">
          <h2 className="mc-thread-title">{current?.title ?? "新对话"}</h2>
          <div
            ref={pane}
            className="mc-transcript"
            aria-label="对话消息"
            aria-live="polite"
          >
            {!current?.messages.length && !sending && (
              <div className="mc-empty">
                <MessageSquare size={24} />
                <p>
                  {models.length
                    ? "输入消息，开始一段新对话。"
                    : "请先在「模型管理」中添加一个模型。"}
                </p>
              </div>
            )}
            {current?.messages.map((m, index) => (
              <div key={index} className={`pg-message ${m.role}`}>
                <strong>{m.role === "user" ? "你" : current.name}</strong>
                <p>{m.content}</p>
              </div>
            ))}
            {sending && (
              <p role="status" className="mc-wait">
                <LoaderCircle size={15} />
                正在等待模型回复…
              </p>
            )}
          </div>
          {lastCall && (
            <CallUsage
              key={lastCall.id}
              call={lastCall}
              onViewRecords={onViewRecords}
            />
          )}
          {chatError && (
            <p className="mc-warning" role="alert">
              {chatError}
            </p>
          )}
          {unsaved && (
            <p className="mc-warning" role="alert">
              已收到回复，但对话保存失败。请复制本次内容。
            </p>
          )}
          {stale && (
            <p className="mc-muted">
              此对话使用的模型配置已变更。可查看历史，继续发送请新建对话。
            </p>
          )}
          {notice && (
            <p role="status" className="mc-status">
              {notice}
            </p>
          )}
          <form className="mc-compose" onSubmit={send}>
            <textarea
              aria-label="消息"
              rows={3}
              maxLength={4096}
              placeholder="输入消息…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={busy || stale || unsaved || !model}
            />
            <div className="mc-compose-bar">
              {(current?.messages.length ?? 0) >= 32 && (
                <small>已达 16 轮，请新建对话。</small>
              )}
              <button type="submit" disabled={!canSend} className="mc-send">
                <Send size={15} />
                {sending ? "等待回复…" : "发送消息"}
              </button>
            </div>
          </form>
        </div>
        {historyOpen && (
          <HistoryPanel
            rows={rows}
            currentId={current?.id}
            busy={busy}
            loading={historyLoading}
            onOpen={openChat}
            onRemove={remove}
          />
        )}
      </div>
    </section>
  );
}
