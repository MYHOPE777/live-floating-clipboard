package com.liveclipboard.app

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    companion object {
        // 内置正式服务器地址，不对普通员工外显，避免误改
        private const val BUILTIN_SERVER_URL = "https://live-floating-clipboard.onrender.com/m/"
    }

    private lateinit var statusCard: LinearLayout
    private lateinit var statusTitle: TextView
    private lateinit var statusSub: TextView
    private lateinit var primaryBtn: Button
    private lateinit var opacityLabel: TextView
    private lateinit var opacitySeekBar: SeekBar

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun roundedBg(fillHex: String, strokeHex: String? = null, radiusDp: Int = 14): GradientDrawable {
        return GradientDrawable().apply {
            cornerRadius = dp(radiusDp).toFloat()
            setColor(Color.parseColor(fillHex))
            if (strokeHex != null) {
                setStroke(dp(1), Color.parseColor(strokeHex))
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences("live_clipboard_prefs", MODE_PRIVATE)
        prefs.edit().putString("server_url", BUILTIN_SERVER_URL).apply()
        val savedOpacity = prefs.getInt("panel_opacity", 88).coerceIn(35, 100)

        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#F3F6FB"))
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(36), dp(20), dp(32))
        }

        // 标题区
        val title = TextView(this).apply {
            text = "直播悬浮小抄本"
            textSize = 23f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
        }

        val subtitle = TextView(this).apply {
            text = "看直播人工一键复制助手 · 纯手动粘贴发送，安全不封号"
            textSize = 13f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(0, dp(6), 0, dp(18))
        }

        // 权限状态实时卡片
        statusCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        statusTitle = TextView(this).apply {
            textSize = 15f
            setTypeface(null, Typeface.BOLD)
        }
        statusSub = TextView(this).apply {
            textSize = 12.5f
            setPadding(0, dp(4), 0, 0)
        }
        statusCard.addView(statusTitle)
        statusCard.addView(statusSub)

        // 3 步开启安装引导卡片
        val guideCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#FFFFFF", "#E2E8F0", 14)
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }

        val guideHeader = TextView(this).apply {
            text = "📋 3 步快速开启使用"
            textSize = 15f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            setPadding(0, 0, 0, dp(10))
        }

        val stepsText = TextView(this).apply {
            text = """
                1️⃣ 开启悬浮窗权限
                点击下方蓝色按钮 → 系统跳转到权限页 → 找到「直播悬浮小抄本」把开关打开 → 按返回键回到这里。

                2️⃣ 启动悬浮话术球
                回到本页面后点击「🚀 开启悬浮话术窗」，屏幕边缘会出现蓝色「话术」小圆球。

                3️⃣ 去抖音直播间一键复制
                打开抖音看直播 → 点小圆球展开话术（顶部可随时点「透88%」调透明度或拖动位置）→ 点「复制」再手动粘贴发送。
            """.trimIndent()
            textSize = 13f
            setLineSpacing(dp(4).toFloat(), 1.1f)
            setTextColor(Color.parseColor("#334155"))
        }

        val romTip = TextView(this).apply {
            text = "💡 小米 / 华为 / OPPO / vivo 提示：如系统未自动定位到开关，请在「设置 → 应用管理 → 权限管理 → 悬浮窗」中手动找到「直播悬浮小抄本」并允许。"
            textSize = 12f
            setTextColor(Color.parseColor("#475569"))
            background = roundedBg("#F8FAFC", "#E2E8F0", 10)
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }

        guideCard.addView(guideHeader)
        guideCard.addView(stepsText)
        guideCard.addView(
            romTip,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        )

        // 透明度设置卡片
        val opacityCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#FFFFFF", "#E2E8F0", 14)
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }

        opacityLabel = TextView(this).apply {
            text = "🎨 悬浮窗不透明度：$savedOpacity%（直播时也可随时调）"
            textSize = 13.5f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            setPadding(0, 0, 0, dp(8))
        }

        opacitySeekBar = SeekBar(this).apply {
            max = 65
            progress = savedOpacity - 35
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    val percent = progress + 35
                    opacityLabel.text = "🎨 悬浮窗不透明度：$percent%（直播时也可随时调）"
                    prefs.edit().putInt("panel_opacity", percent).apply()
                }
                override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                override fun onStopTrackingTouch(seekBar: SeekBar?) {
                    if (Settings.canDrawOverlays(this@MainActivity)) {
                        val percent = (seekBar?.progress ?: 53) + 35
                        val updateIntent = Intent(this@MainActivity, FloatingWindowService::class.java).apply {
                            action = FloatingWindowService.ACTION_UPDATE_OPACITY
                            putExtra("panel_opacity", percent)
                        }
                        runCatching { startService(updateIntent) }
                    }
                }
            })
        }

        opacityCard.addView(opacityLabel)
        opacityCard.addView(opacitySeekBar)

        // 主操作按钮（根据权限自动切换文案）
        primaryBtn = Button(this).apply {
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.WHITE)
            background = roundedBg("#2563EB", null, 12)
            setPadding(dp(16), dp(14), dp(16), dp(14))
            setOnClickListener {
                val opacity = opacitySeekBar.progress + 35
                prefs.edit()
                    .putString("server_url", BUILTIN_SERVER_URL)
                    .putInt("panel_opacity", opacity)
                    .apply()
                ensureOverlayPermissionAndStart(opacity)
            }
        }

        val btnStop = Button(this).apply {
            text = "关闭悬浮窗"
            textSize = 14f
            setTextColor(Color.parseColor("#475569"))
            background = roundedBg("#E2E8F0", null, 12)
            setPadding(dp(16), dp(12), dp(16), dp(12))
            setOnClickListener {
                stopService(Intent(this@MainActivity, FloatingWindowService::class.java))
                Toast.makeText(this@MainActivity, "悬浮窗已关闭", Toast.LENGTH_SHORT).show()
            }
        }

        val versionFooter = TextView(this).apply {
            text = "当前版本 v1.3.0 · 仅使用标准悬浮窗权限，无敏感权限"
            textSize = 11.5f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, dp(16), 0, 0)
        }

        val cardMargin = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(14) }

        root.addView(title)
        root.addView(subtitle)
        root.addView(statusCard, cardMargin)
        root.addView(guideCard, cardMargin)
        root.addView(opacityCard, cardMargin)
        root.addView(
            primaryBtn,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(10) }
        )
        root.addView(
            btnStop,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        )
        root.addView(versionFooter)

        scroll.addView(root)
        setContentView(scroll)
        refreshPermissionStatus()
    }

    override fun onResume() {
        super.onResume()
        refreshPermissionStatus()
        val prefs = getSharedPreferences("live_clipboard_prefs", MODE_PRIVATE)
        val savedOpacity = prefs.getInt("panel_opacity", 88).coerceIn(35, 100)
        opacitySeekBar.progress = savedOpacity - 35
        opacityLabel.text = "🎨 悬浮窗不透明度：$savedOpacity%（直播时也可随时调）"
    }

    private fun refreshPermissionStatus() {
        val granted = Settings.canDrawOverlays(this)
        if (granted) {
            statusCard.background = roundedBg("#F0FDF4", "#86EFAC", 14)
            statusTitle.text = "✅ 悬浮窗权限已开启"
            statusTitle.setTextColor(Color.parseColor("#15803D"))
            statusSub.text = "一切就绪！点击下方蓝色按钮即可启动悬浮球去抖音看直播。"
            statusSub.setTextColor(Color.parseColor("#166534"))
            primaryBtn.text = "🚀 开启悬浮话术窗"
            primaryBtn.background = roundedBg("#2563EB", null, 12)
        } else {
            statusCard.background = roundedBg("#FFF7ED", "#FDBA74", 14)
            statusTitle.text = "⚠️ 尚未开启「悬浮窗权限」"
            statusTitle.setTextColor(Color.parseColor("#C2410C"))
            statusSub.text = "不开启无法浮在抖音上方。点击下方橙色按钮去一键授权，开完按返回键回来即可。"
            statusSub.setTextColor(Color.parseColor("#9A3412"))
            primaryBtn.text = "👉 第一步：去开启悬浮窗权限"
            primaryBtn.background = roundedBg("#EA580C", null, 12)
        }
    }

    private fun ensureOverlayPermissionAndStart(opacity: Int) {
        if (!Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "请找到「直播悬浮小抄本」并打开悬浮窗开关", Toast.LENGTH_LONG).show()
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            runCatching { startActivity(intent) }.onFailure {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
            }
            return
        }

        val serviceIntent = Intent(this, FloatingWindowService::class.java).apply {
            putExtra("server_url", BUILTIN_SERVER_URL)
            putExtra("panel_opacity", opacity)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(this, serviceIntent)
        } else {
            startService(serviceIntent)
        }
        Toast.makeText(this, "悬浮球已启动，现在可以打开抖音看直播啦！", Toast.LENGTH_SHORT).show()
        moveTaskToBack(true)
    }
}
