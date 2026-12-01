import { useState, useRef, useEffect } from "react";
import { engine } from "../engine";
import { useSettings, updateSettings } from "../settings";
import {
  callGemini,
  testGeminiKey,
  type AgentRunContext,
  type GeminiMessage,
  type GeminiPart,
  type PendingToolCall,
} from "../gemini";

interface ExecutedTool {
  name: string;
  args: Record<string, any>;
  result: string;
  ok: boolean;
}

interface RecordedToolResponse {
  toolId: string;
  callId?: string;
  name: string;
  response: Record<string, any>;
}

interface ChatItem {
  id: string;
  sender: "user" | "agent" | "system";
  text?: string;
  pendingTools?: PendingToolCall[];
  executedTools?: ExecutedTool[];
  rawModelParts?: GeminiPart[];
  toolResponses?: RecordedToolResponse[];
}

interface PersistedSession {
  chat: ChatItem[];
  apiHistory: GeminiMessage[];
}

const STORAGE_KEY = "jard.agent.chat.v1";

function welcomeItem(): ChatItem {
  return {
    id: "welcome",
    sender: "agent",
    text: "أهلاً بك! أنا وكيل جَرد الذكي (Jard Agent). يمكنني مساعدتك في تنظيم ملفات جهازك، تثبيت البرامج وتجهيز بيئة التطوير مثل Node.js، أو إنشاء مشاريع ومواقع ويب خفيفة. كل خطوة تتطلب موافقتك الصريحة قبل التنفيذ.",
  };
}

function defaultSession(): PersistedSession {
  return { chat: [welcomeItem()], apiHistory: [] };
}

function loadSession(): PersistedSession {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultSession();
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (!Array.isArray(parsed.chat) || parsed.chat.length === 0) {
      return defaultSession();
    }
    return {
      chat: parsed.chat,
      apiHistory: Array.isArray(parsed.apiHistory) ? parsed.apiHistory : [],
    };
  } catch {
    return defaultSession();
  }
}

function saveSession(session: PersistedSession) {
  try {
    const trimmedChat = session.chat.slice(-40).map((item) => {
      if (!item.executedTools?.length && !item.pendingTools?.length) return item;
      // Cap huge inline create_file content in persisted executed log to avoid localStorage quota errors.
      return {
        ...item,
        executedTools: item.executedTools?.map((e) => ({
          ...e,
          result: e.result.length > 4000 ? `${e.result.slice(0, 4000)}\n...` : e.result,
        })),
      };
    });
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ chat: trimmedChat, apiHistory: session.apiHistory.slice(-30) }),
    );
  } catch {
    // Ignore storage quota errors silently
  }
}

function trimHistorySafely(hist: GeminiMessage[], maxLen = 24): GeminiMessage[] {
  if (hist.length <= maxLen) return hist;
  let start = hist.length - maxLen;
  while (start < hist.length) {
    const m = hist[start];
    if (!m) break;
    const hasFnResponse = m.parts.some((p) => "functionResponse" in p);
    if (m.role === "user" && !hasFnResponse) break;
    start += 1;
  }
  return hist.slice(start);
}

function newId(): string {
  return Math.random().toString(36).substring(2, 10);
}

function toFunctionResponsePart(r: RecordedToolResponse): GeminiPart {
  return {
    functionResponse: {
      ...(r.callId ? { id: r.callId } : {}),
      name: r.name,
      response: r.response,
    },
  };
}

/** Flush any still-pending tool calls on old messages as declined before appending a fresh user turn. */
function closeUnresolvedTurns(session: PersistedSession): PersistedSession {
  let apiHistory = [...session.apiHistory];
  const chat = session.chat.map((msg) => {
    if (!msg.pendingTools?.length) return msg;
    const declinedExec: ExecutedTool[] = msg.pendingTools.map((t) => ({
      name: t.name,
      args: t.args,
      result: "تم تخطي هذه الخطوة لبدء طلب جديد.",
      ok: false,
    }));
    const declinedResp: RecordedToolResponse[] = msg.pendingTools.map((t) => ({
      toolId: t.id,
      callId: t.callId,
      name: t.name,
      response: { rejected: "Skipped by user because a new prompt was sent." },
    }));
    const allResponses = [...(msg.toolResponses || []), ...declinedResp];
    if (msg.rawModelParts?.length) {
      apiHistory = [
        ...apiHistory,
        { role: "model", parts: msg.rawModelParts },
        { role: "user", parts: allResponses.map(toFunctionResponsePart) },
      ];
    }
    return {
      ...msg,
      pendingTools: [],
      rawModelParts: undefined,
      toolResponses: undefined,
      executedTools: [...(msg.executedTools || []), ...declinedExec],
    };
  });
  return { chat, apiHistory };
}

