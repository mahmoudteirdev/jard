package app.jard.engine

import android.content.Context
import android.os.Environment
import android.os.StatFs
import java.io.File
import java.io.RandomAccessFile
import java.util.Locale

data class FlashWearInfo(
    val supported: Boolean,
    val type: String, // "eMMC", "UFS", "Unknown"
    val wearPercentEst: String, // e.g. "0% - 10%", "10% - 20%"
    val preEolStatus: String, // "Normal", "Warning", "Urgent", "Unknown"
    val rawLifeTime: String,
    val explanationAr: String,
    val explanationEn: String,
)

data class StorageBenchResult(
    val writeMbS: Double,
    val readMbS: Double,
    val testedBytes: Long,
)

object StorageHealth {

    /**
     * Reads eMMC/UFS hardware life time counters from Linux sysfs.
     * Uses Shizuku or root if needed, or direct file reading.
     */
    fun readFlashWear(context: Context): FlashWearInfo {
        // 1. Try eMMC life_time
        val emmcPaths = listOf(
            "/sys/block/mmcblk0/device/life_time",
            "/sys/class/block/mmcblk0/device/life_time"
        )
        for (path in emmcPaths) {
            val content = readFileOrPrivileged(context, path)?.trim()
            if (!content.isNullOrEmpty()) {
                return parseEmmcLifeTime(content, readFileOrPrivileged(context, "/sys/block/mmcblk0/device/pre_eol_info")?.trim())
            }
        }

        // 2. Try UFS health descriptors / sysfs nodes (do not invent readings if hex fields are missing)
        val ufsBases = listOf(
            "/sys/devices/platform/13520000.ufs/health_descriptor",
            "/sys/class/ufs/health_descriptor"
        )
        for (base in ufsBases) {
            val estA = readFileOrPrivileged(context, "$base/life_time_estimation_a")?.trim()
            val estB = readFileOrPrivileged(context, "$base/life_time_estimation_b")?.trim()
            val eol = readFileOrPrivileged(context, "$base/eol_info")?.trim()
            val combined = listOfNotNull(estA, estB).joinToString(" ")
            if (combined.isNotBlank()) {
                return parseJedecLifeTime("UFS", combined, eol)
            }
        }

        val ufsHealthPaths = listOf(
            "/sys/devices/platform/13520000.ufs/health_descriptor",
            "/sys/class/ufs/health_descriptor",
            "/sys/kernel/debug/ufs/health"
        )
        for (path in ufsHealthPaths) {
            val content = readFileOrPrivileged(context, path)?.trim()
            if (!content.isNullOrEmpty()) {
                return parseUfsHealthBlob(content)
            }
        }

        // If not accessible via sysfs directly
        return FlashWearInfo(
            supported = false,
            type = "فلاش تخزين داخلي",
            wearPercentEst = "غير متاح بدون روت / Shizuku",
            preEolStatus = "غير معروف",
            rawLifeTime = "",
            explanationAr = "قراءة تآكل خلايا الفلاش تتطلب تصريح Shizuku أو روت للوصول إلى سجلات نواة لينكس المباشرة.",
            explanationEn = "Direct flash wear reading requires Shizuku or Root to access Linux kernel sysfs registers."
        )
    }

    private fun readFileOrPrivileged(context: Context, path: String): String? {
        val f = File(path)
        if (f.isFile && f.canRead()) {
            return runCatching { f.readText() }.getOrNull()
        }
        val res = Privileged.command(context, "cat '$path' 2>/dev/null")
        if (res.ok && res.out.isNotBlank()) {
            return res.out
        }
        return null
    }

    private fun parseUfsHealthBlob(content: String): FlashWearInfo {
        val regexA = Regex("""bDeviceLifeTimeEstA\s*[:=]\s*(0x[0-9a-fA-F]+|[0-9]+)""")
        val regexB = Regex("""bDeviceLifeTimeEstB\s*[:=]\s*(0x[0-9a-fA-F]+|[0-9]+)""")
        val regexEol = Regex("""bPreEOLInfo\s*[:=]\s*(0x[0-9a-fA-F]+|[0-9]+)""")
        val a = regexA.find(content)?.groupValues?.getOrNull(1)
        val b = regexB.find(content)?.groupValues?.getOrNull(1)
        val eol = regexEol.find(content)?.groupValues?.getOrNull(1)
        val combined = listOfNotNull(a, b).joinToString(" ")
        if (combined.isNotBlank()) {
            return parseJedecLifeTime("UFS", combined, eol)
        }
        return FlashWearInfo(
            supported = true,
            type = "UFS",
            wearPercentEst = "غير متاح من النظام",
            preEolStatus = "غير معروف",
            rawLifeTime = content.take(240),
            explanationAr = "أعاد النظام سجلاً خاماً لـ UFS دون قيم تآكل قياسية.",
            explanationEn = "The system returned raw UFS descriptor output without standard wear counters."
        )
    }

    private fun parseEmmcLifeTime(lifeTime: String, preEol: String?): FlashWearInfo =
        parseJedecLifeTime("eMMC", lifeTime, preEol)

