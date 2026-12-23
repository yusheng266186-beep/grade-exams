package cn.yusheng.autograding

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
import android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
import android.webkit.*
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.core.content.FileProvider
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import kotlin.concurrent.thread

@SuppressLint("SetJavaScriptEnabled")
class MainActivity : ComponentActivity() {
    private lateinit var bridge: NativeBridgeServer
    private lateinit var node: NodeRuntime
    private lateinit var cloud: CloudWebViewManager
    private lateinit var work: WebView
    private lateinit var shade: LinearLayout
    private lateinit var bar: LinearLayout
    private lateinit var progress: TextView
    private lateinit var status: TextView
    private lateinit var back: Button
    private lateinit var dim: Button
    private lateinit var bars: WindowInsetsControllerCompat
    private var safe = Insets.NONE
    private var imePx = 0
    private var exitUntil = 0L
    private var running = false
    private var loaded = false
    private var stopped = false
    private var auth: AlertDialog? = null
    private var incoming: Uri? = null
    private var opening: Reply? = null
    private var saving: Pair<String, Reply>? = null
    private val exports = mutableMapOf<String, Pair<Uri, String>>()
    private var fileChooser: ValueCallback<Array<Uri>>? = null
    private val photoDir by lazy { File(cacheDir, "camera") }
    private var photo: Uri? = null
    private val camera = registerForActivityResult(TakePicture()) { saved ->
        fileChooser?.onReceiveValue(if (saved) photo?.let { arrayOf(it) } else null)
        fileChooser = null
        photo = null
    }
    private val materials = registerForActivityResult(OpenMultipleDocuments()) { uris ->
        fileChooser?.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        fileChooser = null
    }
    private val notification = registerForActivityResult(RequestPermission()) {}
    private val open = registerForActivityResult(OpenDocument()) { receive(listOfNotNull(it)) }
    private val images = registerForActivityResult(OpenMultipleDocuments()) { receive(it) }
    private val create = registerForActivityResult(CreateDocument("*/*")) { uri ->
        val (name, reply) = saving ?: return@registerForActivityResult
        saving = null
        val result = JSONObject().put("canceled", uri == null)
        if (uri != null) {
            val path = File(cacheDir, UUID.randomUUID().toString() + "." + name.substringAfterLast('.')).absolutePath
            exports[path] = uri to name
            result.put("filePath", path)
        }
        reply.complete(result)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()

    private fun syncInsets() {
        val nativeBar = bar.visibility == View.VISIBLE
        val dark = shade.visibility == View.VISIBLE
        bars.isAppearanceLightStatusBars = !nativeBar && !dark
        bars.isAppearanceLightNavigationBars = !dark
        bar.setPadding(safe.left + dp(8), safe.top + dp(6), safe.right + dp(8), dp(6))
        if (!loaded) return
        val density = resources.displayMetrics.density
        val top = if (nativeBar) 0 else safe.top
        val bottom = if (imePx > 0) 0 else safe.bottom
        work.evaluateJavascript("""
            (()=>{
              const style = document.documentElement.style;
              style.setProperty('--sat','${top / density}px');
              style.setProperty('--sab','${bottom / density}px');
              style.setProperty('--sal','${safe.left / density}px');
              style.setProperty('--sar','${safe.right / density}px');
              style.setProperty('--ime-open','${if (imePx > 0) 1 else 0}');
            })()
        """.trimIndent(), null)
    }

    private fun acceptTypes(params: WebChromeClient.FileChooserParams): Array<String> {
        val types = params.acceptTypes.flatMap { it.split(',') }.mapNotNull { entry ->
            when (val type = entry.trim().lowercase()) {
                ".png", ".jpg", ".jpeg", ".webp" -> "image/*"
                ".pdf" -> "application/pdf"
                ".docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                ".md", ".txt" -> "text/*"
                else -> if ('/' in type) type else MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.removePrefix("."))
            }
        }.distinct()
        return types.ifEmpty { listOf("*/*") }.toTypedArray()
    }

    private fun button(text: String, action: () -> Unit) = Button(this).apply {
        this.text = text
        textSize = 14f
        minWidth = 0
        minimumWidth = 0
        minHeight = dp(46)
        setPadding(dp(14), dp(8), dp(14), dp(8))
        setTextColor(Color.WHITE)
        background = GradientDrawable().apply {
            cornerRadius = dp(15).toFloat()
            setColor(Color.rgb(39, 64, 87))
        }
        setOnClickListener { action() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        KeystoreVault.init(filesDir)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        bars = WindowInsetsControllerCompat(window, window.decorView)
        val ice = Color.parseColor("#EFF7FA")
        val root = FrameLayout(this).apply { setBackgroundColor(ice) }
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        bar = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setBackgroundColor(Color.rgb(16, 32, 49))
        }
        back = button("返回工作台") { hideCloud() }
        dim = button("暗屏省电") { shade(true) }
        status = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.rgb(224, 239, 251))
            setPadding(dp(6), 0, dp(6), 0)
        }
        bar.addView(back)
        bar.addView(status, LinearLayout.LayoutParams(0, -2, 1f))
        bar.addView(dim)
        column.addView(bar, -1, -2)
        val pages = FrameLayout(this)
        column.addView(pages, LinearLayout.LayoutParams(-1, 0, 1f))
        root.addView(column)
        work = WebView(this)
        work.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        // The reference editor and assistant use HTML file inputs and FileReader.
        work.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
                fileChooser?.onReceiveValue(null)
                fileChooser = callback
                if (params.isCaptureEnabled) {
                    photoDir.mkdirs()
                    val file = File.createTempFile("paper-", ".jpg", photoDir)
                    val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.camera", file)
                    photo = uri
                    try {
                        camera.launch(uri)
                    } catch (_: android.content.ActivityNotFoundException) {
                        materials.launch(arrayOf("image/*"))
                    }
                } else materials.launch(acceptTypes(params))
                return true
            }
        }
        pages.addView(work)
        val platform = FrameLayout(this).apply { visibility = View.GONE }
        // The first portal layout supplies the actual bounds below the toolbar and above the Dock.
        pages.addView(platform, 0, 0)
        val splash = TextView(this).apply {
            text = "正在准备阅卷工作台…"
            textSize = 17f
            gravity = Gravity.CENTER
            setBackgroundColor(ice)
            setTextColor(Color.rgb(25, 57, 86))
        }
        pages.addView(splash)
        root.addView(makeShade())
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            imePx = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            column.setPadding(0, 0, 0, imePx)
            syncInsets()
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
        cloud = CloudWebViewManager(platform, work, { node.post("cloud", it) }, ::toolbar)
        bridge = NativeBridgeServer(::dispatch)
        node = NodeRuntime(this, bridge)
        node.start({ url, token -> runOnUiThread {
            if (isDestroyed) return@runOnUiThread
            work.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = request.isForMainFrame
                override fun onPageFinished(view: WebView, page: String) {
                    if (page != url) return
                    loaded = true
                    syncInsets()
                    splash.visibility = View.GONE
                    deliverImport()
                }
            }
            work.loadUrl(url, mapOf("X-Desk-Token" to token))
        } }, { message -> runOnUiThread {
            splash.text = message
            splash.visibility = View.VISIBLE
            if (running) grading(JSONObject().put("type", "finished"))
        } }, { percent -> runOnUiThread {
            splash.text = "正在准备阅卷工作台（$percent%）"
        } })
        onBackPressedDispatcher.addCallback(this) {
            when {
                shade.visibility == View.VISIBLE -> Unit
                back.visibility == View.VISIBLE && bar.visibility == View.VISIBLE -> {
                    if (cloud.canGoBack()) cloud.goBack() else hideCloud()
                }
                loaded -> work.evaluateJavascript("window.androidDesk?.('back')") { handled ->
                    if (handled == "false") confirmExit() else exitUntil = 0L
                }
                else -> confirmExit()
            }
        }
        accept(intent)
        if (Build.VERSION.SDK_INT >= 33 && savedInstanceState == null)
            notification.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun confirmExit() {
        val now = SystemClock.elapsedRealtime()
        if (now < exitUntil) finish() else {
            exitUntil = now + 2000
            Toast.makeText(this, "再按一次退出自动阅卷", Toast.LENGTH_SHORT).show()
        }
    }

    private fun toolbar(visible: Boolean) {
        val wasVisible = bar.visibility == View.VISIBLE
        bar.visibility = if (visible || running) View.VISIBLE else View.GONE
        back.visibility = if (visible) View.VISIBLE else View.GONE
        dim.visibility = if (running) View.VISIBLE else View.GONE
        status.text = if (running) progress.text else "智慧教育云"
        if (wasVisible != (bar.visibility == View.VISIBLE)) syncInsets()
        if (visible) exitUntil = 0L
    }

    private fun hideCloud() { work.evaluateJavascript("window.portalRoute('work')", null) }

    @SuppressLint("ClickableViewAccessibility")
    private fun makeShade(): View {
        progress = TextView(this).apply {
            setTextColor(Color.rgb(205, 222, 237))
            textSize = 26f
            gravity = Gravity.CENTER
            setTypeface(typeface, Typeface.BOLD)
        }
        val unlock = Runnable { shade(false) }
        shade = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            visibility = View.GONE
            setBackgroundColor(Color.BLACK)
            setPadding(dp(20), dp(12), dp(20), dp(12))
            addView(TextView(context).apply {
                text = "暗屏省电 · 已锁定触控"
                textSize = 14f
                setTextColor(Color.rgb(137, 165, 189))
                setPadding(0, 0, 0, dp(14))
            })
            addView(progress)
            addView(TextView(context).apply {
                text = "长按空白处 1 秒解锁"
                textSize = 16f
                setTextColor(Color.LTGRAY)
                setPadding(0, dp(14), 0, dp(36))
            })
            addView(button("本批后暂停") {
                node.post("pauseAfterBatch")
                progress.text = "本批结束后暂停"
            })
            setOnTouchListener { v, event ->
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> v.postDelayed(unlock, 1000)
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> v.removeCallbacks(unlock)
                }
                true
            }
        }
        return shade
    }

    private fun shade(show: Boolean) {
        shade.visibility = if (show) View.VISIBLE else View.GONE
        window.attributes = window.attributes.apply { screenBrightness = if (show) 0.06f else -1f }
        syncInsets()
    }

    private fun grading(b: JSONObject) {
        val type = b.getString("type")
        running = type != "finished"
        val count = b.optInt("count")
        val total = b.optInt("total")
        progress.text = if (total > 0) "已阅 $count / $total 份" else "正在阅卷"
        if (!running) shade(false)
        toolbar(back.visibility == View.VISIBLE && bar.visibility == View.VISIBLE)
        val service = Intent(this, GradingService::class.java)
        if (!running) {
            stopService(service)
            return
        }
        service.putExtra("count", count).putExtra("total", total)
            .putExtra("text", progress.text.toString()).putExtra("finished", false)
        if (type == "started") {
            if (stopped) node.post("pauseAfterBatch")
            runCatching { startForegroundService(service) }
        } else if (!stopped) {
            runCatching { startService(service) }
        }
    }

    override fun onStart() { super.onStart(); stopped = false }
    override fun onStop() {
        stopped = true
        if (running) node.post("pauseAfterBatch")
        cloud.flush()
        super.onStop()
    }

    override fun onDestroy() {
        auth?.dismiss()
        node.close()
        bridge.close()
        cloud.close()
        work.destroy()
        photoDir.deleteRecursively()
        stopService(Intent(this, GradingService::class.java))
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        accept(intent)
    }

    private fun accept(intent: Intent) {
        val uri = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
            else -> null
        } ?: return
        if (uri.scheme != "content") return
        incoming = uri
        deliverImport()
    }

    private fun deliverImport() {
        if (loaded && incoming != null)
            work.evaluateJavascript("window.androidDesk?.('import')", null)
    }

    private fun receive(uris: List<Uri>) {
        val reply = opening ?: return
        opening = null
        thread {
            val folder = File(cacheDir, UUID.randomUUID().toString())
            try {
                val paths = JSONArray()
                uris.forEachIndexed { index, uri ->
                    val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                        if (it.moveToFirst()) it.getString(0) else null
                    } ?: "作业.autograde.zip"
                    val file = File(File(folder, index.toString()).apply { mkdirs() }, File(name).name)
                    require(file.name !in listOf("", ".", ".."))
                    requireNotNull(contentResolver.openInputStream(uri)).use { input -> file.outputStream().use { input.copyTo(it) } }
                    paths.put(file.absolutePath)
                }
                reply.complete(JSONObject().put("canceled", uris.isEmpty()).put("filePaths", paths)
                    .put("importDir", folder.absolutePath))
            } catch (e: Exception) {
                folder.deleteRecursively()
                reply.completeExceptionally(e)
            }
        }
    }

    private fun commit(path: String, reply: Reply) {
        val (uri, name) = requireNotNull(exports.remove(path))
        thread {
            try {
                val file = File(path)
                file.inputStream().use { input ->
                    requireNotNull(contentResolver.openOutputStream(uri, "wt")).use { input.copyTo(it) }
                }
                reply.complete(name)
                runOnUiThread {
                    if (!isDestroyed) AlertDialog.Builder(this).setTitle("文件已保存").setMessage(name)
                        .setNegativeButton("完成", null).setPositiveButton("分享") { _, _ ->
                            val share = Intent(Intent.ACTION_SEND).setType(if (name.endsWith(".zip")) "application/zip" else contentResolver.getType(uri) ?: "*/*")
                                .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            startActivity(Intent.createChooser(share, "分享文件"))
                        }.show()
                }
            } catch (e: Exception) { reply.completeExceptionally(e) }
        }
    }

    private fun external(uri: Uri) {
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }.onFailure {
            Toast.makeText(this, "没有可用的应用", Toast.LENGTH_SHORT).show()
        }
    }

    private fun authorize(url: String) {
        auth?.dismiss()
        val web = WebView(this)
        web.useDesktopChrome()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            useWideViewPort = true
            loadWithOverviewMode = true
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.scheme == "weixin") external(request.url)
                return request.url.scheme !in listOf("https", "http")
            }
        }
        auth = AlertDialog.Builder(this).setTitle("CodeBuddy 授权").setView(web)
            .setNeutralButton("浏览器打开", null).setNegativeButton("取消") { dialog, _ -> dialog.cancel() }
            .setOnCancelListener { node.post("authClose"); work.evaluateJavascript("window.androidDesk('back')", null) }
            .setOnDismissListener { web.destroy() }.show().apply {
                // Override the default dismiss action. ACP keeps waiting until authEnd or explicit cancellation.
                getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener { external(Uri.parse(url)) }
                window?.setLayout(-1, -1)
            }
        web.loadUrl(url)
    }

    private fun dispatch(op: String, body: JSONObject, reply: Reply) {
        runOnUiThread {
            try {
                when (op) {
                    "cloud" -> return@runOnUiThread cloud.command(body, reply)
                    "evalAsync" -> return@runOnUiThread cloud.evalAsync(body, reply)
                    "keep" -> if (body.getBoolean("on")) window.addFlags(FLAG_KEEP_SCREEN_ON) else window.clearFlags(FLAG_KEEP_SCREEN_ON)
                    "dim" -> shade(running && body.getBoolean("on"))
                    "grading" -> grading(body)
                    "external" -> external(Uri.parse(body.getString("url")))
                    "auth" -> authorize(body.getString("url"))
                    "authEnd" -> { auth?.dismiss(); auth = null }
                    "message" -> {
                        val buttons = body.getJSONArray("buttons")
                        fun respond(index: Int) { reply.complete(JSONObject().put("response", index)) }
                        AlertDialog.Builder(this).setTitle(body.getString("message")).setMessage(body.optString("detail"))
                            .setNegativeButton(buttons.getString(0)) { _, _ -> respond(0) }
                            .setPositiveButton(buttons.getString(1)) { _, _ -> respond(1) }
                            .setOnCancelListener { respond(body.optInt("cancelId")) }.show()
                        return@runOnUiThread
                    }
                    "open" -> {
                        check(opening == null)
                        opening = reply
                        when (body.getJSONArray("filters").getJSONObject(0).getJSONArray("extensions").getString(0)) {
                            "png" -> images.launch(arrayOf("image/png", "image/jpeg"))
                            "zip" -> incoming?.let { incoming = null; receive(listOf(it)) } ?: open.launch(arrayOf("*/*"))
                            else -> open.launch(arrayOf("*/*"))
                        }
                        return@runOnUiThread
                    }
                    "save" -> {
                        check(saving == null)
                        val name = File(body.getString("defaultPath")).name
                        saving = name to reply
                        create.launch(name)
                        return@runOnUiThread
                    }
                    "commit" -> return@runOnUiThread commit(body.getString("filePath"), reply)
                    else -> error("未知本机操作")
                }
                reply.complete(null)
            } catch (e: Exception) { reply.completeExceptionally(e) }
        }
    }
}
