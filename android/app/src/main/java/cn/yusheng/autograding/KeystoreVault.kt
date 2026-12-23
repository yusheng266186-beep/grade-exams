package cn.yusheng.autograding

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.system.Os
import android.util.Base64
import android.util.Log
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.security.SecureRandom
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object KeystoreVault {
    private const val alias = "grading-accounts"
    private const val provider = "AndroidKeyStore"
    private const val aes = KeyProperties.KEY_ALGORITHM_AES
    private lateinit var master: File

    fun init(filesDir: File) {
        master = File(filesDir, ".vault-master.key")
    }

    // Only fixed codes cross the bridge. Vendor exceptions may contain private data.
    fun reason(e: Exception) = when (e) {
        is KeyPermanentlyInvalidatedException, is UnrecoverableKeyException -> "VAULT_KEY"
        is AEADBadTagException, is IllegalArgumentException -> "VAULT_INVALID"
        is IOException, is android.system.ErrnoException -> "VAULT_IO"
        else -> "VAULT_CRYPTO"
    }

    private fun keyStore() = KeyStore.getInstance(provider).apply { load(null) }

    private fun encryptWithKeyStore(text: String): String {
        val store = keyStore()
        try {
            val key = store.getKey(alias, null) as? SecretKey
            if (key != null) return seal(key, text)
        } catch (e: Exception) {
            // Never delete an existing key for a transient provider failure.
            if (e !is UnrecoverableKeyException && e !is KeyPermanentlyInvalidatedException) throw e
            Log.w("KeystoreVault", reason(e))
            store.deleteEntry(alias)
        }
        fun generate(bits: Int): String {
            val generator = KeyGenerator.getInstance(aes, provider)
            generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(bits).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generator.generateKey()
            return seal(store.getKey(alias, null) as SecretKey, text)
        }
        return try {
            generate(256)
        } catch (e: Exception) {
            Log.w("KeystoreVault", "AES-256 " + reason(e))
            generate(128)
        }
    }

    private fun fileKey(create: Boolean): SecretKey {
        if (create && !master.exists()) {
            val tmp = File.createTempFile(".vault-", ".tmp", master.parentFile)
            try {
                Os.chmod(tmp.absolutePath, 0b110_000_000) // 0600
                tmp.outputStream().use {
                    it.write(ByteArray(32).also(SecureRandom()::nextBytes))
                    it.fd.sync()
                }
                Os.rename(tmp.absolutePath, master.absolutePath)
            } finally {
                tmp.delete()
            }
        }
        val bytes = master.readBytes()
        require(bytes.size == 32)
        return SecretKeySpec(bytes, aes)
    }

    private fun seal(key: SecretKey, text: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        check(cipher.iv.size == 12)
        val encoded = Base64.encodeToString(cipher.iv + cipher.doFinal(text.toByteArray()), Base64.NO_WRAP)
        // Some providers generate a key successfully but cannot use it for both operations.
        check(unseal(key, encoded) == text)
        return encoded
    }

    private fun unseal(key: SecretKey, encoded: String): String {
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        require(bytes.size >= 12 + 16)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
        return String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
    }

    @Synchronized
    fun available(): Boolean = try {
        encrypt("probe")
        true
    } catch (e: Exception) {
        Log.w("KeystoreVault", reason(e))
        false
    }

    @Synchronized
    fun encrypt(text: String): String = try {
        "ks1:" + encryptWithKeyStore(text)
    } catch (e: Exception) {
        Log.w("KeystoreVault", "AndroidKeyStore " + reason(e))
        "fs1:" + seal(fileKey(create = true), text)
    }

    @Synchronized
    fun decrypt(encoded: String): String {
        if (encoded.startsWith("fs1:")) return unseal(fileKey(create = false), encoded.removePrefix("fs1:"))
        // Legacy accounts contain just the Base64 payload. Reads never replace a key.
        val key = keyStore().getKey(alias, null) as? SecretKey ?: throw UnrecoverableKeyException()
        return unseal(key, encoded.removePrefix("ks1:"))
    }
}
