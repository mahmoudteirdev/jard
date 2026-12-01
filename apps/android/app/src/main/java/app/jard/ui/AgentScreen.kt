package app.jard.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jard.design.Jard
import app.jard.design.JardMono
import app.jard.design.JardType
import app.jard.engine.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

data class ChatMessage(
    val id: String,
    val sender: String, // "user", "agent", "system"
    val text: String = "",
    val pendingTools: List<ToolCall> = emptyList(),
    val executedResults: List<Pair<String, Boolean>> = emptyList(),
    val rawModelParts: List<JSONObject> = emptyList(),
    val toolResponses: List<GeminiTurnPart.FunctionResponse> = emptyList()
)

fun defaultAgentMessages(): List<ChatMessage> = listOf(
    ChatMessage(
        id = "welcome",
        sender = "agent",
        text = "أهلاً بك! أنا وكيل جَرد الذكي على أندرويد. مع دعم صلاحيات الروت وتكامل Termux، يمكنني تثبيت البرمجيات مثل Node.js، إنشاء المواقع، أو فحص وترتيب الملفات. كل خطوة تتطلب موافقتك الصريحة قبل التنفيذ."
    )
)

private fun newMsgId(): String = (1..8).map { ('a'..'z').random() }.joinToString("")

private fun shQuote(path: String): String = "'" + path.replace("'", "'\\''") + "'"

private fun trimAgentHistory(history: List<GeminiTurn>, maxTurns: Int = 24): List<GeminiTurn> {
    if (history.size <= maxTurns) return history
    var start = history.size - maxTurns
    while (start < history.size) {
        val turn = history[start]
        val isFnResp = turn.parts.any { it is GeminiTurnPart.FunctionResponse }
        if (turn.role == "user" && !isFnResp) break
        start += 1
    }
    return history.subList(start, history.size).toList()
}

