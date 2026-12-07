package com.example.nfcemergency

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.content.Intent
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : Activity() {
    private lateinit var nfcAdapter: NfcAdapter
    private lateinit var pendingIntent: PendingIntent
    private lateinit var infoText: TextView
    private val handler = Handler(Looper.getMainLooper())
    private val backendUrl = "https://nfc-emergency-backend.onrender.com"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        infoText = TextView(this).apply {
            text = "Scan an NFC tag"
            textSize = 16f
            setPadding(32, 32, 32, 32)
        }
        setContentView(infoText)
        nfcAdapter = NfcAdapter.getDefaultAdapter(this)
        val intent = Intent(this, javaClass).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        pendingIntent = PendingIntent.getActivity(this, 0, intent, flags)
    }

    override fun onResume() {
        super.onResume()
        if (::nfcAdapter.isInitialized) {
            nfcAdapter.enableForegroundDispatch(this, pendingIntent, null, null)
        }
    }

    override fun onPause() {
        super.onPause()
        if (::nfcAdapter.isInitialized) {
            nfcAdapter.disableForegroundDispatch(this)
        }
    }

    @Suppress("DEPRECATION")
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val tag = intent.getParcelableExtra<Tag>(NfcAdapter.EXTRA_TAG)
        tag?.let { readTag(it) }
    }

    private fun readTag(tag: Tag) {
        val tagId = tag.id.joinToString("") { "%02x".format(it) }
        fetchRecord(tagId)
    }

    private fun fetchRecord(tagId: String) {
        Thread {
            try {
                val conn = URL("$backendUrl/api/records/$tagId").openConnection() as HttpURLConnection
                conn.requestMethod = "GET"
                val response = conn.inputStream.bufferedReader().use { it.readText() }
                handler.post { this@MainActivity.showRecord(tagId, response) }
            } catch (e: Exception) {
                handler.post { Toast.makeText(this@MainActivity, "Error: ${e.message}", Toast.LENGTH_LONG).show() }
            }
        }.start()
    }

    private fun showRecord(tagId: String, json: String) {
        val obj = JSONObject(json)
        val name = obj.optString("name", "Unknown")
        val type = obj.optString("type", "Unknown")
        val details = obj.optJSONObject("details")?.toString(2) ?: ""
        infoText.text = "Tag: $tagId\nType: $type\nName: $name\n\n$details"
        AlertDialog.Builder(this)
            .setTitle("Send emergency SMS?")
            .setMessage("Notify emergency contact for $name?")
            .setPositiveButton("Send") { _, _ -> this@MainActivity.sendNotification(tagId) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun sendNotification(tagId: String) {
        Thread {
            try {
                val conn = URL("$backendUrl/api/notify/$tagId").openConnection() as HttpURLConnection
                conn.requestMethod = "POST"
                conn.doOutput = true
                conn.outputStream.use { it.write("{}".toByteArray()) }
                val response = conn.inputStream.bufferedReader().use { it.readText() }
                handler.post { Toast.makeText(this@MainActivity, "SMS sent: $response", Toast.LENGTH_LONG).show() }
            } catch (e: Exception) {
                handler.post { Toast.makeText(this@MainActivity, "Error: ${e.message}", Toast.LENGTH_LONG).show() }
            }
        }.start()
    }
}
