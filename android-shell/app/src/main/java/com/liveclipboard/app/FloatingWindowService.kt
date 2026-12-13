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

class FloatingWindowService : Service() {

    private lateinit var windowManager: WindowManager
    private lateinit var mainHandler: Handler

    private var bubbleView: View? = null
    private var bubbleParams: WindowManager.LayoutParams? = null

    private var panelContainer: LinearLayout? = null
    private var panelParams: WindowManager.LayoutParams? = null
    private var webView: WebView? = null

    private var isExpanded = false
    private var targetUrl = ""
    private var allowedOriginKey = ""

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
        val incomingUrl = intent?.getStringExtra("server_url")?.trim()
        val resolvedUrl = if (!incomingUrl.isNullOrBlank()) {
            prefs.edit().putString("server_url", incomingUrl).apply()
            incomingUrl
        } else {
            prefs.getString("server_url", "")?.trim() ?: ""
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

    private fun overlayWindowType(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun setupFloatingViews() {
        // 1. 创建可拖拽悬浮球
        val bubble = TextView(this).apply {
            text = "话术"
            textSize = 13f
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
            dp(54),
            dp(54),
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(12)
            y = dp(240)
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

        // 2. 创建悬浮 Web 面板（按系统返回键自动收起）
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
                cornerRadius = dp(16).toFloat()
                setColor(Color.WHITE)
                setStroke(dp(1), Color.parseColor("#CBD5E1"))
            }
            elevation = dp(10).toFloat()
            visibility = View.GONE
        }

        val dragHandle = TextView(this).apply {
            text = "≡  按住拖动悬浮窗  ≡"
            textSize = 11f
            setTextColor(Color.parseColor("#64748B"))
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, dp(6))
            setBackgroundColor(Color.parseColor("#F1F5F9"))
        }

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
                    // 严格限制同源导航，阻止跳转到外部不受信任网页调用 FloatingBridge
                    return extractOriginKey(url) != allowedOriginKey
                }
            }
            addJavascriptInterface(FloatingBridge(), "FloatingBridge")
            loadUrl(targetUrl)
        }

        container.addView(
            dragHandle,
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

        val pParams = WindowManager.LayoutParams(
            dp(296),
            dp(420),
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(16)
            y = dp(120)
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
        isExpanded = true
        bubbleView?.visibility = View.GONE
        panelContainer?.visibility = View.VISIBLE
    }

    private fun collapsePanel() {
        isExpanded = false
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
            // 切回主线程调用 ClipboardManager，避免部分安卓 ROM 后台线程访问剪贴板异常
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
        fun getAppInfo(): String {
            return """{"platform":"android","version":"1.0.0"}"""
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
