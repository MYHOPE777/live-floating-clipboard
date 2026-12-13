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
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var urlInput: EditText
    private lateinit var statusText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences("live_clipboard_prefs", MODE_PRIVATE)
        val savedUrl = prefs.getString("server_url", "https://live-floating-clipboard.onrender.com/m/") ?: "https://live-floating-clipboard.onrender.com/m/"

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
            text = "纯人工复制助手：开启悬浮球后，打开抖音直播间即可在画面上方一键复制话术，再手动粘贴发送。"
            textSize = 13f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(0, 16, 0, 32)
        }

        val urlLabel = TextView(this).apply {
            text = "话术服务器地址（手机端 /m/ 网址）："
            textSize = 14f
            setTextColor(Color.parseColor("#0F172A"))
        }

        urlInput = EditText(this).apply {
            setText(savedUrl)
            hint = "例如：http://你的服务器IP:3000/m/"
            setSingleLine(true)
            setBackgroundColor(Color.WHITE)
            setPadding(24, 24, 24, 24)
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
                prefs.edit().putString("server_url", url).apply()
                ensureOverlayPermissionAndStart(url)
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
        root.addView(statusText)
        root.addView(btnStart)
        root.addView(btnStop)

        setContentView(root)
        refreshPermissionStatus()
    }

    override fun onResume() {
        super.onResume()
        refreshPermissionStatus()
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

    private fun ensureOverlayPermissionAndStart(url: String) {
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
