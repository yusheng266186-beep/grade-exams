package cn.yusheng.autograding

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.view.View
import android.webkit.*
import android.widget.FrameLayout
import android.widget.ProgressBar
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.roundToInt

internal fun WebView.useDesktopChrome() {
    val chrome = Regex("""Chrome/\d+(?:\.\d+)*""").find(WebSettings.getDefaultUserAgent(context))?.value
        ?: "Chrome/131.0.0.0"
    settings.userAgentString = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) $chrome Safari/537.36"
    CookieManager.getInstance().apply {
        setAcceptCookie(true)
        setAcceptThirdPartyCookies(this@useDesktopChrome, true)
    }
}

@SuppressLint("SetJavaScriptEnabled")
class CloudWebViewManager(
    private val frame: FrameLayout,
    private val work: WebView,
    private val changed: (JSONObject) -> Unit,
    private val visibility: (Boolean) -> Unit
) {
    private val multi = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
    private val tabs = mutableListOf<Tab>()
    private val active = mutableMapOf<String, Tab>()
    private var profile = ""
    private val sequences = mutableMapOf<String, Int>()
    private val lastLayoutSeq = mutableMapOf<String, Int>()
    private var viewportMode = "fit"
    private var nextId = 0
    private var visitId = 0
    private var shown = false
    private val loadingBar = ProgressBar(frame.context, null, android.R.attr.progressBarStyleHorizontal).apply {
        visibility = View.GONE
        isIndeterminate = true
        contentDescription = "正在加载智慧教育云"
        frame.addView(this, -1, (5 * resources.displayMetrics.density).roundToInt())
    }
    private val theme by lazy { css("cloud-theme") }
    private val login by lazy { css("cloud-login") }
    private fun css(name: String) = frame.context.assets.open("app/desktop/ui/$name.css").bufferedReader().use { it.readText() }

    private fun trusted(url: String): Boolean {
        val uri = Uri.parse(url)
        val host = uri.host ?: return false
        return uri.scheme == "https" && (host == "istudyway.com.cn" || host.endsWith(".istudyway.com.cn"))
    }

    private fun isLogin(url: String) = url.contains("/zhihuiyun/login/") &&
        !url.substringBefore('?').endsWith("/zhihuiyun/login/index.html#/home")

    // Encode literal spaces and non-ASCII text, without decoding reserved delimiters
    // or dropping parameters that identify a different exam, teacher or block.
    private val urlEscapes = Regex("""[^\x21-\x7e]+|%[0-9a-fA-F]{2}""")
    private fun documentUrl(url: String) = urlEscapes.replace(url) {
        if (it.value.startsWith('%')) it.value.uppercase() else Uri.encode(it.value)
    }
    private fun sameDocumentUrl(a: String?, b: String) = a != null && (a == b || documentUrl(a) == documentUrl(b))

    private fun applyViewport(tab: Tab) {
        if (tab !in tabs || tab.error || !trusted(tab.url)) return
        val view = tab.web
        val width = view.width.takeIf { it > 0 } ?: work.width
        if (width <= 0) return
        val signIn = isLogin(tab.url)
        val desktopWidth = if (viewportMode == "zoom") 760 else 1120
        val scale = width / frame.resources.displayMetrics.density / desktopWidth
        val viewport = if (signIn) "width=device-width,initial-scale=1,user-scalable=yes"
            else "width=$desktopWidth,initial-scale=$scale,user-scalable=yes"
        val style = theme + if (signIn) login + """
            #login .loginbox{max-width:96vw!important;box-sizing:border-box!important}
            #login .login_box{align-items:safe center!important}
        """ else ""
        view.evaluateJavascript("""
            (()=>{
              if (!document.head) return;
              const meta = document.querySelector('meta[name=viewport]') || document.createElement('meta');
              meta.name = 'viewport';
              const viewport = '$viewport';
              if (meta.content !== viewport) meta.content = viewport;
              if (!meta.isConnected) document.head.append(meta);
              const style = document.getElementById('grading-cloud-theme') || document.createElement('style');
              style.id = 'grading-cloud-theme';
              const css = ${JSONObject.quote(style)};
              if (style.textContent !== css) style.textContent = css;
              if (!style.isConnected) document.head.append(style);
            })()
        """.trimIndent(), null)
    }

    private class Tab(val profile: String, val id: Int, val web: WebView) {
        var visit = 0
        var url = ""
        var loading = true
        var error = false
        val pending = ConcurrentHashMap<String, Reply>()

        @JavascriptInterface
        fun finish(key: String, json: String) {
            val reply = pending.remove(key) ?: return
            try {
                val result = JSONObject(json)
                if (result.has("error")) throw IllegalStateException(result.getString("error"))
                reply.complete(result.opt("value"))
            } catch (e: Exception) { reply.completeExceptionally(e) }
        }

        fun invalidate() {
            for (key in pending.keys) pending.remove(key)?.completeExceptionally(IllegalStateException("页面已切换"))
        }
    }

    private fun positionFrame() {
        val present = shown && active[profile]?.error == false && profile in lastLayoutSeq
        if (present == (frame.visibility == View.VISIBLE)) return
        if (present) frame.bringToFront() else work.bringToFront()
        frame.visibility = if (present) View.VISIBLE else View.INVISIBLE
    }

    private fun sync(owner: String = profile) {
        if (owner == profile) {
            for (tab in tabs) tab.web.visibility =
                if (tab === active[profile] && !tab.error) View.VISIBLE else View.INVISIBLE
            positionFrame()
            loadingBar.visibility = if (active[profile]?.loading == true) View.VISIBLE else View.GONE
            visibility(shown)
        }
        val list = JSONArray()
        for (t in tabs.filter { it.profile == owner }) {
            list.put(JSONObject().put("id", t.id).put("active", t === active[owner])
                .put("url", t.url).put("visit", t.visit).put("error", t.error).put("loading", t.loading)
                .put("canBack", t.web.canGoBack()).put("canForward", t.web.canGoForward()))
        }
        val seq = (sequences[owner] ?: 0) + 1
        sequences[owner] = seq
        changed(JSONObject().put("profileId", owner).put("tabs", list)
            .put("visible", owner == profile && shown).put("seq", seq).put("viewportMode", viewportMode))
    }

    private fun create(): Tab {
        val web = WebView(frame.context)
        if (multi) WebViewCompat.setProfile(web, "teacher-$profile")
        web.useDesktopChrome()
        if (multi) WebViewCompat.getProfile(web).cookieManager.apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(web, true)
        }
        val tab = Tab(profile, ++nextId, web)
        tabs.add(tab)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            useWideViewPort = true
            loadWithOverviewMode = true
            textZoom = 100
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
        }
        web.addOnLayoutChangeListener { _, left, _, right, _, oldLeft, _, oldRight, _ ->
            if (right - left != oldRight - oldLeft) applyViewport(tab)
        }
        web.addJavascriptInterface(tab, "PaperResult")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                return request.isForMainFrame && request.url.toString() != "about:blank" && !trusted(request.url.toString())
            }

            private fun navigate(url: String) {
                if (isLogin(tab.url) && !isLogin(url)) flush()
                tab.invalidate()
                tab.visit = ++visitId
                tab.url = url
                tab.error = false
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                navigate(url)
                tab.loading = true
                sync(tab.profile)
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                if (tab !in tabs) return
                val samePage = sameDocumentUrl(url.substringBefore('#'), tab.url.substringBefore('#'))
                if (!sameDocumentUrl(url, tab.url)) navigate(url) else tab.url = url
                if (samePage) tab.loading = false
                applyViewport(tab)
                sync(tab.profile)
            }

            override fun onPageFinished(view: WebView, finished: String) {
                if (tab !in tabs) return
                val url = view.url ?: finished
                if (!sameDocumentUrl(url, tab.url)) navigate(url) else tab.url = url
                tab.loading = false
                if (trusted(url) && !tab.error && !isLogin(url)) flush()
                applyViewport(tab)
                sync(tab.profile)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                failed(request)
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                failed(request)
            }

            // Hide the native surface so the workbench can show its reload button.
            private fun failed(request: WebResourceRequest) {
                if (!request.isForMainFrame || tab !in tabs) return
                tab.error = true
                tab.loading = false
                sync(tab.profile)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(view: WebView, dialog: Boolean, gesture: Boolean, resultMsg: Message): Boolean {
                if (!shown || active[profile] !== tab) return false
                val popup = create()
                active[profile] = popup
                (resultMsg.obj as WebView.WebViewTransport).webView = popup.web
                resultMsg.sendToTarget()
                sync()
                return true
            }

            override fun onCloseWindow(window: WebView) { remove(tab); sync(tab.profile) }
        }
        frame.addView(web, 0)
        return tab
    }

    fun evalAsync(body: JSONObject, reply: Reply) {
        val tab = tabs.first { it.id == body.getInt("id") && it.profile == body.getString("profileId") }
        check(tab.profile == profile && !tab.loading && !tab.error && tab.visit == body.getInt("visit")
            && trusted(tab.url) && sameDocumentUrl(tab.web.url, tab.url) && sameDocumentUrl(tab.url, body.getString("url"))) { "页面已切换" }
        val key = UUID.randomUUID().toString()
        tab.pending[key] = reply
        val code = """
            (async()=>{
              const done = result => PaperResult.finish('$key', JSON.stringify(result));
              try {
                const documentUrl = url => url.replace(/[^\x21-\x7e]+|%[0-9a-fA-F]{2}/g,
                  part => part.startsWith('%') ? part.toUpperCase() : encodeURIComponent(part));
                const sameDocumentUrl = (a,b) => documentUrl(a) === documentUrl(b);
                if (!sameDocumentUrl(location.href, ${JSONObject.quote(tab.url)})) throw Error('页面已切换');
                done({value:await (${body.getString("script")})});
              } catch(e) { done({error:String(e.message || e)}); }
            })()
        """.trimIndent()
        tab.web.evaluateJavascript(code, null)
        frame.postDelayed({
            tab.pending.remove(key)?.completeExceptionally(IllegalStateException("平台响应超时"))
        }, body.getLong("timeoutMs"))
    }

    private fun remove(tab: Tab) {
        if (!tabs.remove(tab)) return
        tab.invalidate()
        frame.removeView(tab.web)
        tab.web.destroy()
        if (active[tab.profile] === tab) {
            active.remove(tab.profile)
            tabs.lastOrNull { it.profile == tab.profile }?.let { active[tab.profile] = it }
            if (tab.profile == profile && active[profile] == null) shown = false
        }
    }

    fun flush() {
        if (multi) tabs.distinctBy { it.profile }.forEach { WebViewCompat.getProfile(it.web).cookieManager.flush() }
        CookieManager.getInstance().flush()
    }

    fun close() { tabs.toList().forEach(::remove) }

    fun isShown(): Boolean = shown

    fun canGoBack(): Boolean = shown && active[profile]?.web?.canGoBack() == true

    fun goBack() { active[profile]?.web?.goBack() }

    fun command(b: JSONObject, reply: Reply) {
        val owner = b.getString("profileId")
        val key = b.getString("key")
        if (profile.isEmpty() && key != "clear") profile = owner
        if (key == "clear" || key == "activate") {
            val reset = if (key == "clear") owner else profile
            if (key == "activate") { shown = false; profile = owner }
            if (key == "clear" || !multi) tabs.filter { it.profile == reset }.forEach(::remove)
            if (multi && key == "clear") ProfileStore.getInstance().deleteProfile("teacher-$owner")
            if (profile.isNotEmpty()) sync()
            if (!multi && (reset == profile || key == "activate")) {
                WebStorage.getInstance().deleteAllData()
                CookieManager.getInstance().removeAllCookies { reply.complete(false) }
            } else reply.complete(multi)
            return
        }
        if (key == "layout") {
            val seq = b.optInt("seq", 0)
            if (shown && owner == profile && seq >= (lastLayoutSeq[owner] ?: 0)) {
                val density = frame.resources.displayMetrics.density
                fun pixels(name: String, limit: Int) = (b.getDouble(name) * density).roundToInt().coerceIn(0, limit)
                val x = pixels("x", work.width)
                val y = pixels("y", work.height)
                val width = pixels("width", work.width - x)
                val height = pixels("height", work.height - y)
                if (width > 0 && height > 0) {
                    lastLayoutSeq[owner] = seq
                    frame.layoutParams = FrameLayout.LayoutParams(width, height).apply {
                        leftMargin = x
                        topMargin = y
                    }
                    positionFrame()
                }
            }
            reply.complete(null)
            return
        }
        check(owner == profile)
        val tab = active[profile]
        when (key) {
            "open" -> {
                val url = b.getString("url")
                require(trusted(url))
                val main = tabs.firstOrNull { it.profile == profile } ?: create()
                active[profile] = main
                shown = !b.optBoolean("hidden")
                if (!sameDocumentUrl(main.url, url) || main.error) main.web.loadUrl(url)
            }
            "viewportMode" -> {
                viewportMode = if (b.optString("mode") == "zoom") "zoom" else "fit"
                tabs.forEach(::applyViewport)
            }
            "select" -> { active[profile] = tabs.first { it.profile == profile && it.id == b.getInt("id") }; shown = true }
            "dismiss" -> tabs.firstOrNull { it.profile == profile && it.id == b.getInt("id") }?.let(::remove)
            "work" -> shown = false
            "back" -> tab?.web?.goBack()
            "forward" -> tab?.web?.goForward()
            "reload" -> tab?.web?.reload()
            "flush" -> { flush(); reply.complete(null); return }
            "close" -> close()
        }
        sync()
        reply.complete(true)
    }
}
