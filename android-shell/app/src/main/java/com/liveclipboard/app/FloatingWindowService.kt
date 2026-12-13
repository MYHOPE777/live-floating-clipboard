package com.liveclipboard.app

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.min

class FloatingWindowService : Service() {

    companion object {
        const val ACTION_UPDATE_OPACITY = "com.liveclipboard.app.UPDATE_OPACITY"
        private val OPACITY_PRESETS = intArrayOf(100, 85, 70, 55, 40)
    }

    private lateinit var windowManager: WindowManager
    private lateinit var mainHandler: Handler

    private var bubbleView: View? = null
    private var bubbleParams: WindowManager.LayoutParams? = null

    private var panelContainer: LinearLayout? = null
    private var panelParams: WindowManager.LayoutParams? = null
    private var opacityBtn: TextView? = null
    private var sizeBtn: TextView? = null
    private var webView: WebView? = null

    private var targetUrl = ""
    private var allowedOriginKey = ""
    private var panelOpacityPercent = 88
    private var isMediumSize = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        mainHandler = Handler(Looper.getMainLooper())
        startAsForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return START_NOT_STICKY
        }

        val prefs = getSharedPreferences("live_clipboard_prefs", MODE_PRIVATE)

        if (intent?.action == ACTION_UPDATE_OPACITY) {
            val newOpacity = intent.getIntExtra("panel_opacity", panelOpacityPercent).coerceIn(35, 100)
            applyPanelOpacity(newOpacity)
            return START_STICKY
        }

        panelOpacityPercent = intent?.getIntExtra(
            "panel_opacity",
            prefs.getInt("panel_opacity", 88)
        )?.coerceIn(35, 100) ?: prefs.getInt("panel_opacity", 88).coerceIn(35, 100)

        val incomingUrl = intent?.getStringExtra("server_url")?.trim()
        val resolvedUrl = if (!incomingUrl.isNullOrBlank()) {
            prefs.edit().putString("server_url", incomingUrl).apply()
            incomingUrl
        } else {
            prefs.getString("server_url", "https://live-floating-clipboard.onrender.com/m/")?.trim() ?: ""
        }

        if (!resolvedUrl.startsWith("http://") && !resolvedUrl.startsWith("https://")) {
            stopSelf()
            return START_NOT_STICKY
        }

        targetUrl = resolvedUrl
        allowedOriginKey = extractOriginKey(resolvedUrl)

        if (bubbleView == null) {
            setupFloatingViews()
        } else {
            applyPanelOpacity(panelOpacityPercent)
            webView?.loadUrl(targetUrl)
        }
        return START_STICKY
    }

    private fun extractOriginKey(url: String): String {
        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase() ?: ""
        val host = uri.host?.lowercase() ?: ""
        val port = if (uri.port != -1) uri.port else if (scheme == "https") 443 else 80
        return "$scheme://$host:$port"
    }

    private fun startAsForeground() {
        val channelId = "live_clipboard_channel"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                channelId,
                "直播悬浮小抄本",
                NotificationManager.IMPORTANCE_LOW
            )
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
        val notification: Notification = NotificationCompat.Builder(this, channelId)
            .setContentTitle("直播悬浮小抄本运行中")
            .setContentText("点击屏幕边缘悬浮球展开话术面板")
            .setSmallIcon(android.R.drawable.ic_menu_edit)
            .setOngoing(true)
            .build()
        startForeground(1001, notification)
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun calcPanelDimensions(medium: Boolean): Pair<Int, Int> {
        val dm = resources.displayMetrics
        return if (!medium) {
            // 默认精致小窗：不超过屏幕宽 58%、高 36%，完全不挡主播和评论区
            val w = min(dp(215), (dm.widthPixels * 0.58f).toInt())
            val h = min(dp(265), (dm.heightPixels * 0.36f).toInt())
            Pair(w, h)
        } else {
            // 中号窗口：需要浏览更多话术时一键切换
            val w = min(dp(255), (dm.widthPixels * 0.68f).toInt())
            val h = min(dp(340), (dm.heightPixels * 0.46f).toInt())
            Pair(w, h)
        }
    }

    private fun overlayWindowType(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
    }

    private fun applyPanelOpacity(percent: Int) {
        panelOpacityPercent = percent.coerceIn(35, 100)
        getSharedPreferences("live_clipboard_prefs", MODE_PRIVATE)
            .edit()
            .putInt("panel_opacity", panelOpacityPercent)
            .apply()

        opacityBtn?.text = "透${panelOpacityPercent}%"
        val alphaVal = panelOpacityPercent / 100f
        panelParams?.let { params ->
            params.alpha = alphaVal
            panelContainer?.let { container ->
                runCatching { windowManager.updateViewLayout(container, params) }
            }
        }
        bubbleParams?.let { bParams ->
            bParams.alpha = (alphaVal + 0.12f).coerceAtMost(1.0f)
            bubbleView?.let { bubble ->
                runCatching { windowManager.updateViewLayout(bubble, bParams) }
            }
        }
    }

    private fun cycleOpacity() {
        val next = OPACITY_PRESETS.firstOrNull { it < panelOpacityPercent - 4 } ?: OPACITY_PRESETS.first()
        applyPanelOpacity(next)
    }

    private fun togglePanelSize() {
        isMediumSize = !isMediumSize
        sizeBtn?.text = if (isMediumSize) "缩小" else "放大"
        val (w, h) = calcPanelDimensions(isMediumSize)
        panelParams?.let { params ->
            params.width = w
            params.height = h
            panelContainer?.let { container ->
                runCatching { windowManager.updateViewLayout(container, params) }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun setupFloatingViews() {
        // 1. 创建小巧可拖拽悬浮球（44dp，不挡视野）
        val bubble = TextView(this).apply {
            text = "话术"
            textSize = 11f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#E62563EB"))
                setStroke(dp(2), Color.WHITE)
            }
            elevation = dp(6).toFloat()
        }

        val bParams = WindowManager.LayoutParams(
            dp(44),
            dp(44),
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(10)
            y = dp(220)
            alpha = (panelOpacityPercent / 100f + 0.12f).coerceAtMost(1.0f)
        }

        var initX = 0
        var initY = 0
        var touchX = 0f
        var touchY = 0f
        var moved = false

        bubble.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initX = bParams.x
                    initY = bParams.y
                    touchX = event.rawX
                    touchY = event.rawY
                    moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - touchX).toInt()
                    val dy = (event.rawY - touchY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) moved = true
                    bParams.x = initX + dx
                    bParams.y = initY + dy
                    windowManager.updateViewLayout(bubble, bParams)
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        expandPanel()
                    }
                    true
                }
                else -> false
            }
        }

        bubbleView = bubble
        bubbleParams = bParams
        windowManager.addView(bubble, bParams)

        // 2. 创建小巧悬浮 Web 面板（顶部集成：拖动条 + 透明度切换 + 尺寸切换 + 一键收起）
        val container = object : LinearLayout(this) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                if (event.keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) {
                    collapsePanel()
                    return true
                }
                return super.dispatchKeyEvent(event)
            }
        }.apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                cornerRadius = dp(12).toFloat()
                setColor(Color.WHITE)
                setStroke(dp(1), Color.parseColor("#CBD5E1"))
            }
            elevation = dp(8).toFloat()
            visibility = View.GONE
        }

        val headerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#F1F5F9"))
            setPadding(dp(6), dp(4), dp(6), dp(4))
        }

        val dragHandle = TextView(this).apply {
            text = "≡ 拖动"
            textSize = 11f
            setTextColor(Color.parseColor("#475569"))
            setPadding(dp(4), dp(2), dp(6), dp(2))
        }

        val btnOpacity = TextView(this).apply {
            text = "透${panelOpacityPercent}%"
            textSize = 10f
            setTextColor(Color.parseColor("#1D4ED8"))
            setPadding(dp(6), dp(2), dp(6), dp(2))
            background = GradientDrawable().apply {
                cornerRadius = dp(6).toFloat()
                setColor(Color.parseColor("#DBEAFE"))
            }
            setOnClickListener { cycleOpacity() }
        }
        opacityBtn = btnOpacity

        val btnSize = TextView(this).apply {
            text = "放大"
            textSize = 10f
            setTextColor(Color.parseColor("#334155"))
            setPadding(dp(6), dp(2), dp(6), dp(2))
            background = GradientDrawable().apply {
                cornerRadius = dp(6).toFloat()
                setColor(Color.parseColor("#E2E8F0"))
            }
            setOnClickListener { togglePanelSize() }
        }
        sizeBtn = btnSize

        val btnMini = TextView(this).apply {
            text = "─"
            textSize = 12f
            setTextColor(Color.parseColor("#334155"))
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(2), dp(6), dp(2))
            setOnClickListener { collapsePanel() }
        }

        headerRow.addView(
            dragHandle,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )
        headerRow.addView(
            btnOpacity,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(4)
            }
        )
        headerRow.addView(
            btnSize,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(4)
            }
        )
        headerRow.addView(
            btnMini,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        )

        val wv = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val url = request?.url?.toString() ?: return true
                    return extractOriginKey(url) != allowedOriginKey
                }
            }
            addJavascriptInterface(FloatingBridge(), "FloatingBridge")
            loadUrl(targetUrl)
        }

        container.addView(
            headerRow,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        )
        container.addView(
            wv,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        )

        val (initW, initH) = calcPanelDimensions(false)
        val pParams = WindowManager.LayoutParams(
            initW,
            initH,
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(12)
            y = dp(90)
            alpha = panelOpacityPercent / 100f
        }

        var pInitX = 0
        var pInitY = 0
        var pTouchX = 0f
        var pTouchY = 0f

        dragHandle.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    pInitX = pParams.x
                    pInitY = pParams.y
                    pTouchX = event.rawX
                    pTouchY = event.rawY
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    pParams.x = pInitX + (event.rawX - pTouchX).toInt()
                    pParams.y = pInitY + (event.rawY - pTouchY).toInt()
                    windowManager.updateViewLayout(container, pParams)
                    true
                }
                else -> false
            }
        }

        panelContainer = container
        panelParams = pParams
        webView = wv
        windowManager.addView(container, pParams)
    }

    private fun expandPanel() {
        bubbleView?.visibility = View.GONE
        panelContainer?.visibility = View.VISIBLE
    }

    private fun collapsePanel() {
        panelContainer?.visibility = View.GONE
        bubbleView?.visibility = View.VISIBLE
    }

    private fun triggerHapticClick() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator.vibrate(
                    VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK)
                )
            } else {
                @Suppress("DEPRECATION")
                val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createOneShot(25, VibrationEffect.DEFAULT_AMPLITUDE))
                } else {
                    @Suppress("DEPRECATION")
                    vibrator.vibrate(25)
                }
            }
        } catch (_: Exception) {
            // 忽略无马达设备异常
        }
    }

    inner class FloatingBridge {
        @JavascriptInterface
        fun copyText(text: String): Boolean {
            var copied = false
            val latch = CountDownLatch(1)
            mainHandler.post {
                try {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    val clip = ClipData.newPlainText("live_script", text)
                    cm.setPrimaryClip(clip)
                    triggerHapticClick()
                    copied = true
                } catch (_: Exception) {
                    copied = false
                } finally {
                    latch.countDown()
                }
            }
            runCatching { latch.await(1500, TimeUnit.MILLISECONDS) }
            return copied
        }

        @JavascriptInterface
        fun collapseWindow() {
            mainHandler.post { collapsePanel() }
        }

        @JavascriptInterface
        fun setOpacity(percent: Int) {
            mainHandler.post { applyPanelOpacity(percent) }
        }

        @JavascriptInterface
        fun getAppInfo(): String {
            return """{"platform":"android","version":"1.1.0","opacity":$panelOpacityPercent}"""
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        mainHandler.removeCallbacksAndMessages(null)
        bubbleView?.let { runCatching { windowManager.removeView(it) } }
        panelContainer?.let { runCatching { windowManager.removeView(it) } }
        webView?.let { wv ->
            wv.removeJavascriptInterface("FloatingBridge")
            wv.stopLoading()
            wv.destroy()
        }
    }
}