private suspend fun runAndroidTool(context: Context, tool: ToolCall): Pair<String, Boolean> = withContext(Dispatchers.IO) {
    when (tool.name) {
        "execute_termux_command" -> {
            val cmd = tool.args["command"] as? String ?: ""
            val res = TermuxBridge.runInTermux(context, cmd)
            val text = res.out.trim().ifBlank { if (res.ok) "تم التنفيذ بنجاح في Termux." else "فشل برمز ${res.code}" }
            text to res.ok
        }
        "execute_root_command" -> {
            val cmd = tool.args["command"] as? String ?: ""
            val res = Privileged.rootCommand(context, cmd)
            val text = res.out.trim().ifBlank { if (res.ok) "تم تنفيذ أمر الروت بنجاح." else "فشل برمز ${res.code}" }
            text to res.ok
        }
        "create_file" -> {
            val path = (tool.args["path"] as? String ?: "").trim()
            val content = tool.args["content"] as? String ?: ""
            if (path.isBlank()) {
                return@withContext ("المسار فارغ." to false)
            }
            val direct = runCatching {
                val file = File(path)
                file.parentFile?.mkdirs()
                file.writeText(content, Charsets.UTF_8)
                "تم إنشاء الملف بنجاح: $path"
            }
            if (direct.isSuccess) {
                direct.getOrThrow() to true
            } else {
                val rootRes = TermuxBridge.writeFileWithRoot(context, path, content)
                if (rootRes.ok) {
                    "تم إنشاء الملف بصلاحية الروت: $path" to true
                } else {
                    "فشل إنشاء الملف: ${direct.exceptionOrNull()?.message ?: rootRes.out}" to false
                }
            }
        }
        "read_file" -> {
            val path = (tool.args["path"] as? String ?: "").trim()
            if (path.isBlank()) return@withContext ("المسار فارغ." to false)
            val file = File(path)
            if (file.isFile && file.canRead()) {
                if (file.length() > 256 * 1024) {
                    return@withContext ("الملف يتجاوز حد القراءة (256 KB)." to false)
                }
                val bytes = file.readBytes()
                if (bytes.take(2048).any { it.toInt() == 0 }) {
                    return@withContext ("ملف ثنائي (Binary) ولا يمكن قراءته كنص." to false)
                }
                String(bytes, Charsets.UTF_8) to true
            } else {
                val res = Privileged.command(context, "head -c 262144 ${shQuote(path)} 2>&1")
                res.out.trim().ifBlank { "تعذر قراءة الملف: $path" } to res.ok
            }
        }
        "list_directory" -> {
            val path = (tool.args["path"] as? String ?: "/sdcard").trim().ifBlank { "/sdcard" }
            val dir = File(path)
            val entries = if (dir.isDirectory && dir.canRead()) dir.listFiles() else null
            if (entries != null) {
                val sorted = entries.sortedWith(compareBy<File>({ !it.isDirectory }, { it.name.lowercase() })).take(150)
                if (sorted.isEmpty()) {
                    "المجلد فارغ." to true
                } else {
                    sorted.joinToString("\n") {
                        "${if (it.isDirectory) "[مجلد]" else "[ملف]"} ${it.name} (${it.length() / 1024} KB)"
                    } to true
                }
            } else {
                val res = Privileged.command(context, "ls -la ${shQuote(path)} 2>&1")
                res.out.trim().ifBlank { "مجلد فارغ أو لا يمكن قراءته." } to res.ok
            }
        }
        "move_file" -> {
            val from = (tool.args["from"] as? String ?: "").trim()
            val to = (tool.args["to"] as? String ?: "").trim()
            if (from.isBlank() || to.isBlank()) return@withContext ("يجب تحديد مساري المصدر والوجهة." to false)
            val src = File(from)
            val dst = File(to)
            if (dst.exists()) {
                return@withContext ("الوجهة موجودة مسبقاً ولن يتم استبدالها: $to" to false)
            }
            val directOk = src.exists() && runCatching {
                dst.parentFile?.mkdirs()
                src.renameTo(dst)
            }.getOrDefault(false)
            if (directOk) {
                "تم نقل الملف بنجاح من $from إلى $to" to true
            } else {
                val res = Privileged.command(
                    context,
                    "mkdir -p ${shQuote(dst.parent ?: "/")} && mv -n ${shQuote(from)} ${shQuote(to)} 2>&1"
                )
                val msg = res.out.trim().ifBlank {
                    if (res.ok) "تم النقل بنجاح من $from إلى $to" else "فشل النقل برمز ${res.code}"
                }
                msg to res.ok
            }
        }
        else -> "أداة غير مدعومة: ${tool.name}" to false
    }
}

