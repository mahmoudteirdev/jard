// Google Gemini 3.5 Flash client with tool execution & human-in-the-loop approvals.

import { engine } from "./engine";

export interface GeminiFunctionCall {
  id?: string;
  name: string;
  args: Record<string, any>;
}

export interface GeminiFunctionResponse {
  id?: string;
  name: string;
  response: Record<string, any>;
}

export type GeminiPart =
  | { text: string; thought?: boolean; thoughtSignature?: string }
  | { functionCall: GeminiFunctionCall; thought?: boolean; thoughtSignature?: string }
  | { functionResponse: GeminiFunctionResponse }
  | Record<string, any>;

export interface GeminiMessage {
  role: "user" | "model";
  parts: GeminiPart[];
}

export interface PendingToolCall {
  id: string;
  callId?: string;
  name: string;
  args: Record<string, any>;
  explanation: string;
  isDangerous?: boolean;
}

export interface AgentRunContext {
  homeDir?: string;
  platform?: string;
}

const BASE_SYSTEM_INSTRUCTION = `أنت «وكيل جَرد الذكي» (Jard AI Agent)، مساعد لإدارة الملفات، مشاريع البرمجة، وتنظيم القرص.
تتميز بالدقة والوضوح، وتتحدث بلغة المستخدم (العربية أو الإنجليزية).
قواعد العمل:
1. تنظيم الملفات: عند طلب ترتيب مجلد (مثل التنزيلات Downloads)، افحص المجلد أولاً بأداة list_directory، ثم استخدم move_file لنقل الملفات إلى تصنيفات واضحة دون الكتابة فوق ملفات موجودة.
2. الحذف الآمن: عند طلب حذف ملفات أو مجلدات غير مرغوبة، فضّل دائماً استخدام أداة quarantine_path لنقلها إلى الحجر الآمن لمدة 30 يوماً بدل الحذف الدائم عبر الأوامر.
3. مشاريع الويب والملفات: عند إنشاء موقع أو كود، اختر مساراً واضحاً داخل مجلد المستخدم أو سطح المكتب واستخدم create_file لكتابة ملفات نظيفة.
4. سطر الأوامر: عند فحص أو تثبيت أدوات مثل Node.js أو بايثون أو Git، استخدم execute_command بأوامر غير تفاعلية ومباشرة، ولا تختلق أبداً نتائج أو ملفات لم تفحصها بنفسك.
5. اذكر دائماً شرحاً موجزاً ودقيقاً في حقل explanation لكل أداة تطلب تنفيذها.`;

function buildSystemInstruction(context?: AgentRunContext): string {
  const lines = [BASE_SYSTEM_INSTRUCTION];
  if (context?.homeDir) {
    lines.push(`المجلد الرئيسي الحالي للمستخدم: ${context.homeDir}`);
  }
  if (context?.platform) {
    lines.push(`نظام التشغيل: ${context.platform}`);
  }
  return lines.join("\n");
}

const TOOLS_DECLARATION = [
  {
    functionDeclarations: [
      {
        name: "execute_command",
        description: "تشغيل أمر في سطر الأوامر (PowerShell على ويندوز أو sh). مثل: فحص البرامج أو تثبيتها.",
        parameters: {
          type: "OBJECT",
          properties: {
            command: { type: "STRING", description: "الأمر المطلوب تشغيله بدقة" },
            explanation: { type: "STRING", description: "شرح موجز لما يقوم به هذا الأمر ولماذا يتم تشغيله" },
            is_dangerous: { type: "BOOLEAN", description: "هل الأمر يغير أو يحذف ملفات في النظام؟" },
          },
          required: ["command", "explanation"],
        },
      },
      {
        name: "create_file",
        description: "إنشاء أو كتابة ملف كود أو نص في مسار محدد على الجهاز (مثل صفحة ويب HTML/CSS/JS).",
        parameters: {
          type: "OBJECT",
          properties: {
            path: { type: "STRING", description: "المسار الكامل أو النسبي للملف" },
            content: { type: "STRING", description: "المحتوى الكامل للملف" },
            explanation: { type: "STRING", description: "شرح لما يحتويه هذا الملف" },
          },
          required: ["path", "content", "explanation"],
        },
      },
      {
        name: "read_file",
        description: "قراءة محتوى ملف نصي على الجهاز لمعاينته أو مراجعته.",
        parameters: {
          type: "OBJECT",
          properties: {
            path: { type: "STRING", description: "المسار الكامل أو النسبي للملف المطلوب قراءته" },
            explanation: { type: "STRING", description: "سبب قراءة هذا الملف" },
          },
          required: ["path", "explanation"],
        },
      },
      {
        name: "list_directory",
        description: "استعراض محتويات مجلد على الجهاز لمعرفة الملفات والمجلدات الموجودة داخله وحجومها.",
        parameters: {
          type: "OBJECT",
          properties: {
            path: { type: "STRING", description: "مسار المجلد (اتركه فارغاً للمجلد الرئيسي للمستخدم)" },
            explanation: { type: "STRING", description: "سبب فحص هذا المجلد" },
          },
          required: ["explanation"],
        },
      },
      {
        name: "move_file",
        description: "نقل ملف أو مجلد من مكان إلى مكان آخر لترتيب الملفات وتنظيمها دون استبدال ملفات موجودة.",
        parameters: {
          type: "OBJECT",
          properties: {
            from: { type: "STRING", description: "مسار الملف أو المجلد الأصلي" },
            to: { type: "STRING", description: "المسار الجديد المراد النقل إليه" },
            explanation: { type: "STRING", description: "سبب النقل (مثلاً: نقل إلى مجلد المستندات)" },
          },
          required: ["from", "to", "explanation"],
        },
      },
      {
        name: "quarantine_path",
        description: "نقل ملف أو مجلد غير مرغوب فيه إلى حجر جَرد الآمن لمدة 30 يوماً بدلاً من الحذف الدائم.",
        parameters: {
          type: "OBJECT",
          properties: {
            path: { type: "STRING", description: "مسار الملف أو المجلد المراد نقله للحجر" },
            explanation: { type: "STRING", description: "سبب نقل هذا العنصر إلى الحجر المؤقت" },
          },
          required: ["path", "explanation"],
        },
      },
    ],
  },
];

