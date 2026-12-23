package cn.yusheng.autograding

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.concurrent.thread

class NodeRuntime(private val context: Context, private val bridge: NativeBridgeServer) {
    private val app = File(context.filesDir, "app")
    private val logs = ArrayDeque<String>()
    private val outgoing = Executors.newSingleThreadExecutor()
    @Volatile private var child: Process? = null
    @Volatile private var closed = false
    @Volatile private var endpoint = ""
    private var token = ""

    private fun install(progress: (Int) -> Unit) {
        val assets = context.assets
        val version = assets.open("app/bundle-version.txt").bufferedReader().use { it.readText() }
        val marker = File(app, "bundle-version.txt")
        if (marker.isFile && marker.readText() == version) return
        app.deleteRecursively()
        val files = assets.open("app/bundle-files.txt").bufferedReader().use { it.readLines() }
        var percent = 0
        progress(percent)
        files.forEachIndexed { index, name ->
            if (closed) return
            val dest = File(app, name)
            dest.parentFile?.mkdirs()
            assets.open("app/$name").use { input -> dest.outputStream().use { input.copyTo(it) } }
            val next = (index + 1) * 100 / files.size
            if (next != percent) {
                percent = next
                progress(percent)
            }
        }
        marker.writeText(version)
    }

    private fun log(line: String) = synchronized(logs) {
        if (logs.size == 200) logs.removeFirst()
        logs.addLast(line)
    }

    fun start(ready: (String, String) -> Unit, failed: (String) -> Unit, progress: (Int) -> Unit) {
        thread(name = "node-runtime") {
            try {
                install(progress)
                if (closed) return@thread
                val lib = context.applicationInfo.nativeLibraryDir
                val bin = "$lib/libnode_bin.so"
                val data = File(context.filesDir, "data").apply { mkdirs() }.absolutePath
                val temp = context.cacheDir.absolutePath
                val runtime = File(app, "runtime").absolutePath
                val builder = ProcessBuilder(bin, File(app, "android/host/android-host.cjs").absolutePath).directory(app)
                builder.environment().apply {
                    putAll(mapOf("HOME" to data, "TMPDIR" to temp, "TMP" to temp, "TEMP" to temp,
                        "JW_CLI_ROOT" to runtime, "JW_MODEL_CATALOG" to "$data/model-catalog.json",
                        "DISABLE_AUTOUPDATER" to "1", "CODEBUDDY_DISABLE_AUTOUPDATE" to "1",
                        "ANDROID_USER_DATA" to data, "ANDROID_TEMP" to temp, "ANDROID_RUNTIME_DIR" to runtime,
                        "ANDROID_NODE_BIN" to bin, "ANDROID_BRIDGE_URL" to bridge.url, "ANDROID_BRIDGE_TOKEN" to bridge.token,
                        "LD_LIBRARY_PATH" to listOfNotNull(lib, get("LD_LIBRARY_PATH")).joinToString(":")))
                }
                val process = builder.start()
                child = process
                if (closed) process.destroy()
                thread(name = "node-stderr") { process.errorStream.bufferedReader().useLines { it.forEach(::log) } }
                process.inputStream.bufferedReader().useLines { lines ->
                    for (line in lines) {
                        if (line.startsWith("ANDROID_HOST_READY ")) {
                            val info = JSONObject(line.substringAfter(' '))
                            token = info.getString("token")
                            endpoint = "http://127.0.0.1:${info.getInt("port")}"
                            ready("$endpoint/index.html", token)
                        } else log(line)
                    }
                }
                val code = process.waitFor()
                if (!closed) failed("Node 已退出 ($code)\n" + synchronized(logs) { logs.takeLast(8).joinToString("\n") })
            } catch (e: Exception) {
                if (!closed) failed(e.message ?: "启动失败")
            }
        }
    }

    fun post(op: String, body: JSONObject = JSONObject()) {
        if (endpoint.isEmpty() || closed) return
        outgoing.execute {
            val native = op == "cloud"
            val url = URL(endpoint + if (native) "/api/native" else "/api/desk")
            val connection = url.openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 5000
                connection.readTimeout = 10000
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                if (native) connection.setRequestProperty("X-Bridge-Token", bridge.token)
                else connection.setRequestProperty("X-Desk-Token", token)
                val bytes = JSONObject().put("op", op).put("body", body).toString().toByteArray()
                connection.outputStream.use { it.write(bytes) }
                connection.inputStream.use { it.readBytes() }
            } catch (e: Exception) { log(e.toString()) }
            finally { connection.disconnect() }
        }
    }

    fun close() {
        closed = true
        child?.destroy()
        outgoing.shutdownNow()
    }
}