    private fun parseJedecLifeTime(chipType: String, lifeTime: String, preEol: String?): FlashWearInfo {
        // JEDEC eMMC/UFS lifetime format: "0x01 0x01" representing type A and type B estimates (0x01 = 0-10% .. 0x0B = >100%)
        val tokens = lifeTime.split("\\s+".toRegex()).mapNotNull {
            val clean = it.trim().lowercase()
            when {
                clean.startsWith("0x") -> clean.removePrefix("0x").toIntOrNull(16)
                else -> clean.toIntOrNull(10) ?: clean.toIntOrNull(16)
            }
        }.filter { it > 0 }
        val maxVal = tokens.maxOrNull() ?: 0

        val (wearStr, expAr, expEn) = when (maxVal) {
            1 -> Triple("0% - 10%", "استهلاك خلايا الذاكرة طفيف جداً (أقل من 10%). الشريحة بحالة ممتازة كأنها جديدة.", "Very low flash cell wear (< 10%). The chip is in excellent condition like new.")
            2 -> Triple("10% - 20%", "استهلاك طبيعي للذاكرة (10% - 20%). الشريحة بحالة صحية ممتازة.", "Normal flash wear (10% - 20%). Chip is in healthy state.")
            3 -> Triple("20% - 30%", "استهلاك معتدل للذاكرة (20% - 30%). سنوات طويلة من الاستخدام متبقية.", "Moderate flash wear (20% - 30%). Many years of lifespan remaining.")
            4 -> Triple("30% - 40%", "استهلاك متوسط (30% - 40%).", "Average wear (30% - 40%).")
            5 -> Triple("40% - 50%", "استهلاك يقارب نصف العمر الافتراضي (40% - 50%).", "Nearly half of rated lifespan used (40% - 50%).")
            6 -> Triple("50% - 60%", "استهلاك تجاوز المنتصف (50% - 60%). يُنصح بالنسخ الاحتياطي المنتظم.", "Over half lifespan used (50% - 60%). Regular backups recommended.")
            7 -> Triple("60% - 70%", "استهلاك متقدم (60% - 70%).", "Advanced wear (60% - 70%).")
            8 -> Triple("70% - 80%", "استهلاك عالٍ (70% - 80%).", "High wear (70% - 80%).")
            9 -> Triple("80% - 90%", "تحذير: الذاكرة تقترب من نهاية عمرها المصنعي (80% - 90%).", "Warning: Storage is approaching its factory endurance limit (80% - 90%).")
            10 -> Triple("90% - 100%", "تحذير حرج: الذاكرة استهلكت أكثر من 90% من دورات الكتابة.", "Critical warning: Storage has used > 90% of write endurance.")
            11 -> Triple("> 100%", "تجاوز العمر الافتراضي: الشريحة قد تتلف في أي وقت. انسخ بياناتك فوراً!", "Exceeded endurance: Chip may fail anytime. Back up immediately!")
            else -> Triple("غير معروف", "لم يعطِ النظام قيمة قياسية لاستهلاك الخلايا.", "The system did not report a standard cell wear value.")
        }

        val eolVal = preEol?.trim()?.lowercase()?.let { s ->
            if (s.startsWith("0x")) s.removePrefix("0x").toIntOrNull(16) else s.toIntOrNull(10)
        }
        val eolText = when (eolVal) {
            1 -> "طبيعي (استهلاك أقل من 80% من الكتل الاحتياطية)"
            2 -> "تحذير (تم استهلاك 80% من الكتل الاحتياطية)"
            3 -> "حرج (تم استهلاك 90% من الكتل الاحتياطية)"
            else -> "غير معروف"
        }

        return FlashWearInfo(
            supported = true,
            type = chipType,
            wearPercentEst = wearStr,
            preEolStatus = eolText,
            rawLifeTime = lifeTime,
            explanationAr = expAr,
            explanationEn = expEn
        )
    }

    /**
     * Measures real sequential write and read speed on device storage in MB/s.
     * Uses a temporary file in internal cache, written and cleaned immediately.
     */
    fun benchmarkStorage(context: Context, testSizeMb: Int = 16): StorageBenchResult {
        val testFile = File(context.cacheDir, "jard_bench_tmp.bin")
        val sizeBytes = testSizeMb.toLong() * 1024L * 1024L
        val chunk = ByteArray(64 * 1024) { (it and 0xFF).toByte() }

        var writeSpeed = 0.0
        var readSpeed = 0.0

        try {
            // Write test
            val tWriteStart = System.nanoTime()
            RandomAccessFile(testFile, "rw").use { raf ->
                var written = 0L
                while (written < sizeBytes) {
                    val toWrite = minOf(chunk.size.toLong(), sizeBytes - written).toInt()
                    raf.write(chunk, 0, toWrite)
                    written += toWrite
                }
                raf.fd.sync()
            }
            val tWriteEnd = System.nanoTime()
            val writeSec = ((tWriteEnd - tWriteStart) / 1_000_000_000.0).coerceAtLeast(1e-6)
            writeSpeed = (testSizeMb.toDouble()) / writeSec

            // Read test
            val tReadStart = System.nanoTime()
            RandomAccessFile(testFile, "r").use { raf ->
                var read = 0L
                while (read < sizeBytes) {
                    val toRead = minOf(chunk.size.toLong(), sizeBytes - read).toInt()
                    val n = raf.read(chunk, 0, toRead)
                    if (n <= 0) break
                    read += n
                }
            }
            val tReadEnd = System.nanoTime()
            val readSec = ((tReadEnd - tReadStart) / 1_000_000_000.0).coerceAtLeast(1e-6)
            readSpeed = (testSizeMb.toDouble()) / readSec
        } catch (_: Exception) {
            // Safe fallback
        } finally {
            testFile.delete()
        }

        return StorageBenchResult(
            writeMbS = writeSpeed,
            readMbS = readSpeed,
            testedBytes = sizeBytes
        )
    }
}
