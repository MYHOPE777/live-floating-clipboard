package com.liveclipboard.app

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var urlInput: EditText
    private lateinit var statusText: TextView
    private lateinit var opacityLabel: TextView
    private lateinit var opacitySeekBar: SeekBar

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences("live_clipboard_prefs", MODE_PRIVATE)
        val savedUrl = prefs.getString("server_url", "https://live-floating-clipboard.onrender.com/m/")
            ?: "https://live-floating-clipboard.onrender.com/m/"
        val savedOpacity = prefs.getInt("panel_opacity", 88).coerceIn(35, 100)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 80, 48, 48)
            setBackgroundColor(Color.parseColor("#F3F6FB"))
        }

        val title = TextView(this).apply {
            text = "直播悬浮小抄本（安卓悬浮壳）"
            textSize = 20f
            setTextColor(Color.parseColor("#0F172A"))
        }

        val desc = TextView(this).apply {
            text = "纯人工复制助手：开启悬浮球后，打开抖音直播间即可在画面一角一键复制话术，再手动粘贴发送。"
            textSize = 13f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(0, 16, 0, 28)
        }

        val urlLabel = TextView(this).apply {
            text = "话术服务器地址（手机端 /m/ 网址）："
            textSize = 14f
            setTextColor(Color.parseColor("#0F172A"))
        }

        urlInput = EditText(this).apply {
            setText(savedUrl)
            hint = "例如：https://live-floating-clipboard.onrender.com/m/"
            setSingleLine(true)
            setBackgroundColor(Color.WHITE)
            setPadding(24, 24, 24, 24)
        }

        opacityLabel = TextView(this).apply {
            text = "悬浮窗不透明度：$savedOpacity%（可在悬浮窗顶部随时一键切换）"
            textSize = 14f
            setTextColor(Color.parseColor("#0F172A"))
            setPadding(0, 32, 0, 10)
        }

        // 范围 35% ~ 100%（SeekBar 0..65 映射到 35..100）
        opacitySeekBar = SeekBar(this).apply {
            max = 65
            progress = savedOpacity - 35
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    val percent = progress + 35
                    opacityLabel.text = "悬浮窗不透明度：$percent%（可在悬浮窗顶部随时一键切换）"
                    prefs.edit().putInt("panel_opacity", percent).apply()
                }
                override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                override fun onStopTrackingTouch(seekBar: SeekBar?) {
                    // 若悬浮窗已运行，实时同步新透明度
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

        statusText = TextView(this).apply {
            textSize = 13f
            setPadding(0, 24, 0, 24)
        }

        val btnStart = Button(this).apply {
            text = "🚀 开启悬浮话术窗"
            setBackgroundColor(Color.parseColor("#2563EB"))
            setTextColor(Color.WHITE)
            setOnClickListener {
                val url = urlInput.text.toString().trim()
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    Toast.makeText(this@MainActivity, "请输入正确的 http:// 或 https:// 地址", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                val opacity = opacitySeekBar.progress + 35
                prefs.edit()
                    .putString("server_url", url)
                    .putInt("panel_opacity", opacity)
                    .apply()
                ensureOverlayPermissionAndStart(url, opacity)
            }
        }

        val btnStop = Button(this).apply {
            text = "关闭悬浮窗"
            setOnClickListener {
                stopService(Intent(this@MainActivity, FloatingWindowService::class.java))
                Toast.makeText(this@MainActivity, "悬浮窗已关闭", Toast.LENGTH_SHORT).show()
            }
        }

        root.addView(title)
        root.addView(desc)
        root.addView(urlLabel)
        root.addView(urlInput)
        root.addView(opacityLabel)
        root.addView(opacitySeekBar)
        root.addView(statusText)
        root.addView(btnStart)
        root.addView(btnStop)

        setContentView(root)
        refreshPermissionStatus()
    }

    override fun onResume() {
        super.onResume()
        refreshPermissionStatus()
        val prefs = getSharedPreferences("live_clipboard_prefs", MODE_PRIVATE)
        val savedOpacity = prefs.getInt("panel_opacity", 88).coerceIn(35, 100)
        opacitySeekBar.progress = savedOpacity - 35
        opacityLabel.text = "悬浮窗不透明度：$savedOpacity%（可在悬浮窗顶部随时一键切换）"
    }

    private fun refreshPermissionStatus() {
        val granted = Settings.canDrawOverlays(this)
        statusText.text = if (granted) {
            "✅ 悬浮窗权限已开启，点击下方按钮即可启动悬浮球"
        } else {
            "⚠️ 尚未开启悬浮窗权限，点击启动后将引导你一键授权"
        }
        statusText.setTextColor(
            Color.parseColor(if (granted) "#16A34A" else "#DC2626")
        )
    }

    private fun ensureOverlayPermissionAndStart(url: String, opacity: Int) {
        if (!Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "请先在系统设置里允许「悬浮窗」权限", Toast.LENGTH_LONG).show()
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
            return
        }

        val serviceIntent = Intent(this, FloatingWindowService::class.java).apply {
            putExtra("server_url", url)
            putExtra("panel_opacity", opacity)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(this, serviceIntent)
        } else {
            startService(serviceIntent)
        }
        Toast.makeText(this, "悬浮球已启动，现在可以去打开抖音看直播啦！", Toast.LENGTH_SHORT).show()
        moveTaskToBack(true)
    }
}