export function AgentScreen() {
  const { geminiApiKey } = useSettings();
  const [apiKeyInput, setApiKeyInput] = useState(geminiApiKey || "");
  const [showKeyBox, setShowKeyBox] = useState(!geminiApiKey);
  const [keyTestStatus, setKeyTestStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingKey, setTestingKey] = useState(false);

  const [session, setSession] = useState<PersistedSession>(loadSession);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyToolId, setBusyToolId] = useState<string | null>(null);
  const [agentCtx, setAgentCtx] = useState<AgentRunContext>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const epochRef = useRef(0);

  useEffect(() => {
    setApiKeyInput(geminiApiKey || "");
    if (!geminiApiKey) setShowKeyBox(true);
  }, [geminiApiKey]);

  useEffect(() => {
    saveSession(session);
  }, [session]);

  useEffect(() => {
    engine.agentContext().then(
      (homeDir) => {
        const platform = homeDir.includes("\\") ? "Windows (PowerShell)" : "Linux/macOS (sh)";
        setAgentCtx({ homeDir, platform });
      },
      () => {},
    );
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [session.chat, loading]);

  const handleSaveKey = () => {
    const clean = apiKeyInput.trim();
    setKeyTestStatus(null);
    updateSettings({ geminiApiKey: clean });
    if (clean) setShowKeyBox(false);
  };

  const handleClearKey = () => {
    setKeyTestStatus(null);
    setApiKeyInput("");
    updateSettings({ geminiApiKey: "" });
    setShowKeyBox(true);
  };

  const handleTestKey = async () => {
    const candidate = apiKeyInput.trim() || geminiApiKey.trim();
    if (!candidate) return;
    setTestingKey(true);
    const res = await testGeminiKey(candidate);
    setKeyTestStatus({ ok: res.ok, text: res.message });
    setTestingKey(false);
  };

  const handleNewChat = () => {
    epochRef.current += 1;
    setLoading(false);
    setBusyToolId(null);
    const fresh = defaultSession();
    setSession(fresh);
  };

  const handleCancel = () => {
    epochRef.current += 1;
    setLoading(false);
  };

  const runSingleTool = async (call: PendingToolCall): Promise<{ ok: boolean; resultText: string }> => {
    try {
      let resultText = "";
      let ok = true;

      if (call.name === "execute_command") {
        const cmd = String(call.args.command || "");
        const out = await engine.runAgentCommand(cmd);
        ok = out.exitCode === 0;
        const combined = [out.stdout, out.stderr].filter((s) => s && s.trim().length > 0).join("\n");
        resultText = combined || (ok ? "تم تنفيذ الأمر بنجاح." : `فشل الأمر برمز: ${out.exitCode}`);
      } else if (call.name === "create_file") {
        const path = String(call.args.path || "");
        const content = String(call.args.content ?? "");
        await engine.writeAgentFile(path, content);
        resultText = `تم إنشاء الملف بنجاح: ${path}`;
      } else if (call.name === "read_file") {
        const path = String(call.args.path || "");
        resultText = await engine.readAgentFile(path);
      } else if (call.name === "list_directory") {
        const path = String(call.args.path || "");
        const list = await engine.listAgentDir(path);
        resultText = list.length === 0
          ? "المجلد فارغ."
          : list.map((e) => `${e.isDir ? "[مجلد]" : "[ملف]"} ${e.name} (${Math.round(e.size / 1024)} KB)`).join("\n");
      } else if (call.name === "move_file") {
        const from = String(call.args.from || "");
        const to = String(call.args.to || "");
        await engine.moveAgentFile(from, to);
        resultText = `تم نقل الملف بنجاح من ${from} إلى ${to}`;
      } else if (call.name === "quarantine_path") {
        const path = String(call.args.path || "");
        const res = await engine.quarantineAgentPath(path);
        if (res.moved.length > 0) {
          resultText = `تم نقل المسار إلى الحجر الآمن لمدة 30 يوماً: ${path}`;
        } else {
          ok = false;
          const reason = res.failed[0]?.[1];
          resultText = reason ? `تعذر نقل المسار إلى الحجر: ${reason}` : `تعذر نقل المسار إلى الحجر: ${path}`;
        }
      } else {
        ok = false;
        resultText = `أداة غير معروفة: ${call.name}`;
      }

      return { ok, resultText };
    } catch (e: any) {
      return { ok: false, resultText: String(e?.message || e) };
    }
  };

  const continueAfterMessageTools = async (
    nextHistory: GeminiMessage[],
    myEpoch: number,
  ) => {
    if (!geminiApiKey.trim()) return;
    setLoading(true);
    try {
      const res = await callGemini(geminiApiKey, trimHistorySafely(nextHistory), agentCtx);
      if (myEpoch !== epochRef.current) return;

      const assistantItem: ChatItem = {
        id: newId(),
        sender: "agent",
        text: res.text,
        pendingTools: res.toolCalls.length ? res.toolCalls : undefined,
        rawModelParts: res.toolCalls.length ? res.rawParts : undefined,
      };

      setSession((prev) => ({
        chat: [...prev.chat, assistantItem],
        apiHistory: res.toolCalls.length === 0
          ? [...prev.apiHistory, { role: "model", parts: res.rawParts.length ? res.rawParts : [{ text: res.text }] }]
          : prev.apiHistory,
      }));
    } catch (e: any) {
      if (myEpoch !== epochRef.current) return;
      setSession((prev) => ({
        ...prev,
        chat: [
          ...prev.chat,
          { id: newId(), sender: "system", text: `خطأ: ${e?.message || e}` },
        ],
      }));
    } finally {
      if (myEpoch === epochRef.current) {
        setLoading(false);
      }
    }
  };

  const recordToolOutcome = (
    msgId: string,
    call: PendingToolCall,
    exec: ExecutedTool,
    responseObj: Record<string, any>,
  ): GeminiMessage[] | null => {
    let flushedHistory: GeminiMessage[] | null = null;
    setSession((prev) => {
      let nextApiHistory = prev.apiHistory;
      const nextChat = prev.chat.map((msg) => {
        if (msg.id !== msgId || !msg.pendingTools?.some((t) => t.id === call.id)) {
          return msg;
        }
        const remaining = msg.pendingTools.filter((t) => t.id !== call.id);
        const executed = [...(msg.executedTools || []), exec];
        const responses: RecordedToolResponse[] = [
          ...(msg.toolResponses || []),
          { toolId: call.id, callId: call.callId, name: call.name, response: responseObj },
        ];

        if (remaining.length === 0) {
          const modelParts = msg.rawModelParts?.length
            ? msg.rawModelParts
            : [{ functionCall: { ...(call.callId ? { id: call.callId } : {}), name: call.name, args: call.args } }];
          nextApiHistory = [
            ...prev.apiHistory,
            { role: "model", parts: modelParts },
            { role: "user", parts: responses.map(toFunctionResponsePart) },
          ];
          flushedHistory = nextApiHistory;
          return {
            ...msg,
            pendingTools: [],
            rawModelParts: undefined,
            toolResponses: undefined,
            executedTools: executed,
          };
        }

        return {
          ...msg,
          pendingTools: remaining,
          toolResponses: responses,
          executedTools: executed,
        };
      });
      return { chat: nextChat, apiHistory: nextApiHistory };
    });
    return flushedHistory;
  };

  const executeTool = async (msgId: string, call: PendingToolCall) => {
    if (busyToolId || loading) return;
    setBusyToolId(call.id);
    const myEpoch = epochRef.current;

    const { ok, resultText } = await runSingleTool(call);
    if (myEpoch !== epochRef.current) {
      setBusyToolId(null);
      return;
    }

    const flushed = recordToolOutcome(
      msgId,
      call,
      { name: call.name, args: call.args, result: resultText, ok },
      ok ? { ok: true, result: resultText } : { ok: false, error: resultText },
    );
    setBusyToolId(null);

    if (flushed) {
      await continueAfterMessageTools(flushed, myEpoch);
    }
  };

  const rejectTool = async (msgId: string, call: PendingToolCall) => {
    if (busyToolId || loading) return;
    const myEpoch = epochRef.current;
    const flushed = recordToolOutcome(
      msgId,
      call,
      { name: call.name, args: call.args, result: "تم رفض التنفيذ بواسطة المستخدم.", ok: false },
      { rejected: "User declined executing this step." },
    );
    if (flushed) {
      await continueAfterMessageTools(flushed, myEpoch);
    }
  };

  const executeAllInMessage = async (msgId: string, calls: PendingToolCall[]) => {
    if (busyToolId || loading || calls.length === 0) return;
    const myEpoch = epochRef.current;

    for (const call of calls) {
      if (myEpoch !== epochRef.current) break;
      setBusyToolId(call.id);
      const { ok, resultText } = await runSingleTool(call);
      if (myEpoch !== epochRef.current) {
        setBusyToolId(null);
        return;
      }
      const flushed = recordToolOutcome(
        msgId,
        call,
        { name: call.name, args: call.args, result: resultText, ok },
        ok ? { ok: true, result: resultText } : { ok: false, error: resultText },
      );
      setBusyToolId(null);
      if (flushed) {
        await continueAfterMessageTools(flushed, myEpoch);
        return;
      }
    }
  };

  const rejectAllInMessage = async (msgId: string, calls: PendingToolCall[]) => {
    if (busyToolId || loading || calls.length === 0) return;
    const myEpoch = epochRef.current;
    let flushed: GeminiMessage[] | null = null;
    for (const call of calls) {
      flushed = recordToolOutcome(
        msgId,
        call,
        { name: call.name, args: call.args, result: "تم رفض التنفيذ بواسطة المستخدم.", ok: false },
        { rejected: "User declined executing this step." },
      );
    }
    if (flushed) {
      await continueAfterMessageTools(flushed, myEpoch);
    }
  };

  const sendMessage = async (customPrompt?: string) => {
    const textToSend = (customPrompt || input).trim();
    if (!textToSend || loading || busyToolId) return;

    if (!geminiApiKey.trim()) {
      setShowKeyBox(true);
      setSession((prev) => ({
        ...prev,
        chat: [
          ...prev.chat,
          { id: newId(), sender: "system", text: "يرجى إدخال مفتاح Gemini API أولاً لتتمكن من استخدام الوكيل." },
        ],
      }));
      return;
    }

    const myEpoch = epochRef.current;
    const cleanBase = closeUnresolvedTurns(sessionRef.current);
    const userMsg: ChatItem = { id: newId(), sender: "user", text: textToSend };
    const nextHistory: GeminiMessage[] = [
      ...cleanBase.apiHistory,
      { role: "user", parts: [{ text: textToSend }] },
    ];

    setSession({
      chat: [...cleanBase.chat, userMsg],
      apiHistory: nextHistory,
    });
    if (!customPrompt) setInput("");
    setLoading(true);

    try {
      const res = await callGemini(geminiApiKey, trimHistorySafely(nextHistory), agentCtx);
      if (myEpoch !== epochRef.current) return;

      const assistantItem: ChatItem = {
        id: newId(),
        sender: "agent",
        text: res.text,
        pendingTools: res.toolCalls.length ? res.toolCalls : undefined,
        rawModelParts: res.toolCalls.length ? res.rawParts : undefined,
      };

      setSession((prev) => ({
        chat: [...prev.chat, assistantItem],
        apiHistory: res.toolCalls.length === 0
          ? [...prev.apiHistory, { role: "model", parts: res.rawParts.length ? res.rawParts : [{ text: res.text }] }]
          : prev.apiHistory,
      }));
    } catch (e: any) {
      if (myEpoch !== epochRef.current) return;
      setSession((prev) => ({
        ...prev,
        chat: [
          ...prev.chat,
          { id: newId(), sender: "system", text: `خطأ: ${e?.message || e}` },
        ],
      }));
    } finally {
      if (myEpoch === epochRef.current) {
        setLoading(false);
      }
    }
  };

  const renderToolPreview = (t: PendingToolCall) => {
    if (t.name === "execute_command") {
      return String(t.args.command || "");
    }
    if (t.name === "create_file") {
      const raw = String(t.args.content || "");
      const snippet = raw.length > 700 ? `${raw.slice(0, 700)}\n... (${raw.length} حرف)` : raw;
      return `إنشاء: ${t.args.path}\n---\n${snippet}`;
    }
    if (t.name === "move_file") {
      return `نقل: ${t.args.from} ➔ ${t.args.to}`;
    }
    if (t.name === "quarantine_path") {
      return `حجر آمن (30 يوماً): ${t.args.path}`;
    }
    if (t.name === "read_file") {
      return `قراءة ملف: ${t.args.path}`;
    }
    if (t.name === "list_directory") {
      return `استعراض مجلد: ${t.args.path || agentCtx.homeDir || "~"}`;
    }
    return `${t.name}(${JSON.stringify(t.args)})`;
  };

  return (
    <div className="agent-container" style={{ display: "flex", flexDirection: "column", height: "100%", gap: 16 }}>
      {/* Header */}
      <header className="page-head" style={{ marginBottom: 0 }}>
        <div className="title">
          <h1>الوكيل الذكي · Jard Agent</h1>
          <p className="muted small">مدعوم بـ Google Gemini 3.5 Flash لتنفيذ الأوامر، تنظيم الملفات، وإنشاء المشاريع بأمان.</p>
        </div>
        <div className="head-actions">
          {loading && (
            <button type="button" className="btn" onClick={handleCancel}>
              إيقاف
            </button>
          )}
          <button type="button" className="btn" onClick={() => setShowKeyBox((v) => !v)}>
            {geminiApiKey ? "مفتاح API" : "إضافة مفتاح"}
          </button>
          <button type="button" className="btn" onClick={handleNewChat}>
            محادثة جديدة
          </button>
        </div>
      </header>

      {/* API Key Panel */}
      {(showKeyBox || !geminiApiKey) && (
        <section
          className="card"
          style={{
            padding: 16,
            border: "1px solid var(--accent)",
            background: "var(--surface-raised)",
          }}
        >
          <h2 style={{ fontSize: 16, margin: "0 0 8px 0" }}>مفتاح Google Gemini API</h2>
          <p className="muted small" style={{ margin: "0 0 12px 0" }}>
            مفتاح Gemini مجاني بالكامل من Google AI Studio ويستغرق استخراجه ثوانٍ معدودة. يتم حفظ المفتاح محلياً على جهازك فقط.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="password"
              placeholder="ألصق مفتاح AI Studio هنا (AIzaSy...)"
              value={apiKeyInput}
              onChange={(e) => {
                setKeyTestStatus(null);
                setApiKeyInput(e.target.value);
              }}
              style={{
                flex: "1 1 280px",
                padding: "8px 12px",
                background: "var(--surface-base)",
                border: "1px solid var(--line)",
              }}
            />
            <button type="button" className="btn btn-primary" onClick={handleSaveKey}>
              حفظ المفتاح
            </button>
            <button
              type="button"
              className="btn"
              disabled={testingKey || !(apiKeyInput.trim() || geminiApiKey.trim())}
              onClick={() => void handleTestKey()}
            >
              {testingKey ? "جاري الاختبار…" : "اختبار المفتاح"}
            </button>
            {geminiApiKey && (
              <button type="button" className="btn" onClick={handleClearKey}>
                مسح
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => void engine.openExternalUrl("https://aistudio.google.com/app/apikey").catch(() => {})}
            >
              احصل على مفتاح مجاني ↗
            </button>
          </div>
          {keyTestStatus && (
            <p
              role="status"
              className="small"
              style={{
                margin: "8px 0 0 0",
                color: keyTestStatus.ok ? "var(--accent)" : "var(--status-serious)",
              }}
            >
              {keyTestStatus.text}
            </p>
          )}
        </section>
      )}

      {/* Quick Prompts Chips */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="preset-btn"
          disabled={loading || !!busyToolId}
          onClick={() => void sendMessage("افحص هل Node.js و Git مثبتان على جهازي، وأخبرني بالإصدارات")}
        >
          ⚡ فحص أدوات Node و Git
        </button>
        <button
          type="button"
          className="preset-btn"
          disabled={loading || !!busyToolId}
          onClick={() => void sendMessage("اصنع لي موقع ويب بسيط (صفحة هبوط مع عداد تفاعلي) في مجلد جديد على سطح المكتب")}
        >
          🌐 إنشاء صفحة ويب تجريبية
        </button>
        <button
          type="button"
          className="preset-btn"
          disabled={loading || !!busyToolId}
          onClick={() => void sendMessage("استعرض لي محتويات مجلد التنزيلات واقترح خطة لترتيبها")}
        >
          📁 ترتيب مجلد التنزيلات
        </button>
      </div>

      {/* Chat Messages Log */}
      <div
        className="card"
        style={{
          flex: "1 1 0",
          overflowY: "auto",
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 16,
          minHeight: 240,
        }}
      >
        {session.chat.map((m) => (
          <div
            key={m.id}
            style={{
              alignSelf: m.sender === "user" ? "flex-end" : "flex-start",
              maxWidth: "85%",
              background: m.sender === "user" ? "var(--surface-selected)" : "var(--surface-raised)",
              border: `1px solid ${m.sender === "system" ? "var(--status-warn)" : "var(--line)"}`,
              padding: 12,
            }}
          >
            {m.sender !== "user" && (
              <strong
                style={{
                  display: "block",
                  fontSize: 13,
                  marginBottom: 4,
                  color: m.sender === "system" ? "var(--status-warn)" : "var(--accent)",
                }}
              >
                {m.sender === "agent" ? "جَرد Agent" : "تنبيه النظام"}
              </strong>
            )}
            {m.text && <p style={{ margin: 0, whiteSpace: "pre-wrap", lineHeight: 1.5 }}>{m.text}</p>}

            {/* Pending Tool Approvals */}
            {m.pendingTools && m.pendingTools.length > 0 && (
              <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span className="small muted">خطوات بانتظار موافقتك للتنفيذ:</span>
                  {m.pendingTools.length > 1 && (
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={loading || !!busyToolId}
                        onClick={() => void executeAllInMessage(m.id, m.pendingTools!)}
                      >
                        موافق على الكل ✓
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={loading || !!busyToolId}
                        onClick={() => void rejectAllInMessage(m.id, m.pendingTools!)}
                      >
                        رفض الكل ✕
                      </button>
                    </div>
                  )}
                </div>
                {m.pendingTools.map((t) => (
                  <div
                    key={t.id}
                    style={{
                      padding: 10,
                      background: "var(--surface-base)",
                      borderInlineStart: `4px solid ${t.isDangerous ? "var(--status-serious)" : "var(--accent)"}`,
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{t.explanation}</strong>
                      {t.isDangerous && (
                        <span className="small" style={{ color: "var(--status-serious)", fontWeight: 700 }}>
                          تحذير: تعديل أو نقل ملفات
                        </span>
                      )}
                    </div>
                    <pre
                      dir="ltr"
                      style={{
                        margin: 0,
                        fontSize: 12,
                        background: "var(--surface-raised)",
                        border: "1px solid var(--line)",
                        padding: "6px 8px",
                        color: "var(--text)",
                        whiteSpace: "pre-wrap",
                        maxHeight: 200,
                        overflowY: "auto",
                      }}
                    >
                      {renderToolPreview(t)}
                    </pre>
                    <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={loading || busyToolId === t.id || !!busyToolId}
                        onClick={() => void executeTool(m.id, t)}
                      >
                        {busyToolId === t.id ? "جارٍ التنفيذ…" : "موافق وتطبيق الخطوة ✓"}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={loading || !!busyToolId}
                        onClick={() => void rejectTool(m.id, t)}
                      >
                        إلغاء ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Executed Tools Feedback */}
            {m.executedTools && m.executedTools.length > 0 && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                {m.executedTools.map((e, idx) => (
                  <div
                    key={idx}
                    className="small"
                    style={{
                      color: e.ok ? "var(--accent)" : "var(--status-warn)",
                      background: "var(--surface-base)",
                      border: "1px solid var(--line)",
                      padding: "6px 8px",
                      whiteSpace: "pre-wrap",
                      maxHeight: 180,
                      overflowY: "auto",
                    }}
                  >
                    {e.ok ? "✓ " : "✕ "}
                    {e.result}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
        {loading && <p className="muted small" role="status">الوكيل يفكر ويكتب الرد…</p>}
        <div ref={scrollRef} />
      </div>

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
        style={{ display: "flex", gap: 8 }}
      >
        <input
          type="text"
          placeholder="اكتب طلبك للوكيل (مثلاً: افحص بيئة نود، رتّب مجلداً، أنشئ موقعاً)..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={loading || !!busyToolId || !geminiApiKey}
          style={{
            flex: "1 1 0",
            padding: "10px 14px",
            background: "var(--surface-raised)",
            border: "1px solid var(--line)",
            fontSize: 14,
          }}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={loading || !!busyToolId || !geminiApiKey || !input.trim()}
        >
          إرسال
        </button>
      </form>
    </div>
  );
}
