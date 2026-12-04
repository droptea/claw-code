import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Plus,
  Search,
  MessageSquare,
  Settings2,
  Wrench,
  BookOpen,
  Braces,
  Sparkles,
  Send,
  Square,
  X,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Terminal,
  ShieldCheck,
  Layers,
  FileCode2,
  ArrowUpRight,
  LogOut,
  Menu,
  MoreHorizontal,
  Download,
  GitBranch,
  Trash2,
  Pencil,
  LockKeyhole,
  Save,
  CircleAlert,
  RefreshCw,
} from "lucide-react";

type Data = Record<string, any>;
type Panel = "settings" | "tools" | "memory" | "requests" | null;
const pretty = (v: unknown) => JSON.stringify(v, null, 2);
const webBase = window.location.pathname.startsWith("/v3/")
  ? "/v3"
  : window.location.pathname.startsWith("/v2/")
    ? "/v2"
    : "";
const version = webBase === "/v3" ? "3.0" : "2.0";
const post = (method: string, value: unknown): RequestInit => ({
  method,
  body: JSON.stringify(value),
});
async function api(url: string, options: RequestInit = {}) {
  const r = await fetch(webBase + "/api" + url, {
    ...options,
    headers: { "content-type": "application/json", ...options.headers },
  });
  const d = await r.json();
  if (!r.ok) {
    if (r.status === 401) window.dispatchEvent(new Event("unauthorized"));
    throw new Error(d.error || `请求失败 ${r.status}`);
  }
  return d;
}
function Icon({
  title,
  children,
  onClick,
  disabled = false,
  className = "",
}: {
  title: string;
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      className={"icon-button " + className}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="copy-button"
      aria-label="复制内容"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}
function QuestionCard({
  event,
  run,
  fail,
}: {
  event: Data;
  run: string | null;
  fail: (error: any) => void;
}) {
  const [answers, setAnswers] = useState<Data>({});
  const [sending, setSending] = useState(false);
  return (
    <section className="permission-card" aria-label="智能体提问">
      <strong>需要你补充信息</strong>
      {event.questions.map((q: Data, index: number) => (
        <div key={index} style={{ margin: "12px 0" }}>
          <p>{q.question}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {q.options?.map((option: Data) => (
              <button
                key={option.label}
                type="button"
                title={option.description}
                onClick={() =>
                  setAnswers((old) => ({
                    ...old,
                    [q.question]: q.multiSelect
                      ? [
                          ...new Set([
                            ...(Array.isArray(old[q.question])
                              ? old[q.question]
                              : []),
                            option.label,
                          ]),
                        ]
                      : option.label,
                  }))
                }
              >
                {option.label}
              </button>
            ))}
          </div>
          <textarea
            aria-label={q.question}
            value={
              Array.isArray(answers[q.question])
                ? answers[q.question].join("、")
                : answers[q.question] || ""
            }
            onChange={(e) =>
              setAnswers((old) => ({ ...old, [q.question]: e.target.value }))
            }
            style={{ width: "100%", marginTop: 8, padding: 8 }}
          />
        </div>
      ))}
      <button
        className="primary"
        disabled={
          sending || event.questions.some((q: Data) => !answers[q.question])
        }
        onClick={async () => {
          setSending(true);
          try {
            await api(
              "/runs/" + run + "/answers",
              post("POST", { id: event.id, answers }),
            );
          } catch (error) {
            fail(error);
            setSending(false);
          }
        }}
      >
        提交回答
      </button>
    </section>
  );
}
function Pre({ children }: { children?: React.ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  return (
    <div className="code-wrap">
      <div className="code-toolbar">
        <span>CODE</span>
        <button
          onClick={() =>
            navigator.clipboard.writeText(ref.current?.textContent || "")
          }
        >
          <Copy size={13} />
          复制
        </button>
      </div>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}
function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: Pre,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
function ToolCard({
  call,
  result,
  running,
}: {
  call: Data;
  result?: Data;
  running: boolean;
}) {
  return (
    <details className={"tool-card " + (result?.is_error ? "tool-error" : "")}>
      <summary>
        <span className="tool-symbol">
          {call.name === "Bash" ? <Terminal size={16} /> : <Wrench size={16} />}
        </span>
        <strong>
          {call.name}
          <small>
            {call.input?.path ||
              call.input?.name ||
              call.input?.command?.slice(0, 80) ||
              Object.keys(call.input || {}).join(", ")}
          </small>
        </strong>
        <span className="tool-status">
          {result ? (
            result.is_error ? (
              <>
                <CircleAlert size={14} />
                未成功
              </>
            ) : (
              <>
                <Check size={14} />
                已返回
              </>
            )
          ) : running ? (
            <>
              <LoaderCircle className="spin" size={14} />
              处理中
            </>
          ) : (
            "已记录"
          )}
        </span>
        <ChevronRight size={15} />
      </summary>
      <div className="tool-body">
        <div className="field-label">
          调用参数 <CopyText text={pretty(call.input)} />
        </div>
        <pre>{pretty(call.input)}</pre>
        <div className="field-label">返回结果</div>
        <pre>{result?.content || "等待执行或用户批准…"}</pre>
      </div>
    </details>
  );
}
const suggestions = [
  {
    icon: FileCode2,
    title: "读懂一个项目",
    text: "查看当前工作目录，梳理项目结构和主要执行入口。",
    color: "violet",
  },
  {
    icon: Terminal,
    title: "定位一个问题",
    text: "先查看项目说明和相关代码，帮我定位问题的原因。",
    color: "blue",
  },
  {
    icon: Layers,
    title: "制定实现方案",
    text: "先了解当前项目，再和我一起制定功能实现方案。",
    color: "orange",
  },
  {
    icon: BookOpen,
    title: "整理项目文档",
    text: "阅读项目现有文档，找出需要补充和澄清的地方。",
    color: "green",
  },
];

export default function App() {
  const [authorized, setAuthorized] = useState<boolean | null>(null),
    [password, setPassword] = useState(""),
    [loginError, setLoginError] = useState("");
  const [authInfo, setAuthInfo] = useState<Data>({ mode: "password" });
  const [sessions, setSessions] = useState<Data[]>([]),
    [session, setSession] = useState<Data | null>(null),
    [config, setConfig] = useState<Data | null>(null);
  const [events, setEvents] = useState<Data[]>([]),
    [run, setRun] = useState<string | null>(null),
    [draft, setDraft] = useState("");
  const [panel, setPanel] = useState<Panel>(null),
    [tab, setTab] = useState("connection"),
    [requestTab, setRequestTab] = useState("requests");
  const [form, setForm] = useState<Data>({}),
    [tools, setTools] = useState<Data | null>(null),
    [memory, setMemory] = useState<Data[]>([]),
    [memoryIndex, setMemoryIndex] = useState(0);
  const [search, setSearch] = useState(""),
    [mobile, setMobile] = useState(false),
    [more, setMore] = useState(false),
    [busy, setBusy] = useState(false),
    [permissionBusy, setPermissionBusy] = useState(false),
    [toast, setToast] = useState("");
  const composer = useRef<HTMLTextAreaElement>(null),
    bottom = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const currentId = useRef(""),
    follow = useRef(true),
    toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const notify = (text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 4500);
  };
  const fail = (e: unknown) =>
    notify(e instanceof Error ? e.message : String(e));
  async function refreshList() {
    const list = await api("/sessions");
    setSessions(list);
    return list;
  }
  async function open(id: string) {
    const s = await api("/sessions/" + id);
    currentId.current = id;
    setSession(s);
    setEvents(s.events || []);
    setRun(s.activeRun);
    setMobile(false);
    setMore(false);
    follow.current = true;
    localStorage.setItem("agent.session", id);
  }
  async function create() {
    const s = await api("/sessions", post("POST", {}));
    await refreshList();
    await open(s.id);
    composer.current?.focus();
  }
  async function init() {
    const [c, list] = await Promise.all([api("/settings"), refreshList()]);
    setConfig(c);
    const saved = localStorage.getItem("agent.session");
    if (list.length)
      await open(list.find((s: Data) => s.id === saved)?.id || list[0].id);
    else await create();
  }
  useEffect(() => {
    let alive = true;
    const currentURL = new URL(window.location.href);
    const setupToken = new URLSearchParams(currentURL.hash.slice(1)).get(
      "setup",
    );
    const reportedError = currentURL.searchParams.get("auth_error");
    if (setupToken || reportedError)
      window.history.replaceState(null, "", currentURL.pathname);
    if (reportedError) setLoginError(reportedError.slice(0, 300));
    const loadHealth = () =>
      fetch(webBase + "/api/health")
        .then((r) => r.json())
        .then(async (d) => {
          if (!alive) return;
          setAuthInfo(d.auth || { mode: "password" });
          setAuthorized(d.authenticated);
          if (d.authenticated) await init();
        });
    const beginSetup = (token: string) => {
      window.history.replaceState(null, "", window.location.pathname);
      setAuthorized(null);
      api("/auth/setup", post("POST", { token }))
        .then((d) => window.location.assign(d.url))
        .catch(async (error) => {
          setLoginError(error.message);
          await loadHealth();
        });
    };
    const onSetupHash = () => {
      const token = new URLSearchParams(window.location.hash.slice(1)).get(
        "setup",
      );
      if (token) beginSetup(token);
    };
    window.addEventListener("hashchange", onSetupHash);
    if (setupToken) beginSetup(setupToken);
    else
      loadHealth().catch(() => {
        setAuthorized(false);
        setLoginError("无法连接服务，请刷新重试。");
      });
    const logout = () => setAuthorized(false);
    window.addEventListener("unauthorized", logout);
    const shortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (currentId.current) create().catch(fail);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => {
      alive = false;
      window.removeEventListener("hashchange", onSetupHash);
      window.removeEventListener("unauthorized", logout);
      window.removeEventListener("keydown", shortcut);
    };
  }, []);
  useEffect(() => {
    if (!panel) return;
    dialog.current?.showModal();
    if (panel === "settings" && config)
      setForm({
        ...config,
        apiKey: "",
        extraJSON: pretty(config.extraBody),
        mcpJSON: pretty(config.mcpServers),
        hooksJSON: pretty(config.hooks),
        policyJSON: pretty(
          config.permissionRules || { allow: [], deny: [], ask: [] },
        ),
        microJSON: pretty(
          config.microCompact || {
            enabled: false,
            gapThresholdMinutes: 60,
            keepRecent: 5,
          },
        ),
        fallbackJSON: pretty(config.fallbackModels || []),
        schemaJSON: config.jsonSchema ? pretty(config.jsonSchema) : "",
      });
    if (panel === "tools") {
      setTools(null);
      api("/tools").then(setTools).catch(fail);
    }
    if (panel === "memory") api("/memory").then(setMemory).catch(fail);
  }, [panel]);
  useEffect(() => {
    if (follow.current) bottom.current?.scrollIntoView({ behavior: "instant" });
  }, [session, events]);
  useEffect(() => {
    if (!run || !session?.id) return;
    const id = session.id,
      runId = run,
      seen = new Set<number>();
    let buffer: Data[] = [],
      timer: ReturnType<typeof setTimeout> | undefined;
    const source = new EventSource(`${webBase}/api/runs/${runId}/events`);
    const flush = () => {
      timer = undefined;
      const fresh = buffer;
      buffer = [];
      if (fresh.length && currentId.current === id)
        setEvents((old) => [
          ...old.filter(
            (e) => !(e.runId === runId && fresh.some((n) => n.seq === e.seq)),
          ),
          ...fresh,
        ]);
    };
    source.onmessage = (event) => {
      const e = JSON.parse(event.data);
      if (seen.has(e.seq)) return;
      seen.add(e.seq);
      if (e.type === "permissions_updated") {
        const policy = {
          permissionMode: e.permissionMode,
          toolPermissions: e.toolPermissions,
        };
        setConfig((old) => ({ ...old, ...policy }));
        setTools((old) => (old ? { ...old, ...policy } : old));
      }
      buffer.push(e);
      if (!timer) timer = setTimeout(flush, 60);
      if (e.type === "run_done") {
        clearTimeout(timer);
        flush();
        source.close();
        setRun(null);
        api("/sessions/" + id)
          .then((s) => {
            if (currentId.current === id) {
              setSession(s);
              setEvents(s.events || []);
            }
          })
          .catch(fail);
        refreshList().catch(fail);
      }
    };
    return () => {
      source.close();
      clearTimeout(timer);
    };
  }, [run, session?.id]);
  const messages = useMemo(() => {
    const list: Data[] = [...(session?.messages || [])];
    for (const e of events)
      if (
        e.type === "model_response" &&
        !list.some((m) => m.requestId === e.requestId)
      )
        list.push({
          id: e.requestId,
          requestId: e.requestId,
          role: "assistant",
          content: e.content,
          timestamp: e.at,
        });
    return list;
  }, [session, events]);
  const results = useMemo(() => {
    const map = new Map<string, Data>();
    for (const m of session?.messages || [])
      for (const b of m.content)
        if (b.type === "tool_result") map.set(b.tool_use_id, b);
    for (const e of events)
      if (e.type === "tool_result") map.set(e.result.tool_use_id, e.result);
    return map;
  }, [session, events]);
  const requests = events.filter((e) => e.type === "model_request"),
    latest = requests.findLast((e) => e.runId === run);
  const streaming =
    latest &&
    !events.some(
      (e) => e.type === "model_response" && e.requestId === latest.requestId,
    );
  const liveText = streaming
    ? events
        .filter(
          (e) => e.type === "text_delta" && e.requestId === latest.requestId,
        )
        .map((e) => e.text)
        .join("")
    : "";
  const liveCalls = streaming
    ? events
        .filter(
          (e) => e.type === "tool_call" && e.requestId === latest.requestId,
        )
        .map((e) => e.call)
    : [];
  const permissions = events.filter(
    (e) =>
      e.type === "permission" &&
      e.runId === run &&
      !events.some((r) => r.type === "permission_result" && r.id === e.id),
  );
  const lastError = events.findLast((e) => e.type === "error"),
    context = events.findLast((e) => e.type === "context");
  const todos: Data[] =
    events.findLast((e) => e.type === "todos")?.items || session?.todos || [];
  const set = (key: string, value: unknown) =>
    setForm((old) => ({ ...old, [key]: value }));
  function field(
    key: string,
    label: string,
    kind = "text",
    hint = "",
    rows = 4,
  ) {
    return (
      <label className="field" key={key}>
        <span>{label}</span>
        {kind === "area" ? (
          <textarea
            aria-label={label}
            className={key.endsWith("JSON") ? "json-editor" : ""}
            rows={rows}
            value={form[key] || ""}
            onChange={(e) => set(key, e.target.value)}
          />
        ) : (
          <input
            aria-label={label}
            type={kind}
            autoComplete={kind === "password" ? "new-password" : undefined}
            placeholder={
              key === "apiKey"
                ? form.hasKey
                  ? "留空保留现有密钥"
                  : "输入 API Key"
                : key === "model"
                  ? "服务商提供的完整模型名"
                  : ""
            }
            value={form[key] ?? ""}
            onChange={(e) =>
              set(
                key,
                kind === "number"
                  ? e.target.value === "" && key === "temperature"
                    ? null
                    : Number(e.target.value)
                  : e.target.value,
              )
            }
          />
        )}
        {hint && <small>{hint}</small>}
      </label>
    );
  }
  async function save() {
    setBusy(true);
    try {
      const c = await api(
        "/settings",
        post("PUT", {
          ...form,
          toolPermissions: config?.toolPermissions || {},
          extraBody: JSON.parse(form.extraJSON || "{}"),
          mcpServers: JSON.parse(form.mcpJSON || "{}"),
          hooks: JSON.parse(form.hooksJSON || "{}"),
          permissionRules: JSON.parse(
            form.policyJSON || '{"allow":[],"deny":[],"ask":[]}',
          ),
          microCompact: JSON.parse(form.microJSON || "{}"),
          fallbackModels: JSON.parse(form.fallbackJSON || "[]"),
          jsonSchema: form.schemaJSON?.trim()
            ? JSON.parse(form.schemaJSON)
            : null,
        }),
      );
      setConfig(c);
      setForm({ ...form, ...c, apiKey: "" });
      notify("设置已保存");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function savePermission(patch: Data) {
    setPermissionBusy(true);
    try {
      const policy = await api("/permissions", post("PATCH", patch));
      setConfig((old) => ({ ...old, ...policy }));
      setTools((old) => (old ? { ...old, ...policy } : old));
      notify("权限已保存，立即生效");
    } catch (error) {
      fail(error);
    } finally {
      setPermissionBusy(false);
    }
  }
  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || run || busy || !session) return;
    if (!config?.model || !config?.hasKey) {
      setTab("connection");
      setPanel("settings");
      notify("请先完成模型连接配置");
      return;
    }
    setBusy(true);
    try {
      const r = await api(
        `/sessions/${session.id}/runs`,
        post("POST", { message: text }),
      );
      setSession((s) =>
        s
          ? {
              ...s,
              messages: [
                ...s.messages,
                {
                  id: "local-" + Date.now(),
                  role: "user",
                  content: [{ type: "text", text }],
                  timestamp: new Date().toISOString(),
                },
              ],
            }
          : s,
      );
      setDraft("");
      if (composer.current) composer.current.style.height = "auto";
      follow.current = true;
      setRun(r.runId);
      refreshList().catch(fail);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function exportJSON() {
    if (!session) return;
    const s = await api("/sessions/" + session.id);
    const url = URL.createObjectURL(
      new Blob([pretty(s)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = s.title + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const time = (date: string) =>
    new Date(date).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  function renderBlocks(blocks: Data[], human = false) {
    return blocks.map((b, i) =>
      b.type === "text" ? (
        human ? (
          <p className="user-text" key={i}>
            {b.text}
          </p>
        ) : (
          <Markdown key={i} text={b.text} />
        )
      ) : b.type === "tool_use" ? (
        <ToolCard
          key={b.id}
          call={b}
          result={results.get(b.id)}
          running={!!run}
        />
      ) : b.type === "thinking" ? (
        <details className="thinking" key={i}>
          <summary>思考过程</summary>
          <p>{b.thinking}</p>
        </details>
      ) : null,
    );
  }

  if (authorized === null)
    return (
      <div className="loading-page">
        <div className="brand-symbol">
          <img src="/brand/hedgehog-192.png" alt="刺猬" />
        </div>
        <LoaderCircle className="spin" />
        正在连接工作台
      </div>
    );
  if (!authorized && authInfo.mode === "kemi")
    return (
      <main className="login-page">
        <section className="login-decoration">
          <div className="orb" />
          <div className="login-mark">AGENT WORKBENCH</div>
          <h1>
            从一句话，
            <br />
            开始一件事。
          </h1>
          <p>
            连接模型、上下文与工具。
            <br />
            让每一步执行，都清晰可见。
          </p>
        </section>
        <section className="login-card">
          <div className="login-logo">
            <div className="brand-symbol">
              <img src="/brand/hedgehog-192.png" alt="刺猬" />
            </div>
            对话工坊
          </div>
          <div className="eyebrow">KEMI ACCOUNT</div>
          <h2>{authInfo.setupRequired ? "绑定你的 KEMI 账号" : "欢迎回来"}</h2>
          <p>
            {authInfo.setupRequired
              ? "此私人工作台尚未绑定所有者。请使用私下提供的首次绑定链接，在 KEMI 完成账号授权。"
              : "使用 KEMI 账号登录，继续你的工作。仅获授权的账号可以进入此工作台。"}
          </p>
          {loginError && (
            <p className="error-text" role="alert">
              {loginError}
            </p>
          )}
          <button
            className="primary login-submit kemi-login"
            disabled={authInfo.setupRequired}
            onClick={() =>
              window.location.assign(authInfo.loginURL || "/oauth/login")
            }
          >
            <ShieldCheck size={19} />用 KEMI 账号登录
          </button>
          <div className="login-foot">
            <LockKeyhole size={13} />
            账号授权在 KEMI 完成，本站不收集账号密码
          </div>
        </section>
      </main>
    );
  if (!authorized)
    return (
      <main className="login-page">
        <section className="login-decoration">
          <div className="orb" />
          <div className="login-mark">AGENT WORKBENCH</div>
          <h1>
            从一句话，
            <br />
            开始一件事。
          </h1>
          <p>
            连接模型、上下文与工具。
            <br />
            让每一步执行，都清晰可见。
          </p>
        </section>
        <form
          className="login-card"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setLoginError("");
            try {
              await api("/login", post("POST", { password }));
              setAuthorized(true);
              setPassword("");
              await init();
            } catch (error) {
              setLoginError((error as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="login-logo">
            <div className="brand-symbol">
              <img src="/brand/hedgehog-192.png" alt="刺猬" />
            </div>
            对话工坊
          </div>
          <div className="eyebrow">YOUR PERSONAL WORKSPACE</div>
          <h2>欢迎回来</h2>
          <p>输入工作台登录口令，继续你的工作。</p>
          <label className="field">
            <span>登录口令</span>
            <div className="password-field">
              <LockKeyhole size={18} />
              <input
                autoComplete="current-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入你的登录口令"
              />
            </div>
          </label>
          {loginError && (
            <p className="error-text" role="alert">
              {loginError}
            </p>
          )}
          <button className="primary login-submit" disabled={busy}>
            {busy ? (
              <LoaderCircle size={18} className="spin" />
            ) : (
              <ShieldCheck size={18} />
            )}
            进入工作台
          </button>
          <div className="login-foot">
            <LockKeyhole size={13} />
            这是你的私人智能体工作空间
          </div>
        </form>
      </main>
    );

  return (
    <div className="workbench">
      {mobile && (
        <button
          className="sidebar-shade"
          aria-label="关闭会话菜单"
          onClick={() => setMobile(false)}
        />
      )}
      <aside className={"sidebar " + (mobile ? "mobile-open" : "")}>
        <div className="sidebar-brand">
          <div className="brand-symbol">
            <img src="/brand/hedgehog-192.png" alt="刺猬" />
          </div>
          <div>
            <strong>对话工坊</strong>
            <small>AGENT WORKBENCH · {version}</small>
          </div>
        </div>
        <a
          href={`/evals/#implementation/v${version[0]}`}
          target="_blank"
          rel="noreferrer"
          style={{ padding: "8px 12px", fontSize: 12, color: "var(--muted)" }}
        >
          源码来源 · 自行补充 · 网页差异 ↗
        </a>
        <button className="new-chat" onClick={() => create().catch(fail)}>
          <Plus size={18} />
          开启新对话
        </button>
        <div className="session-search">
          <Search size={15} />
          <input
            aria-label="搜索对话"
            placeholder="搜索对话"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="sidebar-label">
          最近对话 <span>{sessions.length}</span>
        </div>
        <nav className="session-list" aria-label="会话列表">
          {sessions
            .filter((s) => s.title.toLowerCase().includes(search.toLowerCase()))
            .map((s) => (
              <button
                className={
                  "session-item " + (s.id === session?.id ? "selected" : "")
                }
                key={s.id}
                onClick={() => open(s.id).catch(fail)}
              >
                <MessageSquare size={16} />
                <span>{s.title}</span>
                {s.activeRun && <LoaderCircle className="spin" size={13} />}
              </button>
            ))}
        </nav>
        <div className="sidebar-bottom">
          {authInfo.user && (
            <div className="account-row">
              <ShieldCheck size={15} />
              <span>{authInfo.user.name}</span>
              <small>KEMI</small>
            </div>
          )}
          <div className="workspace-card">
            <span className="workspace-icon">
              <Layers size={18} />
            </span>
            <div>
              <strong>我的工作空间</strong>
              <small title={config?.workspace}>
                {config?.workspace?.split("/").filter(Boolean).at(-1) ||
                  "workspace"}
              </small>
            </div>
            <ShieldCheck size={15} />
          </div>
          <div className="sidebar-actions">
            <button onClick={() => setPanel("memory")}>
              <BookOpen size={17} />
              项目记忆
            </button>
            <button onClick={() => setPanel("tools")}>
              <Wrench size={17} />
              工具与技能
            </button>
            <button onClick={() => setPanel("settings")}>
              <Settings2 size={17} />
              设置
            </button>
            <Icon
              title="退出登录"
              onClick={() =>
                api("/logout", post("POST", {}))
                  .then(() => {
                    setAuthorized(false);
                    setRun(null);
                    setSession(null);
                  })
                  .catch(fail)
              }
            >
              <LogOut size={16} />
            </Icon>
          </div>
        </div>
      </aside>
      <main className="chat-main">
        <header className="chat-header">
          <div className="header-title">
            <Icon
              title="打开会话菜单"
              className="mobile-only"
              onClick={() => setMobile(true)}
            >
              <Menu size={19} />
            </Icon>
            <span className="header-crumb">
              工作空间 <span>/</span>
            </span>
            <strong>{session?.title || "新对话"}</strong>
          </div>
          <div className="header-actions">
            <span className={"run-state " + (run ? "working" : "")}>
              <span />
              {run ? (permissions.length ? "等待批准" : "正在处理") : "就绪"}
            </span>
            <Icon title="查看请求与上下文" onClick={() => setPanel("requests")}>
              <Braces size={18} />
            </Icon>
            <div className="more-wrapper">
              <Icon title="会话操作" onClick={() => setMore(!more)}>
                <MoreHorizontal size={20} />
              </Icon>
              {more && (
                <div className="dropdown">
                  <button
                    disabled={!!run}
                    onClick={() => {
                      const title = prompt("对话名称", session?.title);
                      if (title && session)
                        api("/sessions/" + session.id, post("PATCH", { title }))
                          .then((s) => {
                            setSession(s);
                            refreshList();
                          })
                          .catch(fail);
                      setMore(false);
                    }}
                  >
                    <Pencil size={15} />
                    重命名
                  </button>
                  <button onClick={() => exportJSON().catch(fail)}>
                    <Download size={15} />
                    导出会话 JSON
                  </button>
                  <button
                    onClick={() =>
                      session &&
                      api("/sessions/" + session.id + "/fork", post("POST", {}))
                        .then(async (s) => {
                          await refreshList();
                          await open(s.id);
                        })
                        .catch(fail)
                    }
                  >
                    <GitBranch size={15} />
                    创建会话分支
                  </button>
                  <button
                    className="danger"
                    disabled={!!run}
                    onClick={async () => {
                      if (
                        session &&
                        confirm("删除这段会话？此操作无法撤销。")
                      ) {
                        await api("/sessions/" + session.id, {
                          method: "DELETE",
                        });
                        const list = await refreshList();
                        if (list.length) await open(list[0].id);
                        else await create();
                      }
                      setMore(false);
                    }}
                  >
                    <Trash2 size={15} />
                    删除对话
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        <div
          className="chat-scroll"
          onScroll={(e) => {
            const t = e.currentTarget;
            follow.current =
              t.scrollHeight - t.scrollTop - t.clientHeight < 160;
          }}
        >
          {!messages.some((m) => !m.meta) ? (
            <section className="welcome">
              <div className="welcome-badge">
                <Sparkles size={14} />
                一个清晰的起点，无限种可能
              </div>
              <div className="welcome-emblem">
                <div className="emblem-core">
                  <img
                    className="welcome-mascot"
                    src="/brand/hedgehog-512.png"
                    alt="刺猬助手"
                  />
                </div>
                <span className="emblem-dot one" />
                <span className="emblem-dot two" />
              </div>
              <h1>把想法，变成下一步。</h1>
              <p>从理解问题到调用工具，和你的智能体一起完成工作。</p>
              <div className="suggestion-grid">
                {suggestions.map((s) => (
                  <button
                    className="suggestion"
                    key={s.title}
                    onClick={() => {
                      setDraft(s.text);
                      composer.current?.focus();
                    }}
                  >
                    <span className={"suggestion-icon " + s.color}>
                      <s.icon size={20} />
                    </span>
                    <strong>{s.title}</strong>
                    <span>{s.text}</span>
                    <ArrowUpRight size={16} className="suggestion-corner" />
                  </button>
                ))}
              </div>
              <div className="welcome-note">
                <ShieldCheck size={14} />
                {config?.permissionMode === "auto"
                  ? "当前自动允许工具执行，可在“工具与技能”中修改权限"
                  : config?.permissionMode === "readOnly"
                    ? "当前只读模式，文件修改与终端执行已禁用"
                    : "工具按你的权限设置执行，可在“工具与技能”中修改"}
              </div>
            </section>
          ) : (
            <div className="conversation">
              {messages
                .filter(
                  (m) =>
                    !m.meta &&
                    !m.content.every((b: Data) => b.type === "tool_result"),
                )
                .map((m) => (
                  <article className={"message " + m.role} key={m.id}>
                    <div className="message-avatar">
                      {m.role === "user" ? (
                        "你"
                      ) : (
                        <img src="/brand/hedgehog-64.png" alt="刺猬助手" />
                      )}
                    </div>
                    <div className="message-body">
                      <div className="message-author">
                        {m.role === "user" ? "你" : "Agent"}
                        <time>{time(m.timestamp)}</time>
                      </div>
                      {renderBlocks(m.content, m.role === "user")}
                      {m.role === "assistant" && (
                        <div className="message-actions">
                          <CopyText
                            text={m.content
                              .filter((b: Data) => b.type === "text")
                              .map((b: Data) => b.text)
                              .join("\n")}
                          />
                          {m.partial && <span>响应已中断</span>}
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              {streaming && (
                <article className="message assistant live">
                  <div className="message-avatar">
                    <img src="/brand/hedgehog-64.png" alt="刺猬助手" />
                  </div>
                  <div className="message-body">
                    <div className="message-author">
                      Agent <span className="live-indicator">生成中</span>
                    </div>
                    {liveText ? (
                      <Markdown text={liveText} />
                    ) : (
                      <div className="typing">
                        <i />
                        <i />
                        <i />
                      </div>
                    )}
                    {liveCalls.map((c: Data) => (
                      <ToolCard
                        key={c.id}
                        call={c}
                        result={results.get(c.id)}
                        running
                      />
                    ))}
                  </div>
                </article>
              )}
              {lastError && (
                <div className="error-banner">
                  <CircleAlert size={18} />
                  <div>
                    <strong>本次处理遇到问题</strong>
                    <p>{lastError.message}</p>
                  </div>
                </div>
              )}
            </div>
          )}
          <div ref={bottom} />
        </div>
        <div className="composer-area">
          {todos.length > 0 && (
            <details className="todo-strip">
              <summary>
                <Layers size={14} />
                任务计划
                <span>
                  {todos.filter((t) => t.status === "completed").length} /{" "}
                  {todos.length}
                </span>
                <ChevronDown size={14} />
              </summary>
              <div>
                {todos.map((t, i) => (
                  <p key={i} className={t.status}>
                    {t.status === "completed" ? (
                      <Check size={14} />
                    ) : (
                      <span className="todo-circle" />
                    )}
                    {t.text}
                  </p>
                ))}
              </div>
            </details>
          )}
          {permissions.map((p) => (
            <section
              className="permission-card"
              key={p.id}
              aria-label="工具权限确认"
            >
              <div>
                <ShieldCheck size={20} />
                <strong>需要你的批准</strong>
                <span>{p.tool}</span>
              </div>
              <pre>{pretty(p.input)}</pre>
              {p.tool === "Bash" && <p>命令使用服务进程的系统权限执行。</p>}
              <div className="permission-actions">
                {[
                  ["deny", "拒绝"],
                  ["session", "本次任务允许该工具"],
                  ["once", "允许一次"],
                ].map(([decision, label]) => (
                  <button
                    className={decision === "once" ? "primary" : ""}
                    key={decision}
                    onClick={() =>
                      api(
                        "/runs/" + run + "/permissions",
                        post("POST", { id: p.id, decision }),
                      ).catch(fail)
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>
          ))}
          {events
            .filter(
              (e) =>
                e.type === "question" &&
                e.runId === run &&
                !events.some(
                  (a) => a.type === "question_answer" && a.id === e.id,
                ),
            )
            .map((e) => (
              <QuestionCard key={e.id} event={e} run={run} fail={fail} />
            ))}
          <form className="composer" onSubmit={send}>
            <textarea
              ref={composer}
              aria-label="输入消息"
              rows={2}
              value={draft}
              placeholder={
                run
                  ? "任务正在执行，你可以先写下一条消息…"
                  : "描述你的问题，或告诉 Agent 要完成的工作…"
              }
              onChange={(e) => {
                setDraft(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height =
                  Math.min(e.target.scrollHeight, 200) + "px";
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="composer-toolbar">
              <div className="composer-options">
                <button
                  type="button"
                  className="model-selector"
                  onClick={() => {
                    setTab("connection");
                    setPanel("settings");
                  }}
                >
                  <Sparkles size={14} />
                  {config?.model || "连接你的模型"}
                  <ChevronDown size={13} />
                </button>
                <span className="composer-divider" />
                <button type="button" onClick={() => setPanel("tools")}>
                  <Wrench size={14} />
                  <span>工具</span>
                </button>
              </div>
              <div className="composer-send">
                <span className="enter-hint">Enter 发送</span>
                {run ? (
                  <button
                    type="button"
                    className="stop-button"
                    aria-label="停止任务"
                    onClick={() =>
                      api("/runs/" + run + "/stop", post("POST", {})).catch(
                        fail,
                      )
                    }
                  >
                    <Square size={16} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="send-button"
                    type="submit"
                    aria-label="发送消息"
                    disabled={!draft.trim() || busy}
                  >
                    {busy ? (
                      <LoaderCircle className="spin" size={18} />
                    ) : (
                      <Send size={18} />
                    )}
                  </button>
                )}
              </div>
            </div>
          </form>
          <div className="composer-footer">
            <span>Agent 可能出错，请核对重要结果。</span>
            <button onClick={() => setPanel("requests")}>
              {context
                ? `上下文约 ${(context.estimatedTokens / 1000).toFixed(1)}k / ${(context.contextTokens / 1000).toFixed(0)}k`
                : "每一步，都有迹可循"}
              <Braces size={12} />
            </button>
          </div>
        </div>
      </main>
      {toast && !panel && (
        <div className="toast" role="status">
          <CircleAlert size={16} />
          {toast}
        </div>
      )}
      {panel && (
        <dialog
          className="panel-dialog"
          ref={dialog}
          onCancel={() => setPanel(null)}
          onClick={(e) => {
            if (e.target === dialog.current) setPanel(null);
          }}
        >
          <div className="panel-shell">
            {toast && (
              <div className="toast" role="status">
                <CircleAlert size={16} />
                {toast}
              </div>
            )}
            <div className="panel-header">
              <div>
                <span className="eyebrow">WORKSPACE</span>
                <h2>
                  {
                    {
                      settings: "运行设置",
                      tools: "工具与技能",
                      memory: "项目记忆",
                      requests: "执行记录",
                    }[panel]
                  }
                </h2>
              </div>
              <Icon title="关闭面板" onClick={() => setPanel(null)}>
                <X size={20} />
              </Icon>
            </div>
            {panel === "settings" && (
              <>
                <div className="panel-tabs">
                  {[
                    ["connection", "模型连接"],
                    ["agent", "智能体"],
                    ["extensions", "MCP 与 Hook"],
                  ].map(([key, label]) => (
                    <button
                      className={tab === key ? "active" : ""}
                      key={key}
                      onClick={() => setTab(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="panel-content">
                  {tab === "connection" && (
                    <>
                      <div className="section-intro">
                        <Settings2 size={25} />
                        <h3>连接你的模型</h3>
                        <p>
                          支持 OpenAI Chat Completions 兼容接口与 Anthropic
                          Messages。
                        </p>
                      </div>
                      <label className="field">
                        <span>接口协议</span>
                        <select
                          aria-label="接口协议"
                          value={form.provider || "openai"}
                          onChange={(e) => {
                            const provider = e.target.value;
                            setForm({
                              ...form,
                              provider,
                              baseURL: [
                                "https://api.openai.com/v1",
                                "https://api.anthropic.com/v1",
                              ].includes(form.baseURL)
                                ? provider === "anthropic"
                                  ? "https://api.anthropic.com/v1"
                                  : "https://api.openai.com/v1"
                                : form.baseURL,
                              apiKey: "",
                              hasKey: false,
                            });
                          }}
                        >
                          <option value="openai">
                            OpenAI 兼容 · Chat Completions
                          </option>
                          <option value="anthropic">
                            Anthropic · Messages
                          </option>
                        </select>
                      </label>
                      {field(
                        "baseURL",
                        "Base URL",
                        "url",
                        "填写基础地址，程序会补充对应接口端点。",
                      )}
                      {field("model", "模型名称")}
                      {field(
                        "apiKey",
                        form.hasKey ? "API Key · 已配置" : "API Key",
                        "password",
                        "密钥仅在服务端加密保存，不进入浏览器存储、对话或请求记录。",
                      )}
                      <div className="field-row">
                        {field("maxTokens", "输出 Token 上限", "number")}
                        {field("temperature", "Temperature（可选）", "number")}
                      </div>
                      {field(
                        "extraJSON",
                        "附加请求参数 JSON",
                        "area",
                        "例如 reasoning_effort。不能覆盖 messages、tools、model 等核心字段。",
                        5,
                      )}
                    </>
                  )}
                  {tab === "agent" && (
                    <>
                      {field(
                        "workspace",
                        "工作目录",
                        "text",
                        "文件工具限制在此目录内；终端命令通过审批后使用服务进程权限。",
                      )}
                      {field(
                        "systemPrompt",
                        "追加系统提示词",
                        "area",
                        "项目约定也会从 CLAUDE.md、AGENTS.md 和记忆文件加载。",
                        6,
                      )}
                      <label className="field">
                        <span>工具权限</span>
                        <select
                          aria-label="工具权限"
                          value={form.permissionMode || "ask"}
                          onChange={(e) =>
                            set("permissionMode", e.target.value)
                          }
                        >
                          <option value="ask">
                            {webBase === "/v3"
                              ? "原生 Prompt · 工具执行由原生审批"
                              : "标准 · 修改与终端操作需批准"}
                          </option>
                          <option value="auto">
                            自动允许 · 默认免审批执行工具
                          </option>
                          <option value="readOnly">
                            只读 · 拒绝修改与终端操作
                          </option>
                        </select>
                      </label>
                      <div className="field-row">
                        {field(
                          "maxTurns",
                          "最大模型轮次",
                          "number",
                          "0 表示不设置 maxTurns。",
                        )}
                        <p className="muted">
                          {webBase === "/v3"
                            ? "Claw Code 使用原生循环和工具执行顺序；不启用 2.0 的流式调度器。"
                            : "原始流式调度不设固定并发上限；批处理默认并发 10 个，可通过 CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY 设置。"}
                        </p>
                      </div>
                      {field(
                        "contextTokens",
                        "上下文预算",
                        "number",
                        "按模型实际窗口设置；触发判断使用字符估算。",
                      )}
                      {[
                        [
                          "autoCompact",
                          "自动压缩上下文",
                          "保留原始存档，使用摘要与近期消息继续。",
                        ],
                        [
                          "streamingTools",
                          "流式工具执行",
                          "Anthropic 完整工具块到达后可启动；OpenAI 收齐调用后启动。",
                        ],
                      ]
                        .filter(
                          ([key]) =>
                            webBase !== "/v3" || key !== "streamingTools",
                        )
                        .map(([key, title, text]) => (
                          <label className="toggle-field" key={key}>
                            <span>
                              <strong>{title}</strong>
                              <small>{text}</small>
                            </span>
                            <input
                              type="checkbox"
                              checked={!!form[key]}
                              onChange={(e) => set(key, e.target.checked)}
                            />
                          </label>
                        ))}
                      {webBase !== "/v3" &&
                        field(
                          "schemaJSON",
                          "结构化输出 Schema（可选）",
                          "area",
                          "留空不启用 StructuredOutput 工具与对应 Stop Hook。",
                          5,
                        )}
                    </>
                  )}
                  {tab === "extensions" && (
                    <>
                      {field(
                        "mcpJSON",
                        "MCP 服务配置",
                        "area",
                        '按服务名分组，支持 stdio（command / args / env）和 HTTP（url / headers）。传统 SSE 可设置 type: "sse"。',
                        12,
                      )}
                      <details className="config-example">
                        <summary>查看 MCP 配置结构</summary>
                        <pre>
                          {pretty({
                            shop: {
                              url: "https://your-mcp-server.example/mcp",
                              headers: {},
                            },
                            local: {
                              disabled: true,
                              command: "node",
                              args: ["/absolute/path/server.mjs"],
                            },
                          })}
                        </pre>
                      </details>
                      {field(
                        "hooksJSON",
                        webBase === "/v3"
                          ? "原生 Hook 配置（以 Claw 支持事件为准）"
                          : "Hook 生命周期配置",
                        "area",
                        "默认为空；支持 command、prompt、agent、http。不自动添加业务检查。",
                        10,
                      )}
                      {webBase !== "/v3" && (
                        <>
                          {field(
                            "policyJSON",
                            "命令与路径权限规则",
                            "area",
                            'deny 优先；例如 {"deny":["Bash(rm *)"],"ask":[],"allow":["Read(src/**)"]}。网页适配器使用 glob 匹配，完整差异见说明页。',
                            6,
                          )}
                          {field(
                            "microJSON",
                            "微压缩配置",
                            "area",
                            "沿用源码默认：关闭，空闲 60 分钟，保留最近 5 个工具结果。",
                            5,
                          )}
                          {field(
                            "fallbackJSON",
                            "模型回退顺序",
                            "area",
                            "模型名称的 JSON 数组；为空时不切换模型。",
                            3,
                          )}
                          <label>
                            <input
                              type="checkbox"
                              checked={form.sessionMemory !== false}
                              onChange={(e) =>
                                set("sessionMemory", e.target.checked)
                              }
                            />
                            后台 Session Memory
                          </label>
                          <label>
                            <input
                              type="checkbox"
                              checked={form.contextCollapse !== false}
                              onChange={(e) =>
                                set("contextCollapse", e.target.checked)
                              }
                            />
                            旧工具结果转存并保留读取路径
                          </label>
                        </>
                      )}
                      <details className="config-example">
                        <summary>查看 command Hook 配置结构</summary>
                        <pre>
                          {pretty({
                            Stop: [
                              {
                                hooks: [
                                  {
                                    type: "command",
                                    command: "python3 /absolute/path/check.py",
                                    timeout: 30,
                                  },
                                ],
                              },
                            ],
                          })}
                        </pre>
                        <p>
                          脚本从 stdin 接收事件 JSON。decision:block
                          要求补做；continue:false 终止自动续跑。由 Hook
                          自行控制重试条件。
                        </p>
                      </details>
                    </>
                  )}
                </div>
                <div className="panel-footer">
                  <span>
                    {run ? "任务运行中，停止后可修改" : "设置对后续任务生效"}
                  </span>
                  <button
                    className="primary"
                    onClick={save}
                    disabled={busy || !!run}
                  >
                    {busy ? (
                      <LoaderCircle className="spin" size={16} />
                    ) : (
                      <Save size={16} />
                    )}
                    保存设置
                  </button>
                </div>
              </>
            )}
            {panel === "tools" && (
              <div className="panel-content">
                <p className="panel-description">
                  实际工具定义随模型请求发送。声明并发安全的工具可以并行执行。
                </p>
                {!tools ? (
                  <div className="empty-panel">
                    <LoaderCircle className="spin" />
                    正在加载工具与 MCP 服务…
                  </div>
                ) : (
                  <>
                    <label className="field permission-mode">
                      <span>整体权限模式</span>
                      <select
                        aria-label="整体权限模式"
                        value={tools.permissionMode || "ask"}
                        disabled={permissionBusy}
                        onChange={(e) =>
                          savePermission({ mode: e.target.value })
                        }
                      >
                        <option value="ask">
                          {webBase === "/v3"
                            ? "原生 Prompt · 工具执行由原生审批"
                            : "标准 · 修改与终端操作需批准"}
                        </option>
                        <option value="auto">
                          自动允许 · 默认免审批执行工具
                        </option>
                        <option value="readOnly">
                          只读 · 拒绝修改与终端操作
                        </option>
                      </select>
                    </label>
                    <p className="permission-help">
                      修改后立即保存，对等待批准的调用及后续调用生效。单个工具的设置优先于整体默认；只读模式始终禁止修改与终端操作。
                    </p>
                    <div className="section-heading">
                      可用工具 <span>{tools.tools.length}</span>
                    </div>
                    {tools.tools.map((t: Data) => (
                      <details className="registry-tool" key={t.name}>
                        <summary>
                          <Wrench size={16} />
                          <strong>{t.name}</strong>
                          <select
                            className="tool-permission"
                            aria-label={`${t.name} 的权限`}
                            value={
                              tools.permissionMode === "readOnly" && t.dangerous
                                ? "readonly"
                                : tools.toolPermissions?.[t.name] || "default"
                            }
                            disabled={
                              permissionBusy ||
                              (tools.permissionMode === "readOnly" &&
                                t.dangerous)
                            }
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                            onChange={(e) =>
                              savePermission({
                                tool: {
                                  name: t.name,
                                  decision: e.target.value,
                                },
                              })
                            }
                          >
                            <option value="default">
                              跟随默认 ·{" "}
                              {tools.permissionMode === "auto" || !t.dangerous
                                ? "自动允许"
                                : "需批准"}
                            </option>
                            <option value="allow">自动允许</option>
                            <option value="ask">每次询问</option>
                            <option value="deny">拒绝执行</option>
                            {tools.permissionMode === "readOnly" &&
                              t.dangerous && (
                                <option value="readonly">
                                  只读模式 · 已禁止
                                </option>
                              )}
                          </select>
                        </summary>
                        <p>{t.description}</p>
                        <div className="field-label">
                          并发安全：{t.safe ? "是" : "否"}
                        </div>
                        <pre>{pretty(t.schema)}</pre>
                      </details>
                    ))}
                    <div className="section-heading">
                      MCP 连接{" "}
                      <Icon
                        title="刷新工具列表"
                        onClick={() => {
                          setTools(null);
                          api("/tools").then(setTools).catch(fail);
                        }}
                      >
                        <RefreshCw size={15} />
                      </Icon>
                    </div>
                    {tools.mcp.length ? (
                      tools.mcp.map((m: Data) => (
                        <div className="mcp-status" key={m.name}>
                          <strong>{m.name}</strong>
                          <span>
                            {m.connected ? `${m.tools} 个工具` : m.error}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="empty-box">
                        还没有配置 MCP 服务。
                        <button
                          onClick={() => {
                            setTab("extensions");
                            setPanel("settings");
                          }}
                        >
                          去配置
                        </button>
                      </div>
                    )}
                    <div className="section-heading">
                      已安装技能 <span>{tools.skills.length}</span>
                    </div>
                    {tools.skills.length ? (
                      tools.skills.map((s: Data) => (
                        <div className="skill-item" key={s.name}>
                          <BookOpen size={18} />
                          <div>
                            <strong>{s.name}</strong>
                            <p>{s.description}</p>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="empty-box">
                        把技能放在工作目录的
                        .claude/skills/技能名/SKILL.md，后续任务会发现并按需调用。
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            {panel === "memory" && (
              <>
                <div className="panel-content">
                  <p className="panel-description">
                    这些项目文件在任务开始时加载，与 messages
                    中的会话历史分别管理。
                  </p>
                  <label className="field">
                    <span>项目文件</span>
                    <select
                      aria-label="项目文件"
                      value={memoryIndex}
                      onChange={(e) => setMemoryIndex(Number(e.target.value))}
                    >
                      {memory.map((m, i) => (
                        <option value={i} key={m.name}>
                          {m.name}
                          {m.exists ? "" : "（未创建）"}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>文件内容</span>
                    <textarea
                      className="json-editor"
                      rows={22}
                      value={memory[memoryIndex]?.content || ""}
                      onChange={(e) =>
                        setMemory((old) =>
                          old.map((m, i) =>
                            i === memoryIndex
                              ? { ...m, content: e.target.value }
                              : m,
                          ),
                        )
                      }
                      placeholder="记录项目约定、常用命令和需要长期保留的知识…"
                    />
                  </label>
                </div>
                <div className="panel-footer">
                  <span>保存到当前工作目录</span>
                  <button
                    className="primary"
                    disabled={!memory.length || !!run}
                    onClick={() =>
                      api("/memory", post("PUT", memory[memoryIndex]))
                        .then(() => notify("项目文件已保存"))
                        .catch(fail)
                    }
                  >
                    <Save size={16} />
                    保存文件
                  </button>
                </div>
              </>
            )}
            {panel === "requests" && (
              <>
                <div className="panel-tabs">
                  {[
                    ["requests", "模型请求"],
                    ["context", "当前上下文"],
                    ["events", "事件记录"],
                  ].map(([key, title]) => (
                    <button
                      key={key}
                      className={requestTab === key ? "active" : ""}
                      onClick={() => setRequestTab(key)}
                    >
                      {title}
                    </button>
                  ))}
                </div>
                <div className="panel-content">
                  {requestTab === "requests" && (
                    <>
                      <p className="panel-description">
                        模型的实际请求体；不包含 API Key 或认证请求头。
                      </p>
                      {requests.length ? (
                        requests.map((r, i) => (
                          <details className="request-card" key={r.requestId}>
                            <summary>
                              <Braces size={16} />
                              <strong>请求 {i + 1}</strong>
                              <span>主循环第 {r.turn} 轮</span>
                              <ChevronDown size={15} />
                            </summary>
                            <div className="request-meta">
                              <span>{r.request.model}</span>
                              <span>{time(r.at)}</span>
                              <CopyText text={pretty(r.request)} />
                            </div>
                            <pre>{pretty(r.request)}</pre>
                          </details>
                        ))
                      ) : (
                        <div className="empty-panel">
                          <Braces size={30} />
                          <h3>还没有模型请求</h3>
                          <p>
                            开始对话后，在这里检查 system、messages 和 tools。
                          </p>
                        </div>
                      )}
                    </>
                  )}
                  {requestTab === "context" && (
                    <>
                      <div className="stats-row">
                        <div>
                          <strong>{session?.messages.length || 0}</strong>
                          <span>存档消息</span>
                        </div>
                        <div>
                          <strong>
                            {session?.usage.input?.toLocaleString() || 0}
                          </strong>
                          <span>输入 Token</span>
                        </div>
                        <div>
                          <strong>
                            {session?.usage.output?.toLocaleString() || 0}
                          </strong>
                          <span>输出 Token</span>
                        </div>
                      </div>
                      {session?.compacted && (
                        <details className="request-card">
                          <summary>
                            <Layers size={16} />
                            <strong>当前压缩摘要</strong>
                          </summary>
                          <pre>{session.compacted.summary}</pre>
                        </details>
                      )}
                      <div className="section-heading">
                        原始消息{" "}
                        <CopyText text={pretty(session?.messages || [])} />
                      </div>
                      <pre className="raw-history">
                        {pretty(session?.messages || [])}
                      </pre>
                      <button
                        className="secondary"
                        disabled={!!run || !session?.messages.length}
                        onClick={() =>
                          session &&
                          api(
                            "/sessions/" + session.id + "/compact",
                            post("POST", {}),
                          )
                            .then((r) => {
                              setRun(r.runId);
                              setPanel(null);
                            })
                            .catch(fail)
                        }
                      >
                        <Layers size={16} />
                        手动压缩上下文
                      </button>
                    </>
                  )}
                  {requestTab === "events" && (
                    <>
                      {events
                        .filter(
                          (e) =>
                            !["text_delta", "thinking_delta"].includes(e.type),
                        )
                        .map((e, i) => (
                          <details className="event-card" key={i}>
                            <summary>
                              <span
                                className={
                                  "event-dot " +
                                  (e.type === "error" ? "red" : "")
                                }
                              />
                              <strong>{e.type}</strong>
                              <time>{time(e.at)}</time>
                            </summary>
                            <pre>{pretty(e)}</pre>
                          </details>
                        ))}
                      {!events.length && (
                        <div className="empty-panel">
                          <Layers size={30} />
                          <p>执行过程将在这里按时间记录。</p>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </dialog>
      )}
    </div>
  );
}
