package app.jard.engine

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

data class ToolCall(
    val id: String,
    val callId: String? = null,
    val name: String,
    val args: Map<String, Any>,
    val explanation: String,
    val isDangerous: Boolean = false
)

sealed class GeminiTurnPart {
    data class Text(val text: String) : GeminiTurnPart()
    data class RawJson(val json: JSONObject) : GeminiTurnPart()
    data class FunctionResponse(
        val callId: String?,
        val name: String,
        val response: JSONObject
    ) : GeminiTurnPart()

    fun toJson(): JSONObject = when (this) {
        is Text -> JSONObject().put("text", text)
        is RawJson -> json
        is FunctionResponse -> JSONObject().put("functionResponse", JSONObject().apply {
            if (!callId.isNullOrBlank()) put("id", callId)
            put("name", name)
            put("response", response)
        })
    }
}

data class GeminiTurn(
    val role: String, // "user" or "model"
    val parts: List<GeminiTurnPart>
)

data class AgentResponse(
    val text: String,
    val toolCalls: List<ToolCall>,
    val rawParts: List<JSONObject>
)

object GeminiAgent {

    private const val SYSTEM_INSTRUCTION = """
أنت «وكيل جَرد الذكي» (Jard Agent) على نظام أندرويد مع دعم صلاحيات الروت وتكامل بيئة لينكس (Termux).
تتميز بالسرعة والدقة والوضوح، وتتحدث بلغة المستخدم (العربية أو الإنجليزية).
قدراتك:
1. أوامر Termux: لتثبيت أو تشغيل أدوات برمجية (مثل Node.js أو Python أو Git أو سيرفر محلي)، استخدم execute_termux_command بأوامر غير تفاعلية واضحة (مثل pkg install -y nodejs).
2. أوامر الروت (Root): لإدارة النظام، فحص المسارات المقفلة، أو المهام المتقدمة، استخدم execute_root_command بحذر واشرح الأثر.
3. إدارة الملفات: استخدم list_directory و read_file و move_file و create_file للتنظيم أو التطوير. لا تستبدل ملفات موجودة عند النقل.
4. قاعدة الأمان: اذكر دائماً شرحاً موجزاً ودقيقاً في حقل explanation، ولا تختلق نتائج أدوات لم تُنفذ.
"""

    private fun toolsJson(): JSONArray {
        val funcs = JSONArray()

        funcs.put(JSONObject().apply {
            put("name", "execute_termux_command")
            put("description", "تشغيل أمر داخل بيئة لينكس Termux (مثل: pkg install -y nodejs, node -v, تشغيل سيرفرات)")
            put("parameters", JSONObject().apply {
                put("type", "OBJECT")
                put("properties", JSONObject().apply {
                    put("command", JSONObject().put("type", "STRING").put("description", "الأمر المطلوب تشغيله في Termux"))
                    put("explanation", JSONObject().put("type", "STRING").put("description", "شرح موجز لما يقوم به هذا الأمر"))
                })
                put("required", JSONArray().put("command").put("explanation"))
            })
        })

        funcs.put(JSONObject().apply {
            put("name", "execute_root_command")
            put("description", "تشغيل أمر شل بصلاحية الروت (su). يُستخدم لإدارة النظام والمسارات المقفلة عند موافقة المستخدم.")
            put("parameters", JSONObject().apply {
                put("type", "OBJECT")
                put("properties", JSONObject().apply {
                    put("command", JSONObject().put("type", "STRING").put("description", "أمر الروت"))
                    put("explanation", JSONObject().put("type", "STRING").put("description", "شرح وظيفة الأمر والمسارات التي يتعامل معها"))
                    put("is_dangerous", JSONObject().put("type", "BOOLEAN").put("description", "هل الأمر يعدل أو يحذف بيانات؟"))
                })
                put("required", JSONArray().put("command").put("explanation"))
            })
        })

        funcs.put(JSONObject().apply {
            put("name", "create_file")
            put("description", "إنشاء أو كتابة ملف كود أو صفحة ويب على الهاتف (مثل /sdcard/www/index.html أو داخل مجلد Termux).")
            put("parameters", JSONObject().apply {
                put("type", "OBJECT")
                put("properties", JSONObject().apply {
                    put("path", JSONObject().put("type", "STRING").put("description", "المسار الكامل للملف"))
                    put("content", JSONObject().put("type", "STRING").put("description", "محتوى الملف"))
                    put("explanation", JSONObject().put("type", "STRING").put("description", "شرح لما يحتويه الملف"))
                })
                put("required", JSONArray().put("path").put("content").put("explanation"))
            })
        })

        funcs.put(JSONObject().apply {
            put("name", "read_file")
            put("description", "قراءة محتوى ملف نصي على الهاتف لمعاينته أو مراجعته.")
            put("parameters", JSONObject().apply {
                put("type", "OBJECT")
                put("properties", JSONObject().apply {
                    put("path", JSONObject().put("type", "STRING").put("description", "المسار الكامل للملف"))
                    put("explanation", JSONObject().put("type", "STRING").put("description", "سبب قراءة هذا الملف"))
                })
                put("required", JSONArray().put("path").put("explanation"))
            })
        })

        funcs.put(JSONObject().apply {
            put("name", "list_directory")
            put("description", "استعراض محتويات مجلد على الهاتف لمعرفة ما بداخله.")
            put("parameters", JSONObject().apply {
                put("type", "OBJECT")
                put("properties", JSONObject().apply {
                    put("path", JSONObject().put("type", "STRING").put("description", "مسار المجلد المطلوب استعراضه (مثلاً /sdcard/Download)"))
                    put("explanation", JSONObject().put("type", "STRING").put("description", "سبب استعراض هذا المجلد"))
                })
                put("required", JSONArray().put("path").put("explanation"))
            })
        })

        funcs.put(JSONObject().apply {
            put("name", "move_file")
            put("description", "نقل ملف أو مجلد من مسار إلى مسار جديد لترتيب الملفات دون استبدال ملفات موجودة.")
            put("parameters", JSONObject().apply {
                put("type", "OBJECT")
                put("properties", JSONObject().apply {
                    put("from", JSONObject().put("type", "STRING").put("description", "المسار الأصلي"))
                    put("to", JSONObject().put("type", "STRING").put("description", "المسار الجديد"))
                    put("explanation", JSONObject().put("type", "STRING").put("description", "سبب نقل العنصر"))
                })
                put("required", JSONArray().put("from").put("to").put("explanation"))
            })
        })

        return JSONArray().put(JSONObject().put("functionDeclarations", funcs))
    }

