import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Check, LoaderCircle, Plus, Search, Server } from "lucide-react";
import "./model-manager.css";

export type Model = {
  id: string;
  name: string;
  model: string;
  base_url: string;
  revision: number;
  has_key: boolean;
};

const errors: Record<string, string> = {
  conversation_not_found: "这段对话已删除。",
  conversation_changed: "对话已在另一个窗口更新，请刷新后继续。",
  conversation_store_unavailable: "本机对话历史无法读取或保存。",
  model_store_unavailable:
    "模型配置无法读取或保存，请检查当前 Windows 账户和本机目录。",
  invalid_model_config: "请填写显示名称、接口地址和模型 ID。",
  key_in_model_destination:
    "请从模型 ID 或接口地址中移除 API Key，只在 API Key 栏填写。",
  invalid_model_endpoint:
    "请填写 API 基础地址，例如 https://api.example.com/v1，不含 /chat/completions、查询参数或凭据。本地服务可用回环 HTTP 地址。",
  model_key_required: "远程模型需要 API Key。本地免认证服务可留空。",
  new_endpoint_requires_key:
    "接口地址已变更，请重新填写 API Key，旧 Key 不会发送到新地址。",
  revision_conflict: "配置已被其他页面修改，请刷新后重新编辑。",
  model_configuration_changed:
    "模型配置已变更，本次没有发送消息。请刷新并新建对话后继续。",
  model_not_found: "该模型已被删除，请刷新模型列表。",
  model_limit_reached: "最多保存 32 个模型，请先删除不再使用的配置。",
  model_connection_failed:
    "未收到模型服务的可用结果，调用是否已执行未知。请检查接口地址和网络后再决定是否重发。",
  model_proxy_start_failed: "模型网关启动失败，请检查本机运行环境。",
  upstream_auth_failed: "上游拒绝了身份验证，请检查 API Key。",
  upstream_access_denied: "上游拒绝访问，请检查该 Key 的模型权限。",
  upstream_rate_limited: "上游返回限流或额度错误，请检查服务商账户。",
  upstream_request_failed:
    "模型服务返回错误，请检查模型 ID、接口地址及服务商状态。",
  model_no_text_reply:
    "模型没有返回可显示的文字回复。可调整最大输出 token 后再试。",
  invalid_chat_request: "对话内容或输出上限不符合要求，请新建对话后重试。",
  request_too_large: "对话上下文过长，请新建对话后继续。",
};

