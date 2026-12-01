package app.jard.engine

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Base64
import java.io.File

object TermuxBridge {
    const val PACKAGE_NAME = "com.termux"
    const val BASE_DIR = "/data/data/com.termux/files"
    const val USR_DIR = "$BASE_DIR/usr"
    const val HOME_DIR = "$BASE_DIR/home"
    const val BIN_DIR = "$USR_DIR/bin"

    fun isInstalled(context: Context): Boolean = runCatching {
        context.packageManager.getPackageInfo(PACKAGE_NAME, 0)
        true
    }.getOrDefault(false)

    private fun termuxUid(context: Context): Int? = runCatching {
        context.packageManager.getApplicationInfo(PACKAGE_NAME, 0).uid
    }.getOrNull()

    fun isTermuxPath(path: String): Boolean =
        path == BASE_DIR || path.startsWith("$BASE_DIR/")

    /**
     * Executes a command within Termux's Linux userspace environment.
     * - When Root is enabled: runs synchronously via `su` while targeting Termux's own UID
     *   (or repairing UID ownership afterwards) so `pkg` / `npm` files are not corrupted as root:root.
     * - Without Root: dispatches Termux's official `com.termux.RUN_COMMAND` intent.
     */
    fun runInTermux(context: Context, command: String): CommandResult {
        if (!isInstalled(context)) {
            return CommandResult(-1, "تطبيق Termux غير مثبت على هذا الجهاز.")
        }
        if (command.isBlank()) {
            return CommandResult(-1, "الأمر فارغ.")
        }

        val fullScript = """
            export PREFIX=$USR_DIR
            export PATH=$BIN_DIR:${'$'}PATH
            export LD_LIBRARY_PATH=$USR_DIR/lib
            export HOME=$HOME_DIR
            export TMPDIR=$USR_DIR/tmp
            mkdir -p "${'$'}TMPDIR" "${'$'}HOME" 2>/dev/null
            cd "${'$'}HOME" || exit 1
            $command
        """.trimIndent()

        if (Privileged.level(context) == Access.Root) {
            val uid = termuxUid(context)
            val b64 = Base64.encodeToString(fullScript.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
            val shell = if (File("$BIN_DIR/bash").exists()) "$BIN_DIR/bash" else "$BIN_DIR/sh"
            val tmpScript = "$USR_DIR/tmp/.jard_cmd_${System.nanoTime()}.sh"

            val rootWrapper = if (uid != null && uid > 0) {
                """
                mkdir -p "$USR_DIR/tmp"
                if [ -x "$BIN_DIR/base64" ]; then
                  printf '%s' '$b64' | "$BIN_DIR/base64" -d > "$tmpScript"
                else
                  printf '%s' '$b64' | base64 -d > "$tmpScript"
                fi
                chown $uid:$uid "$tmpScript" 2>/dev/null
                chmod 700 "$tmpScript" 2>/dev/null
                if su $uid -c "id" >/dev/null 2>&1; then
                  su $uid -c "HOME=$HOME_DIR PREFIX=$USR_DIR PATH=$BIN_DIR:${'$'}PATH $shell '$tmpScript'"
                  JARD_RC=${'$'}?
                else
                  "$shell" "$tmpScript"
                  JARD_RC=${'$'}?
                  chown -R $uid:$uid "$HOME_DIR" "$USR_DIR/tmp" 2>/dev/null
                fi
                rm -f "$tmpScript"
                exit ${'$'}JARD_RC
                """.trimIndent()
            } else {
                """
                if [ -x "$BIN_DIR/base64" ]; then
                  printf '%s' '$b64' | "$BIN_DIR/base64" -d | "$shell"
                else
                  printf '%s' '$b64' | base64 -d | "$shell"
                fi
                """.trimIndent()
            }
            return Privileged.rootCommand(context, rootWrapper)
        }

        // Non-root fallback: dispatch Termux RUN_COMMAND service intent
        return dispatchRunCommandIntent(context, fullScript)
    }

    fun dispatchRunCommandIntent(context: Context, script: String): CommandResult {
        val intent = Intent().apply {
            action = "com.termux.RUN_COMMAND"
            component = ComponentName(PACKAGE_NAME, "com.termux.app.RunCommandService")
            putExtra("com.termux.RUN_COMMAND_PATH", "$BIN_DIR/sh")
            putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf("-c", script))
            putExtra("com.termux.RUN_COMMAND_WORKDIR", HOME_DIR)
            putExtra("com.termux.RUN_COMMAND_BACKGROUND", false)
        }
        return runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
            CommandResult(
                0,
                "تم إرسال الأمر إلى Termux عبر RUN_COMMAND لعدم تفعيل صلاحية الروت. راقب نافذة Termux (تأكد من تفعيل allow-external-apps=true في ~/.termux/termux.properties)."
            )
        }.getOrElse { err ->
            CommandResult(
                -1,
                "تعذر تشغيل الأمر في Termux: فعّل صلاحية الروت في جَرد أو فعّل allow-external-apps=true في Termux. (${err.message})"
            )
        }
    }

    /** Writes a UTF-8 file using root when standard File access is blocked (e.g. /data/data/com.termux). */
    fun writeFileWithRoot(context: Context, path: String, content: String): CommandResult {
        if (Privileged.level(context) != Access.Root) {
            return CommandResult(-1, "صلاحية الروت غير مفعلة للكتابة في المسار المحمي: $path")
        }
        val b64 = Base64.encodeToString(content.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        val quotedPath = "'" + path.replace("'", "'\\''") + "'"
        val parent = File(path).parent ?: "/"
        val quotedParent = "'" + parent.replace("'", "'\\''") + "'"
        val uid = if (isTermuxPath(path)) termuxUid(context) else null
        val chownLine = if (uid != null && uid > 0) "chown $uid:$uid $quotedPath 2>/dev/null" else ""
        val script = """
            mkdir -p $quotedParent || exit 1
            if [ -x "$BIN_DIR/base64" ]; then
              printf '%s' '$b64' | "$BIN_DIR/base64" -d > $quotedPath
            else
              printf '%s' '$b64' | base64 -d > $quotedPath
            fi
            RC=${'$'}?
            $chownLine
            exit ${'$'}RC
        """.trimIndent()
        return Privileged.rootCommand(context, script)
    }

    /**
     * Checks if a specific tool (e.g. node, python, git) is installed in Termux.
     */
    fun hasTool(context: Context, toolName: String): Boolean {
        if (!toolName.matches(Regex("[A-Za-z0-9_.-]+"))) return false
        val check = runInTermux(context, "command -v -- '$toolName'")
        return check.ok && check.out.isNotBlank()
    }

    /**
     * Launches the Termux app foreground activity.
     */
    fun openTermux(context: Context) {
        val launchIntent = context.packageManager.getLaunchIntentForPackage(PACKAGE_NAME)
        if (launchIntent != null) {
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(launchIntent)
        }
    }
}
