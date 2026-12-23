package cn.yusheng.autograding

import org.json.JSONObject
import java.io.BufferedInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import kotlin.concurrent.thread

typealias Reply = CompletableFuture<Any?>

class NativeBridgeServer(private val dispatch: (String, JSONObject, Reply) -> Unit) {
    private val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
    val url = "http://127.0.0.1:${server.localPort}/"
    val token = UUID.randomUUID().toString()
    private val workers = Executors.newCachedThreadPool()

    init {
        thread(name = "native-bridge") {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                workers.execute { socket.use { runCatching { serve(it) } } }
            }
        }
    }

    // Read headers as ASCII and Content-Length as bytes, including for Chinese text.
    private fun BufferedInputStream.line() = buildString {
        while (length < 8192) {
            val c = this@line.read()
            require(c >= 0)
            if (c == 10) return@buildString
            if (c != 13) append(c.toChar())
        }
        error("Header too long")
    }

    private fun serve(socket: Socket) {
        socket.soTimeout = 10000
        val input = BufferedInputStream(socket.getInputStream())
        val post = input.line().startsWith("POST / ")
        val headers = generateSequence { input.line().ifEmpty { null } }
            .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
        val allowed = post && headers["x-bridge-token"] == token
        val response = JSONObject()
        var vault = false
        try {
            require(allowed) { "Unauthorized" }
            val bytes = ByteArray(headers.getValue("content-length").toInt())
            java.io.DataInputStream(input).readFully(bytes)
            val request = JSONObject(String(bytes, Charsets.UTF_8))
            val body = request.getJSONObject("body")
            val op = request.getString("op")
            vault = op.startsWith("vault.")
            val value = when (op) {
                "vault.available" -> KeystoreVault.available()
                "vault.encrypt" -> KeystoreVault.encrypt(body.getString("text"))
                "vault.decrypt" -> KeystoreVault.decrypt(body.getString("cipher"))
                else -> Reply().also { dispatch(op, body, it) }.get()
            }
            response.put("value", value ?: JSONObject.NULL)
        } catch (e: Exception) {
            response.put("error", if (vault) KeystoreVault.reason(e) else e.cause?.message ?: e.message ?: "本机请求失败")
        }
        val data = response.toString().toByteArray()
        val status = if (allowed) "200 OK" else "401 Unauthorized"
        socket.getOutputStream().apply {
            write("HTTP/1.1 $status\r\nContent-Type: application/json\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(data)
            flush()
        }
    }

    fun close() {
        server.close()
        workers.shutdownNow()
    }
}