export async function api(path: string, method = "GET", data?: object) {
  const response = await fetch("/api/local/" + path, {
    method,
    headers: {
      "X-Playground": "1",
      ...(data ? { "Content-Type": "application/json" } : {}),
    },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const value = await response.json().catch(() => {
    throw new Error(
      `浏览器未收到有效的结果（HTTP ${response.status}）。请刷新查看。`,
    );
  });
  if (!response.ok)
    throw new Error(
      errors[value?.error] ?? `请求失败（HTTP ${response.status}）。`,
    );
  return value;
}

export const failed = (e: unknown) =>
  e instanceof Error && e.message !== "Failed to fetch"
    ? e.message
    : "浏览器未收到结果，操作是否已执行未知。恢复连接后刷新查看。";

type Action = { kind: "add" } | { kind: "edit" | "delete"; model: Model };

function ModelDialog({
  action,
  onDismiss,
  onSaved,
}: {
  action: Action;
  onDismiss: () => void;
  onSaved: (message: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const model = action.kind === "add" ? null : action.model;
  const deleting = action.kind === "delete";
  const title = deleting ? "删除模型" : model ? "编辑模型" : "添加模型";

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function containFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const fields = event.currentTarget.querySelectorAll<HTMLElement>(
      "input:enabled, button:enabled",
    );
    const first = fields[0];
    const last = fields[fields.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    setSaving(true);
    setError("");
    try {
      if (action.kind === "delete") {
        await api("models/" + action.model.id, "DELETE", {
          expected_revision: action.model.revision,
        });
        onSaved("已删除本机模型配置。");
      } else {
        await api(
          model ? "models/" + model.id : "models",
          model ? "PUT" : "POST",
          {
            ...Object.fromEntries(data),
            expected_revision: model?.revision ?? 0,
          },
        );
        onSaved("模型已保存，可以开始对话。保存过程没有调用模型。");
      }
    } catch (e) {
      setError(failed(e));
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="model-drawer"
      role={deleting ? "alertdialog" : "dialog"}
      aria-modal="true"
      aria-labelledby="model-dialog-title"
      aria-describedby={deleting ? "model-delete-message" : undefined}
      onKeyDown={containFocus}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onDismiss();
      }}
    >
      <h2 id="model-dialog-title">{title}</h2>
      <form onSubmit={submit}>
        {deleting ? (
          <p id="model-delete-message">
            删除“{model?.name}”的本机配置及保存的 Key？已采集的调用元数据保留。
          </p>
        ) : (
          <fieldset disabled={saving} className="model-fields">
            <label>
              显示名称
              <input
                name="name"
                required
                maxLength={64}
                defaultValue={model?.name}
                placeholder="例如：我的 DeepSeek"
              />
            </label>
            <label>
              模型 ID
              <input
                name="model"
                required
                maxLength={160}
                defaultValue={model?.model}
                placeholder="服务商提供的模型名称"
              />
            </label>
            <label>
              API Base URL
              <input
                name="base_url"
                type="url"
                aria-label="API Base URL"
                aria-describedby="model-endpoint-hint"
                required
                maxLength={2048}
                defaultValue={model?.base_url}
                placeholder="https://api.example.com/v1"
              />
              <small id="model-endpoint-hint">
                填写基础地址，不附加 /chat/completions。
              </small>
            </label>
            <label>
              API Key
              <input
                name="key"
                type="password"
                aria-label="API Key"
                aria-describedby="model-key-hint"
                autoComplete="new-password"
                maxLength={4096}
                placeholder={
                  model
                    ? "留空保留原 Key，更换地址时重新填写"
                    : "本地免认证服务可留空"
                }
              />
              <small id="model-key-hint">在本机加密保存，保存后不回显。</small>
            </label>
          </fieldset>
        )}
        {error && (
          <p className="model-error" role="alert">
            {error}
          </p>
        )}
        <div className="model-dialog-actions">
          <button type="button" disabled={saving} onClick={onDismiss}>
            {deleting ? "取消删除" : "取消"}
          </button>
          <button
            type="submit"
            disabled={saving}
            className={deleting ? "model-danger" : "model-primary"}
          >
            {deleting
              ? saving
                ? "正在删除…"
                : "确认删除"
              : saving
                ? "正在保存…"
                : "保存模型"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function ModelManager({
  refresh,
  onChat,
  chatBusy = false,
}: {
  refresh: number;
  onChat: (id: string) => void;
  chatBusy?: boolean;
}) {
  const [models, setModels] = useState<Model[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    api("models")
      .then(({ models }) => {
        if (active) setModels(models);
      })
      .catch((e: unknown) => {
        if (active) setLoadError(failed(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refresh, reload]);

  function open(next: Action) {
    setNotice("");
    setAction(next);
  }

  const term = search.trim().toLowerCase();
  const filtered = models.filter(
    ({ name, model }) =>
      name.toLowerCase().includes(term) || model.toLowerCase().includes(term),
  );

  return (
    <section className="model-manager" aria-labelledby="model-manager-title">
      <div className="model-heading">
        <h1 id="model-manager-title">模型管理</h1>
        <button
          className="model-primary"
          disabled={chatBusy || loading || !!loadError}
          onClick={() => open({ kind: "add" })}
        >
          <Plus size={16} aria-hidden="true" /> 添加模型
        </button>
      </div>
      <div className="model-toolbar">
        <label className="model-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索模型"
            placeholder="搜索名称、模型 ID"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <span>OpenAI 兼容接口</span>
      </div>
      {loadError ? (
        <div className="model-error" role="alert">
          <strong>模型配置操作失败</strong>
          <p>{loadError}</p>
          <button onClick={() => setReload((n) => n + 1)}>重新加载模型</button>
        </div>
      ) : loading && !models.length ? (
        <div className="model-empty">
          <LoaderCircle size={21} className="pg-spin" aria-hidden="true" />
          正在读取本机模型…
        </div>
      ) : !models.length ? (
        <div className="model-empty">
          <Server size={24} aria-hidden="true" />
          还没有添加模型。添加后即可开始对话。
        </div>
      ) : (
        <>
          <div className="model-table-scroll">
            <table aria-label="模型列表" className="pg-table model-table">
              <colgroup>
                <col className="model-name-col" />
                <col />
                <col className="model-key-col" />
                <col className="model-actions-col" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">模型名称 / ID</th>
                  <th scope="col">接口地址</th>
                  <th scope="col">凭据</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong className="model-name" title={item.name}>
                        {item.name}
                      </strong>
                      <span className="model-id" title={item.model}>
                        {item.model}
                      </span>
                    </td>
                    <td>
                      <span className="model-endpoint" title={item.base_url}>
                        {item.base_url}
                      </span>
                    </td>
                    <td>
                      <span
                        className={
                          item.has_key ? "model-key configured" : "model-key"
                        }
                      >
                        {item.has_key ? "已配置" : "无需 Key"}
                      </span>
                    </td>
                    <td>
                      <div className="model-row-actions">
                        <button
                          disabled={chatBusy || loading}
                          onClick={() => onChat(item.id)}
                        >
                          对话
                        </button>
                        <button
                          disabled={chatBusy || loading}
                          onClick={() => open({ kind: "edit", model: item })}
                        >
                          编辑
                        </button>
                        <button
                          disabled={chatBusy || loading}
                          onClick={() => open({ kind: "delete", model: item })}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!filtered.length && (
              <div className="model-no-match">没有匹配的模型。</div>
            )}
          </div>
          <div className="model-count">
            {term
              ? `匹配 ${filtered.length} / ${models.length} 个模型`
              : `${models.length} 个模型`}
          </div>
        </>
      )}
      {notice && (
        <div role="status" className="model-notice">
          <Check size={15} aria-hidden="true" />
          {notice}
        </div>
      )}
      {action && (
        <ModelDialog
          action={action}
          onDismiss={() => setAction(null)}
          onSaved={(message) => {
            setAction(null);
            setNotice(message);
            setReload((n) => n + 1);
          }}
        />
      )}
    </section>
  );
}
