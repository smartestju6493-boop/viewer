package com.example.largetextviewer

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.content.pm.PackageManager
import android.os.Environment
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.concurrent.atomic.AtomicBoolean
import java.io.InputStream
import java.io.File
import java.io.FileInputStream
import java.util.zip.ZipInputStream
import java.security.MessageDigest
import java.nio.charset.Charset

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private lateinit var androidBridge: AndroidBridge

    // 웹뷰 내 <input type="file"> 처리용 런처 (영구 권한 획득 처리 추가)
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val data = result.data
            val results = if (data != null) {
                val clipData = data.clipData
                if (clipData != null) {
                    val count = clipData.itemCount
                    Array(count) { i ->
                        val uri = clipData.getItemAt(i).uri
                        try {
                            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        } catch (e: SecurityException) {
                            e.printStackTrace()
                        }
                        uri
                    }
                } else {
                    data.data?.let { uri ->
                        try {
                            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        } catch (e: SecurityException) {
                            e.printStackTrace()
                        }
                        arrayOf(uri)
                    }
                }
            } else null
            
            fileChooserCallback?.onReceiveValue(results)
        } else {
            fileChooserCallback?.onReceiveValue(null)
        }
        fileChooserCallback = null
    }

    private var pendingViewUri: Uri? = null
    private var isPageLoaded: Boolean = false

    // AndroidBridge 호출용 파일 열기 런처
    val fileOpenLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val uri = result.data?.data
            if (uri != null) {
                handleIncomingUri(uri)
            }
        }
    }

    // 사용자 글꼴(TTF/OTF) 가져오기
    val fontPickLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
        if (uri == null) {
            postJs("javascript:if(window.onFontImported) window.onFontImported(null);")
        } else {
            Thread { importFontFromUri(uri) }.start()
        }
    }

    private fun handleIncomingUri(uri: Uri) {
        try {
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (e: Exception) {
            // 샤오미 자체 파일 탐색기(myprovider) 등은 persistable permission 미지원 가능 - 무시
        }

        val resolvedFile = resolveLocalFileFromUri(uri.toString())
        val effectiveUriStr = if (resolvedFile != null && resolvedFile.exists() && resolvedFile.canRead()) {
            resolvedFile.absolutePath
        } else {
            uri.toString()
        }

        val name = androidBridge.getFileName(effectiveUriStr)
        val size = androidBridge.getFileSize(effectiveUriStr)

        val jsCall = "javascript:if(window.onAndroidFileSelected) window.onAndroidFileSelected(${JSONObject.quote(effectiveUriStr)}, ${JSONObject.quote(name)}, $size);"
        webView.post {
            webView.evaluateJavascript(jsCall, null)
        }
    }

    fun resolveLocalFileFromUri(uriStr: String): File? {
        try {
            if (uriStr.startsWith("/")) {
                return File(uriStr)
            }
            if (uriStr.startsWith("file://", ignoreCase = true)) {
                val path = Uri.parse(uriStr).path ?: uriStr.substringAfter("file://")
                return File(safeDecode(path))
            }
            val decoded = safeDecode(uriStr)
            // 샤오미 파일 관리자 (com.mi.android.globalFileexplorer.myprovider/external_files/...) 대응
            if (decoded.contains("/external_files/")) {
                val rel = decoded.substringAfter("/external_files/").trimStart('/')
                val f = File("/storage/emulated/0/$rel")
                if (f.exists()) return f
            }
            if (decoded.contains("/root_files/")) {
                val rel = decoded.substringAfter("/root_files/")
                val f = File("/" + rel.trimStart('/'))
                if (f.exists()) return f
            }
            if (decoded.contains("raw:/")) {
                val rawPath = "/" + decoded.substringAfter("raw:/").trimStart('/')
                val f = File(rawPath)
                if (f.exists()) return f
            }
            if (decoded.contains("primary:")) {
                val rel = decoded.substringAfterLast("primary:").trimStart('/')
                val f = File("/storage/emulated/0/$rel")
                if (f.exists()) return f
            }
            val uri = Uri.parse(uriStr)
            contentResolver.query(uri, arrayOf("_data"), null, null, null)?.use { cursor ->
                val idx = cursor.getColumnIndex("_data")
                if (idx >= 0 && cursor.moveToFirst() && !cursor.isNull(idx)) {
                    val dataPath = cursor.getString(idx)
                    if (!dataPath.isNullOrEmpty()) {
                        val f = File(dataPath)
                        if (f.exists()) return f
                    }
                }
            }
        } catch (e: Exception) {
            // ignore
        }
        return null
    }

    fun openUriOrFileStream(uriStr: String): InputStream? {
        val localFile = resolveLocalFileFromUri(uriStr)
        if (localFile != null && localFile.exists() && localFile.canRead()) {
            return FileInputStream(localFile)
        }
        return try {
            if (uriStr.startsWith("/")) {
                FileInputStream(File(uriStr))
            } else if (uriStr.startsWith("file://", ignoreCase = true)) {
                val path = Uri.parse(uriStr).path ?: safeDecode(uriStr.substringAfter("file://"))
                FileInputStream(File(path))
            } else {
                contentResolver.openInputStream(Uri.parse(uriStr))
            }
        } catch (e: Exception) {
            null
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        
        androidBridge = AndroidBridge(this)
        
        if (intent?.action == Intent.ACTION_VIEW && intent?.data != null) {
            pendingViewUri = intent.data
        }

        webView = WebView(this).apply {
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    isPageLoaded = true
                    pendingViewUri?.let { u ->
                        pendingViewUri = null
                        handleIncomingUri(u)
                    }
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    fileChooserCallback?.onReceiveValue(null)
                    fileChooserCallback = filePathCallback

                    // ACTION_OPEN_DOCUMENT를 사용하여 영구 권한 획득이 가능하게 함
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        type = "*/*"
                        addCategory(Intent.CATEGORY_OPENABLE)
                    }

                    try {
                        fileChooserLauncher.launch(intent)
                    } catch (e: Exception) {
                        fileChooserCallback?.onReceiveValue(null)
                        fileChooserCallback = null
                        return false
                    }
                    return true
                }
            }
            
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = true
                allowContentAccess = true
                allowFileAccessFromFileURLs = true
                allowUniversalAccessFromFileURLs = true
            }
            
            // 자바스크립트 인터페이스 브릿지 연결
            addJavascriptInterface(androidBridge, "AndroidBridge")
        }

        val container = android.widget.FrameLayout(this).apply {
            fitsSystemWindows = true
            addView(webView)
        }
        
        setContentView(container)
        webView.loadUrl("file:///android_asset/index.html")

        // 뒤로가기: 웹 화면(탐색기/사이드바/모달)을 먼저 닫고, 처리할 게 없으면 두 번 눌러 종료
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!isPageLoaded) {
                    finish()
                    return
                }
                webView.evaluateJavascript(
                    "(function(){try{return !!(window.handleAndroidBack && window.handleAndroidBack());}catch(e){return false;}})()"
                ) { result ->
                    if (result != "true") {
                        val now = System.currentTimeMillis()
                        if (now - lastBackPressedAt < 2000L) {
                            finish()
                        } else {
                            lastBackPressedAt = now
                            Toast.makeText(this@MainActivity, "뒤로 버튼을 한 번 더 누르면 종료됩니다.", Toast.LENGTH_SHORT).show()
                        }
                    }
                }
            }
        })
    }

    private var lastBackPressedAt = 0L

    // 볼륨키 페이지 넘김은 "파일을 읽는 중 + 설정 ON"일 때만 가로채고, 그 외엔 시스템 볼륨 조절로 동작
    @Volatile
    var volumeKeyPagingEnabled: Boolean = false

    fun setKeepScreenOnFlag(enabled: Boolean) {
        runOnUiThread {
            if (enabled) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    fun postJs(script: String) {
        if (!::webView.isInitialized) return
        webView.post {
            webView.evaluateJavascript(script, null)
        }
    }

    fun launchNativeFilePicker() {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
            fileOpenLauncher.launch(intent)
        } catch (e: Exception) {
            val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
            fileOpenLauncher.launch(fallback)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == Intent.ACTION_VIEW && intent.data != null) {
            val u = intent.data!!
            if (isPageLoaded) {
                handleIncomingUri(u)
            } else {
                pendingViewUri = u
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (isPageLoaded && ::webView.isInitialized) {
            // 권한 설정 화면에서 돌아왔을 때 탐색기 새로고침
            webView.evaluateJavascript(
                "javascript:if(window.onAndroidResume) window.onAndroidResume();",
                null
            )
        }
    }

    override fun onPause() {
        super.onPause()
        // 앱이 백그라운드로 갈 때 진행도 동기화 즉시 업로드
        if (isPageLoaded && ::webView.isInitialized) {
            webView.evaluateJavascript("javascript:if(window.onAndroidPause) window.onAndroidPause();", null)
        }
    }

    private var searchThread: Thread? = null

    fun startAndroidSearch(uriStr: String, query: String, caseSensitive: Boolean, encoding: String) {
        searchThread?.interrupt()
        
        if (query.isEmpty()) {
            return
        }

        searchThread = Thread {
            performSearch(uriStr, query, caseSensitive, encoding)
        }.apply {
            start()
        }
    }

    private fun performSearch(uriStr: String, query: String, caseSensitive: Boolean, encoding: String) {
        val actualPath = getEpubCachePath(this, uriStr, encoding)
        val isEpub = uriStr.contains(".epub", ignoreCase = true) || androidBridge.getFileName(uriStr).endsWith(".epub", ignoreCase = true)
        val searchEncoding = if (isEpub) "utf-8" else encoding
        val encLower = searchEncoding.lowercase()
        val isUtf16Le = encLower.contains("utf-16le") || encLower == "utf-16"
        val isUtf16Be = encLower.contains("utf-16be")
        val isUtf16 = isUtf16Le || isUtf16Be
        val charset = resolveCharset(searchEncoding)

        val fileSize = if (isEpub && actualPath.startsWith("/")) {
            File(actualPath).length()
        } else {
            androidBridge.getFileSize(uriStr)
        }

        if (fileSize <= 0) {
            postJs("javascript:if(window.onAndroidSearchError) window.onAndroidSearchError('파일을 읽을 수 없습니다.');")
            return
        }

        val maxResults = 3000
        var totalMatches = 0
        val matches = JSONArray()

        fun flush() {
            if (matches.length() == 0) return
            val matchesStr = matches.toString()
            postJs("javascript:if(window.onAndroidSearchResults) window.onAndroidSearchResults($matchesStr);")
            while (matches.length() > 0) matches.remove(0)
        }

        /** 완전한 줄 단위 바이트 구간을 디코딩해 검색. 바이트 오프셋은 이전 매치 기준으로 누적 계산 */
        fun searchSegment(bytes: ByteArray, len: Int, absStart: Long, reportLimit: Long = Long.MAX_VALUE): Boolean {
            if (len <= 0) return true
            val text = String(bytes, 0, len, charset)
            var idx = text.indexOf(query, 0, ignoreCase = !caseSensitive)
            var prevIdx = 0
            var prevByte = 0L
            while (idx != -1) {
                if (Thread.currentThread().isInterrupted) return false
                prevByte += text.substring(prevIdx, idx).toByteArray(charset).size.toLong()
                prevIdx = idx
                if (prevByte >= reportLimit) break

                val ctxStart = maxOf(0, idx - 30)
                val ctxEnd = minOf(text.length, idx + query.length + 40)
                val snippet = text.substring(ctxStart, ctxEnd).replace("\r", "").replace("\n", " ")

                val matchObj = JSONObject()
                matchObj.put("offset", absStart + prevByte)
                matchObj.put("snippet", snippet)
                matchObj.put("matchIndex", idx - ctxStart)
                matchObj.put("matchLength", query.length)
                matches.put(matchObj)
                totalMatches++

                if (matches.length() >= 50) flush()
                if (totalMatches >= maxResults) return false
                idx = text.indexOf(query, idx + maxOf(1, query.length), ignoreCase = !caseSensitive)
            }
            return true
        }

        /** buf[0 until len] 에서 마지막 줄바꿈 다음 위치(잘라도 안전한 경계)를 찾는다. 없으면 -1 */
        fun lastLineBoundary(buf: ByteArray, len: Int): Int {
            if (isUtf16) {
                var i = (len - 2) - ((len - 2) % 2)
                while (i >= 0) {
                    val nl = if (isUtf16Le) (buf[i] == 10.toByte() && buf[i + 1] == 0.toByte())
                             else (buf[i] == 0.toByte() && buf[i + 1] == 10.toByte())
                    if (nl) return i + 2
                    i -= 2
                }
                return -1
            }
            var i = len - 1
            while (i >= 0) {
                if (buf[i] == 10.toByte()) return i + 1
                i--
            }
            return -1
        }

        try {
            val inputStream = if (isEpub && actualPath.startsWith("/")) {
                FileInputStream(File(actualPath))
            } else {
                openUriOrFileStream(uriStr)
            }
            if (inputStream == null) {
                postJs("javascript:if(window.onAndroidSearchError) window.onAndroidSearchError('파일을 열 수 없습니다.');")
                return
            }

            var limitReached = false
            inputStream.use { stream ->
                val chunkSize = 1024 * 1024
                // 이전 청크에서 넘어온 미완성 줄 + 새 청크를 담는 작업 버퍼
                var work = ByteArray(chunkSize * 2)
                var workLen = 0
                var workAbsStart = 0L
                var readTotal = 0L
                val readBuf = ByteArray(chunkSize)

                while (true) {
                    if (Thread.currentThread().isInterrupted) return
                    val bytesRead = stream.read(readBuf)
                    if (bytesRead == -1) break
                    if (bytesRead == 0) continue
                    if (workLen + bytesRead > work.size) {
                        work = work.copyOf(maxOf(work.size * 2, workLen + bytesRead))
                    }
                    System.arraycopy(readBuf, 0, work, workLen, bytesRead)
                    workLen += bytesRead
                    readTotal += bytesRead

                    var cut = lastLineBoundary(work, workLen)
                    var searchLen = cut
                    var reportLimit = Long.MAX_VALUE
                    if (cut <= 0 && workLen >= chunkSize * 4) {
                        // 줄바꿈이 전혀 없는 거대한 줄: 검색어 길이만큼 겹치게 남겨두고 자름 (경계에 걸친 결과 누락 방지)
                        var keep = workLen - (query.toByteArray(charset).size * 2 + 4)
                        if (isUtf16) {
                            keep -= keep % 2
                        } else {
                            while (keep > 0 && (work[keep].toInt() and 0x80) != 0) keep--
                        }
                        if (keep > 0) {
                            cut = keep
                            searchLen = workLen
                            reportLimit = keep.toLong()
                        }
                    }
                    if (cut > 0) {
                        if (!searchSegment(work, searchLen, workAbsStart, reportLimit)) {
                            limitReached = totalMatches >= maxResults
                            break
                        }
                        System.arraycopy(work, cut, work, 0, workLen - cut)
                        workLen -= cut
                        workAbsStart += cut
                    }

                    val percent = minOf(100L, (readTotal * 100) / fileSize).toInt()
                    postJs("javascript:if(window.onAndroidSearchProgress) window.onAndroidSearchProgress($percent);")
                }

                if (!limitReached && workLen > 0 && !Thread.currentThread().isInterrupted) {
                    searchSegment(work, workLen, workAbsStart)
                    limitReached = totalMatches >= maxResults
                }
            }

            if (Thread.currentThread().isInterrupted) return
            flush()
            if (limitReached) {
                postJs("javascript:if(window.onAndroidSearchLimit) window.onAndroidSearchLimit($maxResults);")
            }
            postJs("javascript:if(window.onAndroidSearchDone) window.onAndroidSearchDone();")

        } catch (e: Exception) {
            val errorMsg = e.message ?: "Unknown search error"
            postJs("javascript:if(window.onAndroidSearchError) window.onAndroidSearchError(${JSONObject.quote(errorMsg)});")
        }
    }

    /* ---------------- 목차(화/장) 자동 생성 ---------------- */

    private var tocThread: Thread? = null

    fun startTocScan(uriStr: String, encoding: String, pattern: String) {
        tocThread?.interrupt()
        if (pattern.isEmpty()) return
        tocThread = Thread { performTocScan(uriStr, encoding, pattern) }.apply { start() }
    }

    /**
     * 파일 전체를 줄 단위로 훑어 목차 패턴과 일치하는 짧은 줄의 바이트 위치를 수집한다.
     * 결과: window.onTocResult([{title, offset}], truncated) / 진행: window.onTocProgress(pct)
     */
    private fun performTocScan(uriStr: String, encoding: String, pattern: String) {
        val actualPath = getEpubCachePath(this, uriStr, encoding)
        val isEpub = uriStr.contains(".epub", ignoreCase = true) || androidBridge.getFileName(uriStr).endsWith(".epub", ignoreCase = true)
        val enc = if (isEpub) "utf-8" else encoding
        val encLower = enc.lowercase()
        val isUtf16Le = encLower.contains("utf-16le") || encLower == "utf-16"
        val isUtf16Be = encLower.contains("utf-16be")
        val isUtf16 = isUtf16Le || isUtf16Be
        val charset = resolveCharset(enc)

        val regex = try {
            java.util.regex.Pattern.compile(
                pattern,
                java.util.regex.Pattern.MULTILINE or java.util.regex.Pattern.CASE_INSENSITIVE or java.util.regex.Pattern.UNICODE_CASE
            )
        } catch (e: Exception) {
            postJs("javascript:if(window.onTocError) window.onTocError(${JSONObject.quote("목차 패턴이 올바르지 않습니다: " + (e.message ?: ""))});")
            return
        }

        val fileSize = if (isEpub && actualPath.startsWith("/")) File(actualPath).length() else androidBridge.getFileSize(uriStr)
        val maxEntries = 40000
        val maxTitleLen = 60
        val entries = JSONArray()

        fun scanSegment(bytes: ByteArray, len: Int, absStart: Long): Boolean {
            if (len <= 0) return true
            val text = String(bytes, 0, len, charset)
            val m = regex.matcher(text)
            var prevIdx = 0
            var prevByte = 0L
            while (m.find()) {
                if (Thread.currentThread().isInterrupted) return false
                val idx = m.start()
                var lineEnd = text.indexOf('\n', idx)
                if (lineEnd < 0) lineEnd = text.length
                val title = text.substring(idx, lineEnd).replace("\r", "").trim()
                if (title.isEmpty() || title.length > maxTitleLen) continue
                prevByte += text.substring(prevIdx, idx).toByteArray(charset).size.toLong()
                prevIdx = idx
                entries.put(JSONObject().put("title", title).put("offset", absStart + prevByte))
                if (entries.length() >= maxEntries) return false
            }
            return true
        }

        fun lastLineBoundary(buf: ByteArray, len: Int): Int {
            if (isUtf16) {
                var i = (len - 2) - ((len - 2) % 2)
                while (i >= 0) {
                    val nl = if (isUtf16Le) (buf[i] == 10.toByte() && buf[i + 1] == 0.toByte())
                             else (buf[i] == 0.toByte() && buf[i + 1] == 10.toByte())
                    if (nl) return i + 2
                    i -= 2
                }
                return -1
            }
            var i = len - 1
            while (i >= 0) {
                if (buf[i] == 10.toByte()) return i + 1
                i--
            }
            return -1
        }

        try {
            val inputStream = if (isEpub && actualPath.startsWith("/")) FileInputStream(File(actualPath)) else openUriOrFileStream(uriStr)
            if (inputStream == null) {
                postJs("javascript:if(window.onTocError) window.onTocError('파일을 열 수 없습니다.');")
                return
            }
            var truncated = false
            inputStream.use { stream ->
                val chunkSize = 1024 * 1024
                var work = ByteArray(chunkSize * 2)
                var workLen = 0
                var workAbsStart = 0L
                var readTotal = 0L
                val readBuf = ByteArray(chunkSize)
                var lastProgressAt = 0L
                while (true) {
                    if (Thread.currentThread().isInterrupted) return
                    val n = stream.read(readBuf)
                    if (n == -1) break
                    if (n == 0) continue
                    if (workLen + n > work.size) work = work.copyOf(maxOf(work.size * 2, workLen + n))
                    System.arraycopy(readBuf, 0, work, workLen, n)
                    workLen += n
                    readTotal += n
                    var cut = lastLineBoundary(work, workLen)
                    if (cut <= 0 && workLen >= chunkSize * 4) {
                        cut = workLen - (workLen % 2) // 줄바꿈 없는 거대한 줄은 목차가 아니므로 그냥 넘김
                    }
                    if (cut > 0) {
                        if (!scanSegment(work, cut, workAbsStart)) {
                            truncated = entries.length() >= maxEntries
                            break
                        }
                        System.arraycopy(work, cut, work, 0, workLen - cut)
                        workLen -= cut
                        workAbsStart += cut
                    }
                    val now = System.currentTimeMillis()
                    if (fileSize > 0 && now - lastProgressAt > 200) {
                        lastProgressAt = now
                        val pct = minOf(100L, readTotal * 100 / fileSize).toInt()
                        postJs("javascript:if(window.onTocProgress) window.onTocProgress($pct);")
                    }
                }
                if (!truncated && workLen > 0 && !Thread.currentThread().isInterrupted) {
                    scanSegment(work, workLen, workAbsStart)
                    truncated = entries.length() >= maxEntries
                }
            }
            if (Thread.currentThread().isInterrupted) return
            postJs("javascript:if(window.onTocResult) window.onTocResult(${entries}, $truncated);")
        } catch (e: Exception) {
            postJs("javascript:if(window.onTocError) window.onTocError(${JSONObject.quote(e.message ?: "목차 생성 실패")});")
        }
    }

    /* ---------------- 사용자 글꼴 ---------------- */

    fun fontsDir(): File = File(filesDir, "fonts").apply { mkdirs() }

    fun launchFontPicker() {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
            fontPickLauncher.launch(intent)
        } catch (e: Exception) {
            postJs("javascript:if(window.onFontImported) window.onFontImported(null);")
        }
    }

    private fun importFontFromUri(uri: Uri) {
        try {
            val rawName = androidBridge.getFileName(uri.toString())
            val lower = rawName.lowercase()
            if (!(lower.endsWith(".ttf") || lower.endsWith(".otf") || lower.endsWith(".woff") || lower.endsWith(".woff2"))) {
                postJs("javascript:if(window.onFontImportError) window.onFontImportError('TTF, OTF, WOFF 글꼴 파일만 추가할 수 있습니다.');")
                return
            }
            val safeName = rawName.replace(Regex("[\\\\/:*?\"<>|]"), "_")
            val target = File(fontsDir(), safeName)
            contentResolver.openInputStream(uri)?.use { input ->
                target.outputStream().use { out -> input.copyTo(out) }
            } ?: throw Exception("글꼴 파일을 읽을 수 없습니다.")
            val obj = JSONObject().put("name", safeName).put("url", "file://" + target.absolutePath)
            postJs("javascript:if(window.onFontImported) window.onFontImported($obj);")
        } catch (e: Exception) {
            postJs("javascript:if(window.onFontImportError) window.onFontImportError(${JSONObject.quote(e.message ?: "글꼴 추가 실패")});")
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (volumeKeyPagingEnabled) {
            if (keyCode == KeyEvent.KEYCODE_VOLUME_UP) {
                webView.evaluateJavascript("javascript:if(window.onVolumeKey) window.onVolumeKey('up');", null)
                return true
            } else if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
                webView.evaluateJavascript("javascript:if(window.onVolumeKey) window.onVolumeKey('down');", null)
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent?): Boolean {
        if (volumeKeyPagingEnabled && (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        postJs("javascript:if(window.onAndroidResume) window.onAndroidResume();")
    }

    /* ---------------- 저장소 루트 / 전체 스캔 (내장 서재) ---------------- */

    fun hasStoragePermission(): Boolean {
        return if (android.os.Build.VERSION.SDK_INT >= 30) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(this, android.Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
        }
    }

    /** 내장 저장소 + (있다면) SD 카드 루트 목록 */
    fun storageRoots(): List<Pair<String, File>> {
        val list = mutableListOf<Pair<String, File>>()
        @Suppress("DEPRECATION")
        val primary = Environment.getExternalStorageDirectory()
        list.add("내장 저장소" to primary)
        try {
            var sdIndex = 0
            getExternalFilesDirs(null).forEach { d ->
                if (d == null) return@forEach
                val p = d.absolutePath
                val idx = p.indexOf("/Android/data/")
                if (idx > 0) {
                    val root = File(p.substring(0, idx))
                    if (root.absolutePath != primary.absolutePath && root.exists()) {
                        sdIndex++
                        list.add((if (sdIndex == 1) "SD 카드" else "SD 카드 $sdIndex") to root)
                    }
                }
            }
        } catch (e: Exception) {
            // ignore
        }
        return list
    }

    fun isSupportedName(name: String): Boolean {
        val lower = name.lowercase()
        return lower.endsWith(".txt") || lower.endsWith(".epub") || lower.endsWith(".zip")
    }

    private val libraryScanRunning = AtomicBoolean(false)
    @Volatile
    private var libraryScanCancel = false

    private fun libraryIndexFile(): File = File(filesDir, "library_index.json")

    fun readLibraryIndex(): String {
        return try {
            val f = libraryIndexFile()
            if (f.exists()) f.readText(Charsets.UTF_8) else "{}"
        } catch (e: Exception) {
            "{}"
        }
    }

    fun cancelLibraryScan() {
        libraryScanCancel = true
    }

    /**
     * 저장소 전체에서 TXT/EPUB/ZIP 파일을 백그라운드로 수집해 캐시에 저장한다.
     * 진행 상황: window.onLibraryScanProgress(found, dirs) / 완료: window.onLibraryScanDone(ok)
     */
    fun startLibraryScan() {
        if (!libraryScanRunning.compareAndSet(false, true)) return
        libraryScanCancel = false
        Thread {
            try {
                val files = JSONArray()
                var found = 0
                var dirs = 0
                var lastProgressAt = 0L
                val visited = HashSet<String>()
                val stack = ArrayDeque<Pair<File, Int>>()
                val roots = storageRoots().map { it.second }.toMutableList()
                getExternalFilesDir(null)?.let { roots.add(File(it, "Extracted")) }
                roots.forEach { if (it.exists()) stack.addLast(it to 0) }

                while (stack.isNotEmpty() && !libraryScanCancel) {
                    val (dir, depth) = stack.removeLast()
                    val canon = try { dir.canonicalPath } catch (e: Exception) { dir.absolutePath }
                    if (!visited.add(canon)) continue
                    dirs++
                    val children: Array<File> = (try { dir.listFiles() } catch (e: Exception) { null }) ?: continue
                    for (f in children) {
                        val n = f.name
                        if (n.startsWith(".")) continue
                        if (f.isDirectory) {
                            // 루트 바로 아래 Android(앱 데이터) 폴더와 너무 깊은 경로는 제외
                            if (depth == 0 && n == "Android") continue
                            if (depth >= 15) continue
                            stack.addLast(f to depth + 1)
                        } else if (isSupportedName(n)) {
                            val o = JSONObject()
                            o.put("name", n)
                            o.put("path", f.absolutePath)
                            o.put("dir", f.parent ?: "")
                            o.put("size", f.length())
                            o.put("mtime", f.lastModified())
                            files.put(o)
                            found++
                        }
                    }
                    val now = System.currentTimeMillis()
                    if (now - lastProgressAt > 300L) {
                        lastProgressAt = now
                        postJs("javascript:if(window.onLibraryScanProgress) window.onLibraryScanProgress($found, $dirs);")
                    }
                }

                if (libraryScanCancel) {
                    postJs("javascript:if(window.onLibraryScanDone) window.onLibraryScanDone(false);")
                } else {
                    val result = JSONObject()
                    result.put("files", files)
                    result.put("scannedAt", System.currentTimeMillis())
                    result.put("dirs", dirs)
                    libraryIndexFile().writeText(result.toString(), Charsets.UTF_8)
                    postJs("javascript:if(window.onLibraryScanDone) window.onLibraryScanDone(true);")
                }
            } catch (e: Exception) {
                postJs("javascript:if(window.onLibraryScanDone) window.onLibraryScanDone(false);")
            } finally {
                libraryScanRunning.set(false)
            }
        }.start()
    }

    /** 인코딩 이름을 실제 Charset 으로 변환 (EUC-KR 은 확장 한글까지 포함하는 CP949 우선) */
    fun resolveCharset(encoding: String): Charset {
        val lower = encoding.lowercase()
        val candidates = if (lower.contains("kr") || lower.contains("949")) {
            listOf("x-windows-949", "MS949", "CP949", "EUC-KR")
        } else if (lower.contains("utf-16le") || lower == "utf-16") {
            listOf("UTF-16LE")
        } else if (lower.contains("utf-16be")) {
            listOf("UTF-16BE")
        } else {
            listOf(encoding, "UTF-8")
        }
        for (c in candidates) {
            try {
                return Charset.forName(c)
            } catch (e: Exception) {
                continue
            }
        }
        return Charsets.UTF_8
    }

    /** 파일 앞부분 64KB 로 인코딩 추정: utf-8 / euc-kr / utf-16le / utf-16be */
    fun detectFileEncoding(uriStr: String): String {
        try {
            val ins = openUriOrFileStream(uriStr) ?: return "utf-8"
            ins.use { s ->
                val buf = ByteArray(64 * 1024)
                var n = 0
                while (n < buf.size) {
                    val r = s.read(buf, n, buf.size - n)
                    if (r <= 0) break
                    n += r
                }
                if (n <= 0) return "utf-8"
                if (n >= 3 && buf[0] == 0xEF.toByte() && buf[1] == 0xBB.toByte() && buf[2] == 0xBF.toByte()) return "utf-8"
                if (n >= 2 && buf[0] == 0xFF.toByte() && buf[1] == 0xFE.toByte()) return "utf-16le"
                if (n >= 2 && buf[0] == 0xFE.toByte() && buf[1] == 0xFF.toByte()) return "utf-16be"

                // BOM 없는 UTF-16 추정 (짝/홀수 위치의 0x00 비율)
                val sample = minOf(n, 8192)
                var zeroEven = 0
                var zeroOdd = 0
                for (i in 0 until sample) {
                    if (buf[i].toInt() == 0) {
                        if (i % 2 == 0) zeroEven++ else zeroOdd++
                    }
                }
                if (zeroOdd > sample / 8 && zeroOdd > zeroEven * 4) return "utf-16le"
                if (zeroEven > sample / 8 && zeroEven > zeroOdd * 4) return "utf-16be"

                // 버퍼 끝에서 잘린 UTF-8 멀티바이트 시퀀스 제외
                var end = n
                var k = end - 1
                var back = 0
                while (k >= 0 && back < 4 && (buf[k].toInt() and 0xC0) == 0x80) {
                    k--
                    back++
                }
                if (k >= 0 && (buf[k].toInt() and 0x80) != 0) {
                    val lead = buf[k].toInt() and 0xFF
                    val need = when {
                        lead >= 0xF0 -> 4
                        lead >= 0xE0 -> 3
                        lead >= 0xC0 -> 2
                        else -> 1
                    }
                    if (end - k < need) end = k
                }

                val decoder = Charsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                return try {
                    decoder.decode(ByteBuffer.wrap(buf, 0, end))
                    "utf-8"
                } catch (e: CharacterCodingException) {
                    "euc-kr"
                }
            }
        } catch (e: Exception) {
            return "utf-8"
        }
    }

    fun getEpubCachePath(context: Context, uriStr: String, encoding: String): String {
        if (!uriStr.contains(".epub", ignoreCase = true) && !androidBridge.getFileName(uriStr).endsWith(".epub", ignoreCase = true)) {
            return uriStr
        }
        
        try {
            val uri = Uri.parse(uriStr)
            val fileSize = androidBridge.getFileSize(uriStr)
            val pathHash = md5(uriStr)
            val cacheDir = File(context.cacheDir, "epub_cache")
            if (!cacheDir.exists()) cacheDir.mkdirs()
            
            val cacheFile = File(cacheDir, "${pathHash}_${fileSize}.txt")
            
            if (!cacheFile.exists()) {
                cacheDir.listFiles()?.forEach { file ->
                    if (file.name.startsWith(pathHash)) {
                        file.delete()
                    }
                }
                
                val success = extractEpubToTxt(context, uri, cacheFile, encoding)
                if (!success) {
                    return uriStr
                }
            }
            
            return cacheFile.absolutePath
        } catch (e: Exception) {
            e.printStackTrace()
            return uriStr
        }
    }

    private fun extractEpubToTxt(context: Context, uri: Uri, destFile: File, encoding: String): Boolean {
        val resolver = context.contentResolver
        val pathHash = md5(uri.toString())
        val tempDir = File(context.cacheDir, "temp_epub_${pathHash}")
        if (tempDir.exists()) {
            try { tempDir.deleteRecursively() } catch (e: Exception) {}
        }
        tempDir.mkdirs()

        try {
            // 1. 임시 디렉토리에 전체 압축 해제 (경로 트래버설 및 절대경로 접두사 안전 처리)
            val rawStream: InputStream? = if (uri.scheme == null || uri.scheme == "file") {
                FileInputStream(File(uri.path ?: uri.toString()))
            } else {
                resolver.openInputStream(uri)
            }
            rawStream?.use { fis ->
                ZipInputStream(fis).use { zis ->
                    var entry = zis.nextEntry
                    while (entry != null) {
                        if (!entry.isDirectory) {
                            val safeName = safeDecode(entry.name).replace('\\', '/').trim()
                            var cleanName = safeName
                            while (cleanName.startsWith("/") || cleanName.startsWith(".")) {
                                if (cleanName.startsWith("/")) {
                                    cleanName = cleanName.substring(1)
                                } else if (cleanName.startsWith("./")) {
                                    cleanName = cleanName.substring(2)
                                } else if (cleanName.startsWith("../")) {
                                    cleanName = cleanName.substring(3)
                                } else {
                                    break
                                }
                            }
                            if (cleanName.isNotEmpty()) {
                                val outFile = File(tempDir, cleanName)
                                outFile.parentFile?.mkdirs()
                                outFile.outputStream().use { fos ->
                                    zis.copyTo(fos)
                                }
                            }
                        }
                        entry = zis.nextEntry
                    }
                }
            }

            // 2. META-INF/container.xml 조회 (속성 독립 정규식 사용)
            var opfPath: String? = null
            val containerFile = File(tempDir, "META-INF/container.xml")
            if (containerFile.exists()) {
                val xmlStr = containerFile.readText(Charsets.UTF_8)
                val rootfileRegex = Regex("<rootfile\\s+([^>]+)>")
                val fullPathRegex = Regex("full-path\\s*=\\s*[\"']([^\"']+)[\"']")
                val rootfileMatch = rootfileRegex.find(xmlStr)
                if (rootfileMatch != null) {
                    val attrs = rootfileMatch.groupValues[1]
                    val pathMatch = fullPathRegex.find(attrs)
                    if (pathMatch != null) {
                        opfPath = safeDecode(pathMatch.groupValues[1]).replace('\\', '/')
                    }
                }
            }

            // container.xml 파싱에 실패한 경우 .opf 파일 직접 수색
            if (opfPath == null) {
                tempDir.walkTopDown().forEach { file ->
                    if (file.isFile && file.name.endsWith(".opf", ignoreCase = true)) {
                        opfPath = file.relativeTo(tempDir).path.replace('\\', '/')
                    }
                }
            }

            if (opfPath == null) return false
            val opfFile = File(tempDir, opfPath!!)
            if (!opfFile.exists()) return false

            val opfDir = if (opfPath!!.contains("/")) opfPath!!.substringBeforeLast("/") else ""
            val opfXml = opfFile.readText(Charsets.UTF_8)

            // manifest 아이템 파싱 (속성 순서 및 따옴표 완전 대응)
            val manifestItems = mutableMapOf<String, String>()
            val itemTagRegex = Regex("<item\\s+([^>]+)>")
            val idRegex = Regex("id\\s*=\\s*[\"']([^\"']+)[\"']")
            val hrefRegex = Regex("href\\s*=\\s*[\"']([^\"']+)[\"']")
            
            itemTagRegex.findAll(opfXml).forEach { tagMatch ->
                val attrs = tagMatch.groupValues[1]
                val idMatch = idRegex.find(attrs)
                val hrefMatch = hrefRegex.find(attrs)
                if (idMatch != null && hrefMatch != null) {
                    val id = idMatch.groupValues[1]
                    val href = safeDecode(hrefMatch.groupValues[1])
                    val fullHref = if (opfDir.isNotEmpty()) {
                        "$opfDir/$href".replace("//", "/").replace("\\", "/")
                    } else href
                    manifestItems[id] = fullHref
                }
            }

            // spine 파싱 (속성 순서 및 따옴표 대응)
            val spineItems = mutableListOf<String>()
            val itemrefRegex = Regex("<itemref\\s+([^>]+)>")
            val idrefRegex = Regex("idref\\s*=\\s*[\"']([^\"']+)[\"']")
            
            val spineBlockMatch = Regex("<spine[^>]*>([\\s\\S]*?)</spine>").find(opfXml)
            if (spineBlockMatch != null) {
                val spineXml = spineBlockMatch.groupValues[1]
                itemrefRegex.findAll(spineXml).forEach { refMatch ->
                    val attrs = refMatch.groupValues[1]
                    val idrefMatch = idrefRegex.find(attrs)
                    idrefMatch?.let {
                        val idref = it.groupValues[1]
                        manifestItems[idref]?.let { path ->
                            spineItems.add(path)
                        }
                    }
                }
            }

            // spine이 비어있으면 html 파일들 수집 후 정렬
            if (spineItems.isEmpty()) {
                tempDir.walkTopDown().forEach { file ->
                    if (file.isFile && (file.name.endsWith(".html", true) || file.name.endsWith(".xhtml", true) || file.name.endsWith(".htm", true))) {
                        spineItems.add(file.relativeTo(tempDir).path.replace('\\', '/'))
                    }
                }
                spineItems.sort()
            }

            val targetCharset = try {
                Charset.forName(encoding)
            } catch (e: Exception) {
                Charsets.UTF_8
            }

            // 3. 텍스트 추출 및 병합 기록 (다중 디코딩 인코딩 폴백 지원)
            val textBuilder = java.lang.StringBuilder()
            spineItems.forEach { refPath ->
                val normRef = refPath.replace('\\', '/').replace("//", "/")
                var htmlFile = File(tempDir, normRef)
                if (!htmlFile.exists()) {
                    val basename = normRef.substringAfterLast('/')
                    val matchFile = tempDir.walkTopDown().firstOrNull { it.isFile && it.name == basename }
                    if (matchFile != null) {
                        htmlFile = matchFile
                    }
                }

                if (htmlFile.exists()) {
                    try {
                        val contentBytes = htmlFile.readBytes()
                        var htmlText: String? = null
                        for (enc in listOf(targetCharset.name(), "UTF-8", "EUC-KR", "MS949", "UTF-16")) {
                            try {
                                htmlText = String(contentBytes, Charset.forName(enc))
                                break
                            } catch (e: Exception) {
                                continue
                            }
                        }
                        if (htmlText == null) {
                            htmlText = String(contentBytes, Charsets.UTF_8)
                        }
                        
                        var plainText = htmlText!!
                        plainText = plainText.replace(Regex("<style[^>]*?>[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), "")
                        plainText = plainText.replace(Regex("<script[^>]*?>[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), "")
                        plainText = plainText.replace(Regex("<br\\s*/?>", RegexOption.IGNORE_CASE), "\n")
                        plainText = plainText.replace(Regex("</?(p|div|h[1-6]|li|tr|blockquote)[^>]*?>", RegexOption.IGNORE_CASE), "\n")
                        plainText = plainText.replace(Regex("<[^>]+?>"), "")

                        var decoded = unescapeHtmlSimple(plainText)

                        val lines = decoded.split('\n').map { it.trim() }
                        val cleanedLines = mutableListOf<String>()
                        var prevEmpty = false
                        lines.forEach { line ->
                            if (line.isNotEmpty()) {
                                cleanedLines.add(line)
                                prevEmpty = false
                            } else {
                                if (!prevEmpty) {
                                    cleanedLines.add("")
                                    prevEmpty = true
                                }
                            }
                        }
                        textBuilder.append(cleanedLines.joinToString("\n")).append("\n\n")
                    } catch (e: Exception) {
                        e.printStackTrace()
                    }
                }
            }

            destFile.writeText(textBuilder.toString(), Charsets.UTF_8)
            return true
        } catch (e: Exception) {
            e.printStackTrace()
            return false
        } finally {
            // 4. 임시 폴더 삭제
            try {
                tempDir.deleteRecursively()
            } catch (e: Exception) {
                e.printStackTrace()
            }
        }
    }
    
    private fun safeDecode(str: String): String {
        return try {
            val placeholder = "___PLUS_HOLDER___"
            val temp = str.replace("+", placeholder)
            val decoded = java.net.URLDecoder.decode(temp, "UTF-8")
            decoded.replace(placeholder, "+")
        } catch (e: Exception) {
            str
        }
    }

    private fun unescapeHtmlSimple(str: String): String {
        return str
            .replace("&nbsp;", " ")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&amp;", "&")
            .replace("&quot;", "\"")
            .replace("&#039;", "'")
            .replace("&apos;", "'")
    }
    
    fun md5(str: String): String {
        val md = MessageDigest.getInstance("MD5")
        val bigInt = java.math.BigInteger(1, md.digest(str.toByteArray()))
        return String.format("%032x", bigInt)
    }
}

class AndroidBridge(private val activity: MainActivity) {

    @JavascriptInterface
    fun isAndroid(): Boolean = true

    @JavascriptInterface
    fun requestFile() {
        activity.runOnUiThread {
            activity.launchNativeFilePicker()
        }
    }

    @JavascriptInterface
    fun getFileSize(uriStr: String): Long {
        return try {
            val localFile = activity.resolveLocalFileFromUri(uriStr)
            if (uriStr.contains(".epub", ignoreCase = true) || getFileName(uriStr).endsWith(".epub", ignoreCase = true)) {
                var origSize: Long = 0
                if (localFile != null && localFile.exists()) {
                    origSize = localFile.length()
                } else {
                    val uri = Uri.parse(uriStr)
                    try {
                        activity.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                            if (sizeIndex >= 0 && cursor.moveToFirst() && !cursor.isNull(sizeIndex)) {
                                origSize = cursor.getLong(sizeIndex)
                            }
                        }
                    } catch (e: Exception) {}
                    if (origSize <= 0L) {
                        try {
                            activity.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                                origSize = afd.length
                            }
                        } catch (e: Exception) {}
                    }
                }
                val pathHash = activity.md5(uriStr)
                val cacheDir = File(activity.cacheDir, "epub_cache")
                val cacheFile = File(cacheDir, "${pathHash}_${origSize}.txt")
                if (cacheFile.exists()) {
                    return cacheFile.length()
                }
                return if (origSize > 0L) origSize else 1L
            }

            if (localFile != null && localFile.exists()) {
                return localFile.length()
            }

            val uri = Uri.parse(uriStr)
            var size: Long = 0
            try {
                activity.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIndex >= 0 && cursor.moveToFirst() && !cursor.isNull(sizeIndex)) {
                        size = cursor.getLong(sizeIndex)
                    }
                }
            } catch (e: Exception) {}
            if (size <= 0L) {
                try {
                    activity.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                        size = afd.length
                    }
                } catch (e: Exception) {}
            }
            if (size <= 0L) {
                // 샤오미 프로바이더가 사이즈를 반환하지 않는 경우에도 정상 진행되도록 양수 폴백
                size = 1L
            }
            size
        } catch (e: Exception) {
            1L
        }
    }

    @JavascriptInterface
    fun getFileName(uriStr: String): String {
        try {
            val localFile = activity.resolveLocalFileFromUri(uriStr)
            if (localFile != null && localFile.name.isNotEmpty()) {
                return localFile.name
            }

            val uri = Uri.parse(uriStr)
            var name: String? = null
            try {
                activity.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
                            name = cursor.getString(nameIndex)
                        }
                        if (name.isNullOrEmpty()) {
                            val dataIndex = cursor.getColumnIndex("_data")
                            if (dataIndex >= 0 && !cursor.isNull(dataIndex)) {
                                val dataPath = cursor.getString(dataIndex)
                                if (!dataPath.isNullOrEmpty()) {
                                    name = File(dataPath).name
                                }
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                // 샤오미 커스텀 프로바이더나 file:// URI에서 query 예외 발생 시 폴백 진행
            }

            if (name.isNullOrEmpty()) {
                val rawSeg = uri.lastPathSegment ?: uriStr
                val decodedSeg = try {
                    java.net.URLDecoder.decode(rawSeg, "UTF-8")
                } catch (e: Exception) {
                    rawSeg
                }
                name = decodedSeg.substringAfterLast('/').substringAfterLast(':').substringBefore('?')
            }

            var finalName = (name ?: "Unknown").trim()
            val lower = finalName.lowercase()
            if (!lower.endsWith(".txt") && !lower.endsWith(".epub") && !lower.endsWith(".zip")) {
                // MIME 타입 또는 매직 바이트(PK\x03\x04)로 확장자 보정 (샤오미 다운로드/프로바이더 대응)
                val mime = try { activity.contentResolver.getType(uri)?.lowercase() ?: "" } catch (e: Exception) { "" }
                if (mime.contains("epub")) {
                    finalName += ".epub"
                } else if (mime.contains("zip")) {
                    finalName += ".zip"
                } else if (mime.contains("text")) {
                    finalName += ".txt"
                } else {
                    try {
                        activity.openUriOrFileStream(uriStr)?.use { ins ->
                            val header = ByteArray(4)
                            val read = ins.read(header)
                            if (read == 4 && header[0] == 0x50.toByte() && header[1] == 0x4B.toByte() && header[2] == 0x03.toByte() && header[3] == 0x04.toByte()) {
                                finalName += ".zip"
                            }
                        }
                    } catch (e: Exception) {}
                }
            }
            return finalName
        } catch (e: Exception) {
            return "Unknown"
        }
    }

    @JavascriptInterface
    fun readChunk(uriStr: String, offset: Long, length: Int, encoding: String): String {
        return try {
            val actualPath = activity.getEpubCachePath(activity, uriStr, encoding)
            val isEpub = uriStr.contains(".epub", ignoreCase = true) || getFileName(uriStr).endsWith(".epub", ignoreCase = true)
            val encLower = if (isEpub) "utf-8" else encoding.lowercase()
            val isUtf16Le = encLower.contains("utf-16le") || encLower == "utf-16"
            val isUtf16Be = encLower.contains("utf-16be")
            val isUtf16 = isUtf16Le || isUtf16Be

            val reqOffset = if (isUtf16) (offset - (offset % 2L)).coerceAtLeast(0L) else offset.coerceAtLeast(0L)
            val sliceStart = if (isUtf16) {
                ((reqOffset - 2048L).coerceAtLeast(0L)) and -2L
            } else {
                (reqOffset - 2048L).coerceAtLeast(0L)
            }
            val prefixLen = (reqOffset - sliceStart).toInt()
            val maxReadLen = prefixLen + length + 4096

            val inputStream: InputStream = if (isEpub && actualPath.startsWith("/")) {
                FileInputStream(File(actualPath))
            } else {
                activity.openUriOrFileStream(uriStr)
                    ?: return JSONObject().put("error", "Cannot open stream").toString()
            }
            
            inputStream.use { stream ->
                var skipped = 0L
                while (skipped < sliceStart) {
                    val skip = stream.skip(sliceStart - skipped)
                    if (skip <= 0) {
                        val b = stream.read()
                        if (b == -1) break
                        skipped += 1L
                    } else {
                        skipped += skip
                    }
                }
                
                val buffer = ByteArray(maxReadLen)
                var bytesRead = 0
                while (bytesRead < maxReadLen) {
                    val read = stream.read(buffer, bytesRead, maxReadLen - bytesRead)
                    if (read == -1) break
                    bytesRead += read
                }

                if (bytesRead <= 0) {
                    val emptyResp = JSONObject()
                    emptyResp.put("base64", "")
                    emptyResp.put("start", reqOffset)
                    emptyResp.put("end", reqOffset)
                    return emptyResp.toString()
                }

                val relReqStart = prefixLen.coerceAtMost(bytesRead)
                var actualStart = reqOffset

                // 1) 시작 오프셋 라인 및 멀티바이트/UTF-16 경계 정렬
                if (reqOffset > 0L && relReqStart < bytesRead) {
                    if (isUtf16Le) {
                        val alreadyLineStart = relReqStart >= 2 && buffer[relReqStart - 2] == 10.toByte() && buffer[relReqStart - 1] == 0.toByte()
                        if (!alreadyLineStart) {
                            var newlinePos = -1
                            val searchLimit = minOf(bytesRead - 1, relReqStart + 4096)
                            var idx = relReqStart - (relReqStart % 2)
                            while (idx < searchLimit) {
                                if (buffer[idx] == 10.toByte() && buffer[idx + 1] == 0.toByte()) {
                                    newlinePos = idx
                                    break
                                }
                                idx += 2
                            }
                            if (newlinePos != -1) {
                                actualStart = sliceStart + newlinePos + 2L
                            } else {
                                var alignedIdx = relReqStart - (relReqStart % 2)
                                if (alignedIdx + 1 < bytesRead) {
                                    val highByte = buffer[alignedIdx + 1].toInt() and 0xFF
                                    if ((highByte and 0xFC) == 0xDC) {
                                        alignedIdx += 2 // Low Surrogate 건너뛰기
                                    }
                                }
                                actualStart = sliceStart + alignedIdx
                            }
                        }
                    } else if (isUtf16Be) {
                        val alreadyLineStart = relReqStart >= 2 && buffer[relReqStart - 2] == 0.toByte() && buffer[relReqStart - 1] == 10.toByte()
                        if (!alreadyLineStart) {
                            var newlinePos = -1
                            val searchLimit = minOf(bytesRead - 1, relReqStart + 4096)
                            var idx = relReqStart - (relReqStart % 2)
                            while (idx < searchLimit) {
                                if (buffer[idx] == 0.toByte() && buffer[idx + 1] == 10.toByte()) {
                                    newlinePos = idx
                                    break
                                }
                                idx += 2
                            }
                            if (newlinePos != -1) {
                                actualStart = sliceStart + newlinePos + 2L
                            } else {
                                var alignedIdx = relReqStart - (relReqStart % 2)
                                if (alignedIdx + 1 < bytesRead) {
                                    val highByte = buffer[alignedIdx].toInt() and 0xFF
                                    if ((highByte and 0xFC) == 0xDC) {
                                        alignedIdx += 2 // Low Surrogate 건너뛰기
                                    }
                                }
                                actualStart = sliceStart + alignedIdx
                            }
                        }
                    } else {
                        val alreadyLineStart = relReqStart >= 1 && buffer[relReqStart - 1] == 10.toByte()
                        if (!alreadyLineStart) {
                            var newlinePos = -1
                            val searchLimit = minOf(bytesRead, relReqStart + 4096)
                            for (idx in relReqStart until searchLimit) {
                                if (buffer[idx] == 10.toByte()) {
                                    newlinePos = idx
                                    break
                                }
                            }
                            if (newlinePos != -1) {
                                actualStart = sliceStart + newlinePos + 1L
                            } else {
                                var skip = 0
                                if (encLower == "utf-8") {
                                    while (relReqStart + skip < bytesRead && (buffer[relReqStart + skip].toInt() and 0xC0) == 0x80) {
                                        skip++
                                    }
                                } else if (encLower.contains("kr") || encLower.contains("949")) {
                                    var krCount = 0
                                    for (j in 0 until relReqStart) {
                                        if ((buffer[j].toInt() and 0xFF) > 0x7F) krCount++
                                        else krCount = 0
                                    }
                                    if (krCount % 2 != 0) skip = 1
                                }
                                actualStart = reqOffset + skip
                            }
                        }
                    }
                }

                // 2) 종료 오프셋 라인 및 멀티바이트/UTF-16 경계 정렬
                val relActStart = (actualStart - sliceStart).toInt().coerceIn(0, bytesRead)
                val targetEndIdx = relActStart + length
                var relActEnd: Int

                if (bytesRead <= targetEndIdx) {
                    relActEnd = if (isUtf16) bytesRead - (bytesRead % 2) else bytesRead
                } else {
                    if (isUtf16Le) {
                        var endNewlinePos = -1
                        var idx = targetEndIdx - (targetEndIdx % 2)
                        while (idx + 1 < bytesRead) {
                            if (buffer[idx] == 10.toByte() && buffer[idx + 1] == 0.toByte()) {
                                endNewlinePos = idx
                                break
                            }
                            idx += 2
                        }
                        if (endNewlinePos != -1) {
                            relActEnd = endNewlinePos + 2
                        } else {
                            relActEnd = targetEndIdx - (targetEndIdx % 2)
                            if (relActEnd >= 2 && ((buffer[relActEnd - 1].toInt() and 0xFC) == 0xD8)) {
                                if (relActEnd + 2 <= bytesRead) relActEnd += 2 else relActEnd -= 2
                            }
                        }
                    } else if (isUtf16Be) {
                        var endNewlinePos = -1
                        var idx = targetEndIdx - (targetEndIdx % 2)
                        while (idx + 1 < bytesRead) {
                            if (buffer[idx] == 0.toByte() && buffer[idx + 1] == 10.toByte()) {
                                endNewlinePos = idx
                                break
                            }
                            idx += 2
                        }
                        if (endNewlinePos != -1) {
                            relActEnd = endNewlinePos + 2
                        } else {
                            relActEnd = targetEndIdx - (targetEndIdx % 2)
                            if (relActEnd >= 2 && ((buffer[relActEnd - 2].toInt() and 0xFC) == 0xD8)) {
                                if (relActEnd + 2 <= bytesRead) relActEnd += 2 else relActEnd -= 2
                            }
                        }
                    } else {
                        var endNewlinePos = -1
                        for (idx in targetEndIdx until bytesRead) {
                            if (buffer[idx] == 10.toByte()) {
                                endNewlinePos = idx
                                break
                            }
                        }
                        relActEnd = if (endNewlinePos != -1) endNewlinePos + 1 else targetEndIdx
                    }
                }

                if (relActEnd < relActStart) relActEnd = relActStart
                val actualBytes = buffer.copyOfRange(relActStart, relActEnd)
                val base64Str = Base64.encodeToString(actualBytes, Base64.NO_WRAP)
                
                val response = JSONObject()
                response.put("base64", base64Str)
                response.put("start", sliceStart + relActStart)
                response.put("end", sliceStart + relActEnd)
                if (isEpub && actualPath.startsWith("/")) {
                    try {
                        response.put("totalSize", File(actualPath).length())
                    } catch (e: Exception) {}
                }
                response.toString()
            }
        } catch (e: Exception) {
            JSONObject().put("error", e.message ?: "Unknown reading error").toString()
        }
    }

    @JavascriptInterface
    fun saveLastFile(uriStr: String, offset: Long, encoding: String) {
        val sharedPref = activity.getSharedPreferences("viewer_prefs", Context.MODE_PRIVATE)
        with (sharedPref.edit()) {
            if (uriStr.isEmpty()) {
                remove("last_uri")
                remove("last_offset")
                remove("last_encoding")
                remove("last_time")
            } else {
                putString("last_uri", uriStr)
                putLong("last_offset", offset)
                putString("last_encoding", encoding)
                putLong("last_time", System.currentTimeMillis())
            }
            apply()
        }
    }

    @JavascriptInterface
    fun getLastFile(): String {
        val sharedPref = activity.getSharedPreferences("viewer_prefs", Context.MODE_PRIVATE)
        val uri = sharedPref.getString("last_uri", null)
        if (uri.isNullOrEmpty()) return "{}"
        
        val response = JSONObject()
        response.put("uri", uri)
        response.put("offset", sharedPref.getLong("last_offset", 0L))
        response.put("encoding", sharedPref.getString("last_encoding", "utf-8"))
        response.put("name", getFileName(uri))
        response.put("size", getFileSize(uri))
        return response.toString()
    }

    @JavascriptInterface
    fun searchFile(uriStr: String, query: String, caseSensitive: Boolean, encoding: String) {
        activity.startAndroidSearch(uriStr, query, caseSensitive, encoding)
    }

    /* ---------- 내장 탐색기 / 서재 지원 ---------- */

    /* ---------- 목차 / 글꼴 ---------- */

    @JavascriptInterface
    fun scanToc(uriStr: String, encoding: String, pattern: String) = activity.startTocScan(uriStr, encoding, pattern)

    @JavascriptInterface
    fun importFont() = activity.runOnUiThread { activity.launchFontPicker() }

    @JavascriptInterface
    fun listFonts(): String {
        val arr = org.json.JSONArray()
        activity.fontsDir().listFiles()?.sortedBy { it.name.lowercase() }?.forEach { f ->
            arr.put(JSONObject().put("name", f.name).put("url", "file://" + f.absolutePath))
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun deleteFont(name: String): Boolean {
        return try {
            val f = File(activity.fontsDir(), name)
            f.canonicalPath.startsWith(activity.fontsDir().canonicalPath) && f.delete()
        } catch (e: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun hasStoragePermission(): Boolean = activity.hasStoragePermission()

    @JavascriptInterface
    fun getStorageRoots(): String {
        val arr = org.json.JSONArray()
        activity.storageRoots().forEachIndexed { i, (name, file) ->
            arr.put(JSONObject().put("name", name).put("path", file.absolutePath).put("type", if (i == 0) "internal" else "sd"))
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun startLibraryScan() = activity.startLibraryScan()

    @JavascriptInterface
    fun cancelLibraryScan() = activity.cancelLibraryScan()

    @JavascriptInterface
    fun getLibraryIndex(): String = activity.readLibraryIndex()

    @JavascriptInterface
    fun detectEncoding(uriStr: String): String = activity.detectFileEncoding(uriStr)

    @JavascriptInterface
    fun fileExists(path: String): Boolean {
        return try {
            val f = activity.resolveLocalFileFromUri(path)
            if (f != null) f.exists() else true
        } catch (e: Exception) {
            true
        }
    }

    @JavascriptInterface
    fun setVolumeKeyPaging(enabled: Boolean) {
        activity.volumeKeyPagingEnabled = enabled
    }

    @JavascriptInterface
    fun setKeepScreenOn(enabled: Boolean) {
        activity.setKeepScreenOnFlag(enabled)
    }

    @JavascriptInterface
    fun listDirectory(dirPathStr: String?): String {
        val result = JSONObject()
        val itemsArray = org.json.JSONArray()
        
        try {
            var targetDir: File
            if (dirPathStr.isNullOrEmpty()) {
                val downloadDir = File("/storage/emulated/0/Download")
                targetDir = if (downloadDir.exists() && downloadDir.isDirectory) {
                    downloadDir
                } else {
                    activity.getExternalFilesDir(null) ?: activity.filesDir
                }
            } else {
                targetDir = File(dirPathStr)
            }

            if (!targetDir.exists() || !targetDir.isDirectory) {
                result.put("error", "Directory does not exist")
                return result.toString()
            }

            val absPath = targetDir.absolutePath
            val parentPath = targetDir.parent ?: ""
            
            result.put("current_path", absPath)
            result.put("parent_path", if (parentPath.isNotEmpty()) parentPath else null)

            val files = targetDir.listFiles()
            val supportedExts = listOf(".txt", ".epub", ".zip")

            val needPerm = !activity.hasStoragePermission()
            result.put("need_permission", needPerm)

            files?.forEach { file ->
                try {
                    if (file.name.startsWith(".")) return@forEach
                    
                    val isDir = file.isDirectory
                    if (!isDir) {
                        val lowerName = file.name.lowercase()
                        if (supportedExts.none { lowerName.endsWith(it) }) {
                            return@forEach
                        }
                    }

                    val itemObj = JSONObject()
                    itemObj.put("name", file.name)
                    itemObj.put("is_dir", isDir)
                    itemObj.put("size", if (isDir) 0L else file.length())
                    itemObj.put("mtime", file.lastModified())
                    itemsArray.put(itemObj)
                } catch (e: Exception) {
                    // ignore
                }
            }

            val sortedList = mutableListOf<JSONObject>()
            for (i in 0 until itemsArray.length()) {
                sortedList.add(itemsArray.getJSONObject(i))
            }
            sortedList.sortWith(Comparator { a, b ->
                val aIsDir = a.getBoolean("is_dir")
                val bIsDir = b.getBoolean("is_dir")
                if (aIsDir != bIsDir) {
                    if (aIsDir) -1 else 1
                } else {
                    a.getString("name").lowercase().compareTo(b.getString("name").lowercase())
                }
            })

            val finalArray = org.json.JSONArray()
            sortedList.forEach { finalArray.put(it) }

            result.put("items", finalArray)
            
            val quickLinks = org.json.JSONArray()
            activity.storageRoots().forEach { (rootName, rootFile) ->
                quickLinks.put(JSONObject().put("name", rootName).put("path", rootFile.absolutePath))
            }
            val dl = File("/storage/emulated/0/Download")
            if (dl.exists()) quickLinks.put(JSONObject().put("name", "Download").put("path", dl.absolutePath))
            val doc = File("/storage/emulated/0/Documents")
            if (doc.exists()) quickLinks.put(JSONObject().put("name", "Documents").put("path", doc.absolutePath))
            val ext = activity.getExternalFilesDir(null)
            if (ext != null) {
                val extractedDir = File(ext, "Extracted")
                if (!extractedDir.exists()) extractedDir.mkdirs()
                quickLinks.put(JSONObject().put("name", "압축해제 폴더").put("path", extractedDir.absolutePath))
            }
            
            result.put("quick_links", quickLinks)

        } catch (e: Exception) {
            result.put("error", e.message ?: "Unknown error")
        }
        return result.toString()
    }

    @JavascriptInterface
    fun requestStoragePermission() {
        activity.runOnUiThread {
            try {
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    val intent = Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                        data = Uri.parse("package:${activity.packageName}")
                    }
                    activity.startActivity(intent)
                } else {
                    androidx.core.app.ActivityCompat.requestPermissions(
                        activity,
                        arrayOf(
                            android.Manifest.permission.READ_EXTERNAL_STORAGE,
                            android.Manifest.permission.WRITE_EXTERNAL_STORAGE
                        ),
                        1001
                    )
                }
            } catch (e: Exception) {
                try {
                    val intent = Intent(android.provider.Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                    activity.startActivity(intent)
                } catch (ex: Exception) {
                    ex.printStackTrace()
                }
            }
        }
    }

    @JavascriptInterface
    fun extractZipFile(pathOrUri: String): String {
        val result = JSONObject()
        var tempZipFile: File? = null
        try {
            val resolvedLocal = activity.resolveLocalFileFromUri(pathOrUri)
            val rawName = if (resolvedLocal != null) resolvedLocal.name else getFileName(pathOrUri)
            val zipBaseName = rawName.replace(Regex("\\.zip$", RegexOption.IGNORE_CASE), "").trim().ifEmpty { "extracted_zip" }

            fun isDirWritable(dir: File): Boolean {
                return try {
                    if (!dir.exists() && !dir.mkdirs()) return false
                    val testFile = File(dir, ".write_test_${System.currentTimeMillis()}")
                    if (testFile.createNewFile()) {
                        testFile.delete()
                        true
                    } else {
                        false
                    }
                } catch (e: Exception) {
                    false
                }
            }

            var targetDir: File? = null
            if (resolvedLocal != null && resolvedLocal.parentFile != null) {
                val candidate = File(resolvedLocal.parentFile, zipBaseName)
                if (isDirWritable(candidate)) {
                    targetDir = candidate
                }
            }
            if (targetDir == null) {
                val dl = File("/storage/emulated/0/Download")
                if (dl.exists()) {
                    val candidate = File(dl, zipBaseName)
                    if (isDirWritable(candidate)) {
                        targetDir = candidate
                    }
                }
            }
            if (targetDir == null) {
                val extBase = File(activity.getExternalFilesDir(null) ?: activity.filesDir, "Extracted")
                targetDir = File(extBase, zipBaseName)
                if (!targetDir.exists()) targetDir.mkdirs()
            }

            val destRoot = targetDir!!
            val extractedFiles = mutableListOf<File>()

            val sourceZipFile: File = if (resolvedLocal != null && resolvedLocal.exists() && resolvedLocal.canRead()) {
                resolvedLocal
            } else {
                val tf = File(activity.cacheDir, "temp_extract_${System.currentTimeMillis()}.zip")
                tempZipFile = tf
                val ins = activity.openUriOrFileStream(pathOrUri)
                    ?: return JSONObject().put("error", "압축 파일에 접근할 수 없습니다.").toString()
                ins.use { input ->
                    tf.outputStream().use { output ->
                        input.copyTo(output)
                    }
                }
                tf
            }

            fun extractWithZipFile(charset: Charset, strictUtf8Check: Boolean): Boolean {
                extractedFiles.clear()
                val zf = if (android.os.Build.VERSION.SDK_INT >= 24) {
                    java.util.zip.ZipFile(sourceZipFile, charset)
                } else {
                    java.util.zip.ZipFile(sourceZipFile)
                }
                zf.use { zip ->
                    if (strictUtf8Check) {
                        val checkEnum = zip.entries()
                        while (checkEnum.hasMoreElements()) {
                            val e = checkEnum.nextElement()
                            if (e.name.contains('\uFFFD')) {
                                return false
                            }
                        }
                    }

                    val entries = zip.entries()
                    while (entries.hasMoreElements()) {
                        val entry = entries.nextElement()
                        val rawEntryName = entry.name.replace('\\', '/').trim()
                        var cleanName = rawEntryName
                        while (cleanName.startsWith("/") || cleanName.startsWith(".")) {
                            if (cleanName.startsWith("/")) cleanName = cleanName.substring(1)
                            else if (cleanName.startsWith("./")) cleanName = cleanName.substring(2)
                            else if (cleanName.startsWith("../")) cleanName = cleanName.substring(3)
                            else break
                        }
                        if (cleanName.isNotEmpty() && !cleanName.contains("__MACOSX")) {
                            val outFile = File(destRoot, cleanName)
                            if (entry.isDirectory) {
                                outFile.mkdirs()
                            } else {
                                val lower = outFile.name.lowercase().trim()
                                if (lower.endsWith(".txt") || lower.endsWith(".epub") || lower.endsWith(".zip")) {
                                    outFile.parentFile?.mkdirs()
                                    zip.getInputStream(entry).use { zin ->
                                        outFile.outputStream().use { fos ->
                                            zin.copyTo(fos)
                                        }
                                    }
                                    extractedFiles.add(outFile)
                                }
                            }
                        }
                    }
                }
                return true
            }

            var extractedOk = false
            for (encName in listOf("UTF-8", "EUC-KR", "MS949", "CP949", "ISO-8859-1")) {
                try {
                    val isUtf8 = encName.equals("UTF-8", ignoreCase = true)
                    if (extractWithZipFile(Charset.forName(encName), isUtf8)) {
                        extractedOk = true
                        break
                    }
                } catch (e: Exception) {
                    continue
                }
            }

            if (!extractedOk) {
                result.put("error", "압축 파일을 해제할 수 없습니다 (인코딩 또는 파일 손상).")
                return result.toString()
            }

            // 만약 압축 해제 폴더 안에 단일 하위 폴더만 존재하고 루트에 파일이 없다면 해당 하위 폴더로 이동
            var finalExplorerDir = destRoot
            while (true) {
                val children = finalExplorerDir.listFiles()?.filter { !it.name.startsWith(".") } ?: emptyList()
                if (children.size == 1 && children[0].isDirectory) {
                    finalExplorerDir = children[0]
                } else {
                    break
                }
            }

            extractedFiles.sortBy { it.name.lowercase() }
            val filesJson = org.json.JSONArray()
            val fileItemsJson = org.json.JSONArray()
            extractedFiles.forEach { f ->
                filesJson.put(f.absolutePath)
                val itemObj = JSONObject()
                itemObj.put("name", f.name)
                itemObj.put("path", f.absolutePath)
                itemObj.put("size", f.length())
                fileItemsJson.put(itemObj)
            }

            result.put("success", true)
            result.put("zip_name", rawName)
            result.put("extracted_path", finalExplorerDir.absolutePath)
            result.put("count", extractedFiles.size)
            result.put("files", filesJson)
            result.put("file_items", fileItemsJson)
        } catch (e: Exception) {
            result.put("error", e.message ?: "압축 해제 중 오류가 발생했습니다.")
        } finally {
            try { tempZipFile?.delete() } catch (e: Exception) {}
        }
        return result.toString()
    }

    // ------------------------------------------------------------------
    // 다른 기기 책: 받은 책 저장 / 보내기용 원본 바이트 / 같은 와이파이 PC 서재
    // ------------------------------------------------------------------
    private fun receivedDir(): File {
        val base = if (activity.hasStoragePermission()) {
            File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "TextViewer")
        } else {
            File(activity.getExternalFilesDir(null) ?: activity.filesDir, "received")
        }
        if (!base.exists()) base.mkdirs()
        return base
    }

    private fun insideReceived(f: File): Boolean {
        return try {
            f.canonicalPath.startsWith(receivedDir().canonicalPath + File.separator)
        } catch (e: Exception) {
            false
        }
    }

    private fun safeFileName(name: String): String {
        val cleaned = name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").trim().trim('.')
        return if (cleaned.isEmpty()) "book.txt" else cleaned.take(180)
    }

    /** 받은 책 저장 경로. 같은 이름·같은 크기 파일이 이미 있으면 exists=true */
    @JavascriptInterface
    fun prepareReceivedFile(name: String, size: Long): String {
        return try {
            val dir = receivedDir()
            val safe = safeFileName(name)
            val dot = safe.lastIndexOf('.')
            val stem = if (dot > 0) safe.substring(0, dot) else safe
            val ext = if (dot > 0) safe.substring(dot) else ""
            var f = File(dir, safe)
            var n = 2
            while (f.exists()) {
                if (f.length() == size) {
                    return JSONObject().put("path", f.absolutePath).put("exists", true).put("dir", dir.absolutePath).toString()
                }
                f = File(dir, "$stem ($n)$ext")
                n++
            }
            JSONObject().put("path", f.absolutePath).put("exists", false).put("dir", dir.absolutePath).toString()
        } catch (e: Exception) {
            JSONObject().put("error", e.message ?: "저장 위치를 만들 수 없습니다.").toString()
        }
    }

    @JavascriptInterface
    fun writeFileBase64(path: String, b64: String, append: Boolean): Boolean {
        return try {
            val f = File(path)
            if (!insideReceived(f)) return false
            java.io.FileOutputStream(f, append).use { it.write(Base64.decode(b64, Base64.DEFAULT)) }
            true
        } catch (e: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun deleteReceivedFile(path: String): Boolean {
        return try {
            val f = File(path)
            insideReceived(f) && f.delete()
        } catch (e: Exception) {
            false
        }
    }

    /** 보내기용: 파일의 원본 바이트 일부 (최대 4MB) */
    @JavascriptInterface
    fun readBytesBase64(uriStr: String, offset: Long, length: Int): String {
        return try {
            val stream = activity.openUriOrFileStream(uriStr) ?: return ""
            stream.use { s ->
                var skipped = 0L
                while (skipped < offset) {
                    val k = s.skip(offset - skipped)
                    if (k <= 0) {
                        if (s.read() == -1) break
                        skipped += 1
                    } else {
                        skipped += k
                    }
                }
                val buf = ByteArray(length.coerceIn(0, 4 * 1024 * 1024))
                var read = 0
                while (read < buf.size) {
                    val r = s.read(buf, read, buf.size - read)
                    if (r == -1) break
                    read += r
                }
                Base64.encodeToString(buf, 0, read, Base64.NO_WRAP)
            }
        } catch (e: Exception) {
            ""
        }
    }

    /** 같은 와이파이의 PC 뷰어에 GET 요청. 결과: window.onLanResponse(id, status, body) */
    @JavascriptInterface
    fun lanRequest(id: String, url: String) {
        Thread {
            var status: Int
            var body: String
            try {
                val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                conn.connectTimeout = 4000
                conn.readTimeout = 60000
                conn.requestMethod = "GET"
                status = conn.responseCode
                val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
                body = stream.use { it.readBytes().toString(Charsets.UTF_8) }
                conn.disconnect()
            } catch (e: Exception) {
                status = 0
                body = e.message ?: "연결 실패"
            }
            activity.postJs("window.onLanResponse && window.onLanResponse(${JSONObject.quote(id)}, $status, ${JSONObject.quote(body)});")
        }.start()
    }

    /** 'PC 찾기': 같은 와이파이에 LTV? 를 뿌리고 답한 PC 목록을 window.onLanDiscover(json) 으로 */
    @JavascriptInterface
    fun lanDiscover() {
        Thread {
            val found = JSONArray()
            val seen = HashSet<String>()
            try {
                java.net.DatagramSocket().use { sock ->
                    sock.broadcast = true
                    sock.soTimeout = 300
                    val msg = "LTV?".toByteArray()
                    val targets = mutableListOf("255.255.255.255")
                    try {
                        val wm = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager
                        @Suppress("DEPRECATION")
                        val dhcp = wm.dhcpInfo
                        if (dhcp != null && dhcp.ipAddress != 0 && dhcp.netmask != 0) {
                            val bc = (dhcp.ipAddress and dhcp.netmask) or dhcp.netmask.inv()
                            targets.add("${bc and 0xff}.${(bc shr 8) and 0xff}.${(bc shr 16) and 0xff}.${(bc shr 24) and 0xff}")
                        }
                    } catch (e: Exception) {
                    }
                    val end = System.currentTimeMillis() + 1800
                    var nextSend = 0L
                    val buf = ByteArray(2048)
                    while (System.currentTimeMillis() < end) {
                        if (System.currentTimeMillis() >= nextSend) {
                            for (t in targets) {
                                try {
                                    sock.send(java.net.DatagramPacket(msg, msg.size, java.net.InetAddress.getByName(t), 47901))
                                } catch (e: Exception) {
                                }
                            }
                            nextSend = System.currentTimeMillis() + 600
                        }
                        try {
                            val pkt = java.net.DatagramPacket(buf, buf.size)
                            sock.receive(pkt)
                            val o = JSONObject(String(pkt.data, 0, pkt.length, Charsets.UTF_8))
                            val host = pkt.address?.hostAddress
                            if (o.optString("app") == "ltv" && host != null && seen.add(host)) {
                                o.put("host", host)
                                found.put(o)
                            }
                        } catch (e: java.net.SocketTimeoutException) {
                        } catch (e: Exception) {
                        }
                    }
                }
            } catch (e: Exception) {
            }
            activity.postJs("window.onLanDiscover && window.onLanDiscover(${JSONObject.quote(found.toString())});")
        }.start()
    }

    /** PC 파일을 폰의 받은 책 폴더로 통째로 받기. 결과: window.onLanDownload(id, ok, pathOrError) */
    @JavascriptInterface
    fun lanDownload(id: String, url: String, path: String) {
        Thread {
            var ok = false
            var err = ""
            val f = File(path)
            try {
                if (!insideReceived(f)) throw Exception("저장 위치가 올바르지 않습니다.")
                val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                conn.connectTimeout = 4000
                conn.readTimeout = 60000
                val code = conn.responseCode
                if (code !in 200..299) throw Exception("PC 응답 $code")
                val total = conn.contentLengthLong
                var done = 0L
                var lastPct = -1
                conn.inputStream.use { input ->
                    java.io.FileOutputStream(f).use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val r = input.read(buf)
                            if (r == -1) break
                            out.write(buf, 0, r)
                            done += r
                            if (total > 0) {
                                val pct = (done * 100 / total).toInt()
                                if (pct != lastPct && pct % 5 == 0) {
                                    lastPct = pct
                                    activity.postJs("window.onLanDownloadProgress && window.onLanDownloadProgress(${JSONObject.quote(id)}, $pct);")
                                }
                            }
                        }
                    }
                }
                conn.disconnect()
                ok = total <= 0 || done == total
                if (!ok) err = "받다가 연결이 끊겼습니다."
            } catch (e: Exception) {
                err = e.message ?: "받기 실패"
            }
            if (!ok) {
                try { f.delete() } catch (e: Exception) {}
            }
            val result = if (ok) f.absolutePath else err
            activity.postJs("window.onLanDownload && window.onLanDownload(${JSONObject.quote(id)}, $ok, ${JSONObject.quote(result)});")
        }.start()
    }
}