export interface GeminiCallResult {
  text: string;
  toolCalls: PendingToolCall[];
  rawParts: GeminiPart[];
}

export async function callGemini(
  apiKey: string,
  history: GeminiMessage[],
  context?: AgentRunContext,
): Promise<GeminiCallResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error("مفتاح API غير موجود. يرجى إدخال مفتاح Gemini API من الإعدادات.");
  }

  const body = {
    systemInstruction: {
      parts: [{ text: buildSystemInstruction(context) }],
    },
    contents: history,
    tools: TOOLS_DECLARATION,
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 8192,
    },
  };

  let rawText: string;
  try {
    rawText = await engine.queryGeminiApi(cleanKey, JSON.stringify(body));
  } catch (err: any) {
    throw new Error(`تعذر الاتصال بخوادم Gemini: ${err?.message || err}`);
  }

  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error("استجابة غير صالحة (JSON) من خوادم Gemini.");
  }

  if (data?.error?.message) {
    throw new Error(String(data.error.message));
  }
  if (data?.promptFeedback?.blockReason) {
    throw new Error(`تم حجب الطلب من قِبل Gemini (${data.promptFeedback.blockReason}).`);
  }

  const candidate = data?.candidates?.[0];
  if (!candidate) {
    throw new Error("لم يصل رد صالح من خوادم Gemini.");
  }

  const parts: GeminiPart[] = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
  if (parts.length === 0 && candidate.finishReason && candidate.finishReason !== "STOP") {
    throw new Error(`انتهى الرد مبكراً بدون محتوى (${candidate.finishReason}).`);
  }

  let text = "";
  const toolCalls: PendingToolCall[] = [];

  for (const part of parts) {
    if ((part as any).thought === true) {
      continue;
    }
    if (typeof (part as any).text === "string") {
      text += (part as any).text;
    }
    if ((part as any).functionCall) {
      const fc = (part as any).functionCall as GeminiFunctionCall;
      const args = (fc.args && typeof fc.args === "object") ? fc.args : {};
      toolCalls.push({
        id: Math.random().toString(36).substring(2, 10),
        callId: fc.id,
        name: fc.name,
        args,
        explanation: (typeof args.explanation === "string" && args.explanation.trim())
          ? args.explanation.trim()
          : `تنفيذ ${fc.name}`,
        isDangerous: Boolean(args.is_dangerous) || fc.name === "quarantine_path",
      });
    }
  }

  return { text: text.trim(), toolCalls, rawParts: parts };
}

export async function testGeminiKey(apiKey: string): Promise<{ ok: boolean; message: string }> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return { ok: false, message: "يرجى لصق مفتاح API أولاً." };
  }
  const payload = {
    contents: [{ role: "user", parts: [{ text: "Reply with OK only." }] }],
    generationConfig: { maxOutputTokens: 16, temperature: 0 },
  };
  try {
    const raw = await engine.queryGeminiApi(cleanKey, JSON.stringify(payload));
    const data = JSON.parse(raw);
    if (data?.candidates?.length) {
      return { ok: true, message: "تم التحقق: المفتاح متصل ويعمل بنجاح." };
    }
    return { ok: false, message: data?.error?.message || "استجابة غير متوقعة من الخادم." };
  } catch (err: any) {
    return { ok: false, message: String(err?.message || err) };
  }
}