    private val CANDIDATE_MODELS = listOf(
        "gemini-3.5-flash",
        "gemini-3.5-flash-lite",
        "gemini-3-flash-preview"
    )

    private fun postGemini(cleanKey: String, requestJsonString: String): Result<String> {
        var lastError = ""
        val retryCodes = setOf(404, 429, 500, 502, 503, 504)

        for (model in CANDIDATE_MODELS) {
            var conn: HttpURLConnection? = null
            try {
                val url = URL("https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent")
                conn = url.openConnection() as HttpURLConnection
                conn.requestMethod = "POST"
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                conn.setRequestProperty("x-goog-api-key", cleanKey)
                conn.doOutput = true
                conn.connectTimeout = 12000
                conn.readTimeout = 25000

                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(requestJsonString) }

                val code = conn.responseCode
                if (code != 200) {
                    val errText = conn.errorStream?.let {
                        BufferedReader(InputStreamReader(it, Charsets.UTF_8)).readText()
                    } ?: "HTTP $code"
                    if ("API_KEY_INVALID" in errText || "PERMISSION_DENIED" in errText) {
                        return Result.failure(Exception("مفتاح API غير صالح أو غير مفعّل في Google AI Studio."))
                    }
                    if (code in retryCodes) {
                        lastError = "Gemini $model ($code): $errText"
                        continue
                    }
                    return Result.failure(Exception("خطأ من Gemini ($code): $errText"))
                }

                val responseText = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).readText()
                return Result.success(responseText)
            } catch (e: Exception) {
                lastError = e.message ?: e.toString()
            } finally {
                conn?.disconnect()
            }
        }
        return Result.failure(Exception(lastError.ifBlank { "تعذر الاتصال بجميع نماذج Gemini." }))
    }

    suspend fun query(
        apiKey: String,
        history: List<GeminiTurn>,
        contextHint: String = ""
    ): Result<AgentResponse> = withContext(Dispatchers.IO) {
        val cleanKey = apiKey.trim()
        if (cleanKey.isEmpty()) {
            return@withContext Result.failure(Exception("مفتاح API غير موجود. يرجى إدخال مفتاح Gemini في الإعدادات."))
        }

        val contentsArray = JSONArray()
        for (turn in history) {
            val partsArr = JSONArray()
            for (p in turn.parts) {
                partsArr.put(p.toJson())
            }
            contentsArray.put(JSONObject().apply {
                put("role", if (turn.role == "user") "user" else "model")
                put("parts", partsArr)
            })
        }

        val sysText = if (contextHint.isBlank()) SYSTEM_INSTRUCTION else "$SYSTEM_INSTRUCTION\n$contextHint"
        val requestBody = JSONObject().apply {
            put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", sysText))))
            put("contents", contentsArray)
            put("tools", toolsJson())
            put("generationConfig", JSONObject().apply {
                put("temperature", 0.3)
                put("maxOutputTokens", 8192)
            })
        }

        val rawRes = postGemini(cleanKey, requestBody.toString())
        val responseText = rawRes.getOrElse { return@withContext Result.failure(it) }

        runCatching {
            val json = JSONObject(responseText)
            json.optJSONObject("error")?.optString("message")?.takeIf { it.isNotBlank() }?.let {
                return@withContext Result.failure(Exception(it))
            }
            json.optJSONObject("promptFeedback")?.optString("blockReason")?.takeIf { it.isNotBlank() }?.let {
                return@withContext Result.failure(Exception("تم حجب الطلب بواسطة Gemini ($it)."))
            }

            val candidate = json.optJSONArray("candidates")?.optJSONObject(0)
                ?: return@withContext Result.failure(Exception("لم يصل رد صالح من خوادم Gemini."))

            val parts = candidate.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
            val finishReason = candidate.optString("finishReason", "")
            if (parts.length() == 0 && finishReason.isNotBlank() && finishReason != "STOP") {
                return@withContext Result.failure(Exception("انتهى الرد مبكراً بدون محتوى ($finishReason)."))
            }

            val textBuilder = StringBuilder()
            val toolCalls = mutableListOf<ToolCall>()
            val rawParts = mutableListOf<JSONObject>()

            for (i in 0 until parts.length()) {
                val part = parts.getJSONObject(i)
                rawParts.add(part)

                if (part.optBoolean("thought", false)) {
                    continue
                }
                if (part.has("text")) {
                    textBuilder.append(part.optString("text", ""))
                }
                if (part.has("functionCall")) {
                    val fc = part.getJSONObject("functionCall")
                    val name = fc.getString("name")
                    val callId = fc.optString("id", "").ifBlank { null }
                    val argsObj = fc.optJSONObject("args") ?: JSONObject()
                    val argsMap = mutableMapOf<String, Any>()
                    val keys = argsObj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        argsMap[k] = argsObj.get(k)
                    }
                    val explanation = (argsMap["explanation"] as? String)?.takeIf { it.isNotBlank() } ?: "تشغيل $name"
                    val isDangerous = (argsMap["is_dangerous"] as? Boolean == true) || name == "execute_root_command" || name == "move_file"
                    toolCalls.add(
                        ToolCall(
                            id = (1..8).map { ('a'..'z').random() }.joinToString(""),
                            callId = callId,
                            name = name,
                            args = argsMap,
                            explanation = explanation,
                            isDangerous = isDangerous
                        )
                    )
                }
            }

            AgentResponse(textBuilder.toString().trim(), toolCalls, rawParts)
        }.fold(
            onSuccess = { Result.success(it) },
            onFailure = { Result.failure(Exception("فشل تحليل رد Gemini: ${it.message}")) }
        )
    }

    suspend fun testApiKey(apiKey: String): Result<String> = withContext(Dispatchers.IO) {
        val cleanKey = apiKey.trim()
        if (cleanKey.isEmpty()) {
            return@withContext Result.failure(Exception("يرجى لصق مفتاح API أولاً."))
        }
        val payload = JSONObject().apply {
            put("contents", JSONArray().put(JSONObject().apply {
                put("role", "user")
                put("parts", JSONArray().put(JSONObject().put("text", "Reply with OK only.")))
            }))
            put("generationConfig", JSONObject().apply {
                put("maxOutputTokens", 16)
                put("temperature", 0)
            })
        }
        val raw = postGemini(cleanKey, payload.toString()).getOrElse { return@withContext Result.failure(it) }
        val json = runCatching { JSONObject(raw) }.getOrNull()
        if ((json?.optJSONArray("candidates")?.length() ?: 0) > 0) {
            Result.success("تم التحقق: المفتاح متصل ويعمل بنجاح.")
        } else {
            Result.failure(Exception("استجابة غير متوقعة من خوادم Gemini."))
        }
    }
}
