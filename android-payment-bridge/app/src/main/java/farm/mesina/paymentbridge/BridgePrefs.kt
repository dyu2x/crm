package farm.mesina.paymentbridge

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

object BridgePrefs {
    private fun prefs(context: Context) = EncryptedSharedPreferences.create(
        context, "mesina_payment_bridge_secure",
        MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )
    fun get(context: Context, key: String, fallback: String = "") = prefs(context).getString(key, fallback) ?: fallback
    fun put(context: Context, values: Map<String,String>) { prefs(context).edit().apply { values.forEach { (k,v) -> putString(k,v) } }.apply() }
}