@Composable
fun AgentScreen(s: AppState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var input by remember { mutableStateOf("") }
    var apiKeyInput by remember { mutableStateOf(s.geminiApiKey) }
    var showKeyPanel by remember { mutableStateOf(s.geminiApiKey.isBlank()) }
    var keyStatus by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var testingKey by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var runningToolId by remember { mutableStateOf<String?>(null) }
    var epoch by remember { mutableIntStateOf(0) }

    val listState = rememberLazyListState()
    val messages = s.agentMessages

    val contextHint = remember {
        buildString {
            append("حالة الجهاز: ")
            append(if (s.rootOn) "الروت مفعّل" else "بدون روت (عادي/Shizuku)")
            append("، Termux: ")
            append(if (TermuxBridge.isInstalled(context)) "مثبت (HOME=${TermuxBridge.HOME_DIR})" else "غير مثبت")
        }
    }

    LaunchedEffect(s.geminiApiKey) {
        apiKeyInput = s.geminiApiKey
        if (s.geminiApiKey.isBlank()) showKeyPanel = true
    }

    LaunchedEffect(messages.size, loading) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.size - 1)
        }
    }

    fun closePendingTurnsBeforeNewPrompt() {
        var hist = s.agentApiHistory
        val closedMsgs = s.agentMessages.map { m ->
            if (m.pendingTools.isEmpty()) m
            else {
                val skippedResponses = m.pendingTools.map { t ->
                    GeminiTurnPart.FunctionResponse(
                        t.callId,
                        t.name,
                        JSONObject().put("rejected", "Skipped because user started a new prompt.")
                    )
                }
                val skippedLog = m.pendingTools.map { "تم تخطي هذه الخطوة لبدء طلب جديد." to false }
                if (m.rawModelParts.isNotEmpty()) {
                    hist = hist +
                        GeminiTurn("model", m.rawModelParts.map { GeminiTurnPart.RawJson(it) }) +
                        GeminiTurn("user", m.toolResponses + skippedResponses)
                }
                m.copy(
                    pendingTools = emptyList(),
                    rawModelParts = emptyList(),
                    toolResponses = emptyList(),
                    executedResults = m.executedResults + skippedLog
                )
            }
        }
        s.agentMessages = closedMsgs
        s.agentApiHistory = hist
    }

    suspend fun continueAfterTools(nextHistory: List<GeminiTurn>, myEpoch: Int) {
        if (s.geminiApiKey.isBlank()) return
        loading = true
        val next = GeminiAgent.query(s.geminiApiKey, trimAgentHistory(nextHistory), contextHint)
        if (myEpoch != epoch) return
        next.onSuccess { res ->
            s.agentMessages = s.agentMessages + ChatMessage(
                id = newMsgId(),
                sender = "agent",
                text = res.text,
                pendingTools = res.toolCalls,
                rawModelParts = if (res.toolCalls.isNotEmpty()) res.rawParts else emptyList()
            )
            if (res.toolCalls.isEmpty()) {
                val modelParts = if (res.rawParts.isNotEmpty()) {
                    res.rawParts.map { GeminiTurnPart.RawJson(it) }
                } else {
                    listOf(GeminiTurnPart.Text(res.text))
                }
                s.agentApiHistory = s.agentApiHistory + GeminiTurn("model", modelParts)
            }
        }.onFailure { err ->
            s.agentMessages = s.agentMessages + ChatMessage(
                id = newMsgId(),
                sender = "system",
                text = "خطأ: ${err.message}"
            )
        }
        loading = false
    }

    fun applyToolResult(
        msgId: String,
        tool: ToolCall,
        resultText: String,
        ok: Boolean,
        responseJson: JSONObject
    ): List<GeminiTurn>? {
        var flushed: List<GeminiTurn>? = null
        val fnResp = GeminiTurnPart.FunctionResponse(tool.callId, tool.name, responseJson)
        s.agentMessages = s.agentMessages.map { m ->
            if (m.id != msgId) m
            else {
                val remaining = m.pendingTools.filter { it.id != tool.id }
                val allResponses = m.toolResponses + fnResp
                val updatedExec = m.executedResults + (resultText to ok)
                if (remaining.isEmpty()) {
                    val modelParts = if (m.rawModelParts.isNotEmpty()) {
                        m.rawModelParts.map { GeminiTurnPart.RawJson(it) }
                    } else {
                        listOf(GeminiTurnPart.RawJson(JSONObject().put("functionCall", JSONObject().put("name", tool.name))))
                    }
                    val nextHist = s.agentApiHistory +
                        GeminiTurn("model", modelParts) +
                        GeminiTurn("user", allResponses)
                    s.agentApiHistory = nextHist
                    flushed = nextHist
                    m.copy(
                        pendingTools = emptyList(),
                        rawModelParts = emptyList(),
                        toolResponses = emptyList(),
                        executedResults = updatedExec
                    )
                } else {
                    m.copy(
                        pendingTools = remaining,
                        toolResponses = allResponses,
                        executedResults = updatedExec
                    )
                }
            }
        }
        return flushed
    }

    fun executeTool(msgId: String, tool: ToolCall) {
        if (runningToolId != null || loading) return
        val myEpoch = epoch
        runningToolId = tool.id
        scope.launch {
            val (output, ok) = runAndroidTool(context, tool)
            if (myEpoch != epoch) {
                runningToolId = null
                return@launch
            }
            val respJson = if (ok) {
                JSONObject().put("ok", true).put("result", output)
            } else {
                JSONObject().put("ok", false).put("error", output)
            }
            val flushed = applyToolResult(msgId, tool, output, ok, respJson)
            runningToolId = null
            if (flushed != null) {
                continueAfterTools(flushed, myEpoch)
            }
        }
    }

    fun rejectTool(msgId: String, tool: ToolCall) {
        if (runningToolId != null || loading) return
        val myEpoch = epoch
        val flushed = applyToolResult(
            msgId,
            tool,
            "تم رفض تشغيل الخطوة بواسطة المستخدم.",
            false,
            JSONObject().put("rejected", "User declined executing this step.")
        )
        if (flushed != null) {
            scope.launch { continueAfterTools(flushed, myEpoch) }
        }
    }

    fun executeAllTools(msgId: String, tools: List<ToolCall>) {
        if (runningToolId != null || loading || tools.isEmpty()) return
        val myEpoch = epoch
        scope.launch {
            for (tool in tools) {
                if (myEpoch != epoch) break
                runningToolId = tool.id
                val (output, ok) = runAndroidTool(context, tool)
                if (myEpoch != epoch) {
                    runningToolId = null
                    return@launch
                }
                val respJson = if (ok) {
                    JSONObject().put("ok", true).put("result", output)
                } else {
                    JSONObject().put("ok", false).put("error", output)
                }
                val flushed = applyToolResult(msgId, tool, output, ok, respJson)
                runningToolId = null
                if (flushed != null) {
                    continueAfterTools(flushed, myEpoch)
                    return@launch
                }
            }
        }
    }

    fun send(promptText: String) {
        val q = promptText.trim()
        if (q.isBlank() || loading || runningToolId != null) return
        if (s.geminiApiKey.isBlank()) {
            showKeyPanel = true
            s.agentMessages = s.agentMessages + ChatMessage(
                id = newMsgId(),
                sender = "system",
                text = "يرجى حفظ مفتاح Gemini API أولاً للبدء."
            )
            return
        }

        val myEpoch = epoch
        closePendingTurnsBeforeNewPrompt()

        val nextHistory = s.agentApiHistory + GeminiTurn("user", listOf(GeminiTurnPart.Text(q)))
        s.agentMessages = s.agentMessages + ChatMessage(id = newMsgId(), sender = "user", text = q)
        s.agentApiHistory = nextHistory
        input = ""
        loading = true

        scope.launch {
            val res = GeminiAgent.query(s.geminiApiKey, trimAgentHistory(nextHistory), contextHint)
            if (myEpoch != epoch) return@launch
            res.onSuccess { resp ->
                s.agentMessages = s.agentMessages + ChatMessage(
                    id = newMsgId(),
                    sender = "agent",
                    text = resp.text,
                    pendingTools = resp.toolCalls,
                    rawModelParts = if (resp.toolCalls.isNotEmpty()) resp.rawParts else emptyList()
                )
                if (resp.toolCalls.isEmpty()) {
                    val modelParts = if (resp.rawParts.isNotEmpty()) {
                        resp.rawParts.map { GeminiTurnPart.RawJson(it) }
                    } else {
                        listOf(GeminiTurnPart.Text(resp.text))
                    }
                    s.agentApiHistory = s.agentApiHistory + GeminiTurn("model", modelParts)
                }
            }.onFailure { err ->
                s.agentMessages = s.agentMessages + ChatMessage(
                    id = newMsgId(),
                    sender = "system",
                    text = "خطأ من الوكيل: ${err.message}"
                )
            }
            loading = false
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(Jard.colors.surfaceBase)
            .imePadding()
            .padding(14.dp)
    ) {
        // Top Header
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                T("الوكيل الذكي · Jard Agent", style = JardType.title)
                T("Gemini 3.5 Flash · Root + Termux", style = JardType.label, color = Jard.colors.inkQuiet)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (loading) {
                    Btn("إيقاف", {
                        epoch += 1
                        loading = false
                    })
                }
                Btn(if (showKeyPanel) "إخفاء المفتاح" else "المفتاح", { showKeyPanel = !showKeyPanel })
                Btn("جديد", {
                    epoch += 1
                    loading = false
                    runningToolId = null
                    s.resetAgentChat()
                })
                Btn("إغلاق", { s.page = Page.None })
            }
        }

        Spacer(Modifier.height(10.dp))

        // API Key configuration card
        if (showKeyPanel || s.geminiApiKey.isBlank()) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    T("مفتاح Google Gemini API", style = JardType.heading)
                    T("احصل على مفتاح مجاني من Google AI Studio والصقه هنا (يُحفظ محلياً فقط):", style = JardType.caption, color = Jard.colors.inkQuiet)
                    Spacer(Modifier.height(8.dp))
                    BasicTextField(
                        value = apiKeyInput,
                        onValueChange = {
                            keyStatus = null
                            apiKeyInput = it
                        },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(Jard.colors.surfaceBase)
                            .border(1.dp, Jard.colors.line)
                            .padding(8.dp),
                        textStyle = TextStyle(color = Jard.colors.ink, fontSize = 13.sp, fontFamily = JardMono),
                        cursorBrush = SolidColor(Jard.colors.ink)
                    )
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                        Btn("حفظ", {
                            keyStatus = null
                            s.saveGeminiApiKey(apiKeyInput)
                            if (s.geminiApiKey.isNotBlank()) showKeyPanel = false
                        }, kind = BtnKind.Primary)
                        Btn(if (testingKey) "يفحص…" else "اختبار", {
                            val candidate = apiKeyInput.trim().ifBlank { s.geminiApiKey }
                            if (candidate.isNotBlank() && !testingKey) {
                                testingKey = true
                                scope.launch {
                                    val r = GeminiAgent.testApiKey(candidate)
                                    keyStatus = r.fold(
                                        onSuccess = { true to it },
                                        onFailure = { false to (it.message ?: "فشل الاختبار") }
                                    )
                                    testingKey = false
                                }
                            }
                        }, enabled = !testingKey && (apiKeyInput.isNotBlank() || s.geminiApiKey.isNotBlank()))
                        if (s.geminiApiKey.isNotBlank()) {
                            Btn("مسح", {
                                keyStatus = null
                                apiKeyInput = ""
                                s.saveGeminiApiKey("")
                            })
                        }
                        Btn("AI Studio ↗", {
                            runCatching {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://aistudio.google.com/app/apikey")))
                            }
                        })
                    }
                    keyStatus?.let { (ok, text) ->
                        Spacer(Modifier.height(6.dp))
                        T(text, style = JardType.caption, color = if (ok) Jard.colors.accent else Jard.colors.statusSerious)
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
        }

        // Quick prompts chips
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Btn(
                "⚡ تثبيت Node بـ Termux",
                { send("تحقق هل Node.js مثبت في Termux، وثبته إذا لم يكن موجوداً") },
                enabled = !loading && runningToolId == null,
                modifier = Modifier.weight(1f)
            )
            Btn(
                "🌐 إنشاء موقع محلي",
                { send("أنشئ صفحة ويب بسيطة وشغّل سيرفر محلي عليها") },
                enabled = !loading && runningToolId == null,
                modifier = Modifier.weight(1f)
            )
        }

        Spacer(Modifier.height(10.dp))

        // Chat conversation log
        LazyColumn(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(Jard.colors.surfaceRaised)
                .border(1.dp, Jard.colors.line)
                .padding(10.dp),
            state = listState,
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            items(messages, key = { it.id }) { msg ->
                val isUser = msg.sender == "user"
                val isSystem = msg.sender == "system"

                Column(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 2.dp),
                    horizontalAlignment = if (isUser) Alignment.End else Alignment.Start
                ) {
                    Box(
                        Modifier
                            .widthIn(max = 330.dp)
                            .background(if (isUser) Jard.colors.surfaceSelected else Jard.colors.surfaceBase)
                            .border(1.dp, if (isSystem) Jard.colors.statusWarn else Jard.colors.line)
                            .padding(10.dp)
                    ) {
                        Column {
                            if (!isUser) {
                                T(
                                    if (isSystem) "تنبيه" else "جَرد Agent",
                                    style = JardType.label,
                                    color = if (isSystem) Jard.colors.statusWarn else Jard.colors.accent,
                                    modifier = Modifier.padding(bottom = 4.dp)
                                )
                            }
                            if (msg.text.isNotBlank()) {
                                T(msg.text, style = JardType.body)
                            }

                            if (msg.pendingTools.size > 1) {
                                Spacer(Modifier.height(8.dp))
                                Btn(
                                    "موافق على جميع الخطوات (${msg.pendingTools.size}) ✓",
                                    { executeAllTools(msg.id, msg.pendingTools) },
                                    kind = BtnKind.Primary,
                                    enabled = !loading && runningToolId == null
                                )
                            }

                            // Pending Tool Execution Card
                            msg.pendingTools.forEach { tool ->
                                Spacer(Modifier.height(8.dp))
                                Column(
                                    Modifier
                                        .fillMaxWidth()
                                        .background(Jard.colors.surfaceRaised)
                                        .border(1.dp, if (tool.isDangerous) Jard.colors.statusSerious else Jard.colors.accent)
                                        .padding(8.dp)
                                ) {
                                    val label = when (tool.name) {
                                        "execute_root_command" -> "⚡ أمر Superuser (Root)"
                                        "execute_termux_command" -> "🐧 أمر Termux Linux"
                                        "move_file" -> "📁 نقل ملف"
                                        "read_file" -> "📄 قراءة ملف"
                                        "list_directory" -> "📂 استعراض مجلد"
                                        else -> "📝 إنشاء ملف"
                                    }
                                    T(
                                        label,
                                        style = JardType.heading,
                                        color = if (tool.isDangerous) Jard.colors.statusSerious else Jard.colors.accent
                                    )
                                    T(tool.explanation, style = JardType.caption, color = Jard.colors.inkQuiet)
                                    Spacer(Modifier.height(4.dp))
                                    val preview = when (tool.name) {
                                        "create_file" -> {
                                            val c = (tool.args["content"] as? String).orEmpty()
                                            val snippet = if (c.length > 500) "${c.take(500)}\n... (${c.length} حرف)" else c
                                            "${tool.args["path"]}\n---\n$snippet"
                                        }
                                        "move_file" -> "${tool.args["from"]} ➔ ${tool.args["to"]}"
                                        else -> (tool.args["command"] ?: tool.args["path"] ?: tool.name).toString()
                                    }
                                    Box(
                                        Modifier
                                            .fillMaxWidth()
                                            .background(Jard.colors.surfaceBase)
                                            .border(1.dp, Jard.colors.line)
                                            .padding(6.dp)
                                    ) {
                                        BasicText(preview, style = TextStyle(color = Jard.colors.ink, fontSize = 12.sp, fontFamily = JardMono))
                                    }
                                    Spacer(Modifier.height(6.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Btn(
                                            if (runningToolId == tool.id) "ينفّذ…" else "موافق وتنفيذ ✓",
                                            { executeTool(msg.id, tool) },
                                            kind = BtnKind.Primary,
                                            enabled = !loading && runningToolId == null
                                        )
                                        Btn(
                                            "إلغاء ✕",
                                            { rejectTool(msg.id, tool) },
                                            enabled = !loading && runningToolId == null
                                        )
                                    }
                                }
                            }

                            // Executed results log
                            msg.executedResults.forEach { (res, ok) ->
                                Spacer(Modifier.height(6.dp))
                                Box(
                                    Modifier
                                        .fillMaxWidth()
                                        .background(Jard.colors.surfaceRaised)
                                        .border(1.dp, Jard.colors.line)
                                        .padding(6.dp)
                                ) {
                                    T(
                                        (if (ok) "✓ " else "✕ ") + res,
                                        style = JardType.caption,
                                        color = if (ok) Jard.colors.accent else Jard.colors.statusWarn
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (loading) {
                item {
                    T("الوكيل يفكر ويكتب الرد…", style = JardType.caption, color = Jard.colors.inkQuiet)
                }
            }
        }

        Spacer(Modifier.height(10.dp))

        // Input bar
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            BasicTextField(
                value = input,
                onValueChange = { input = it },
                modifier = Modifier
                    .weight(1f)
                    .background(Jard.colors.surfaceRaised)
                    .border(1.dp, Jard.colors.line)
                    .padding(12.dp),
                textStyle = TextStyle(color = Jard.colors.ink, fontSize = 14.sp),
                cursorBrush = SolidColor(Jard.colors.ink),
                enabled = !loading && runningToolId == null
            )
            Btn(
                "إرسال",
                { send(input) },
                kind = BtnKind.Primary,
                enabled = !loading && runningToolId == null && input.isNotBlank()
            )
        }
    }
}
