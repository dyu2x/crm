package farm.mesina.paymentbridge

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class ForwardNotificationWorker(context:Context,params:WorkerParameters):Worker(context,params) {
    override fun doWork():Result {
        val base=BridgePrefs.get(applicationContext,"base_url"); val id=BridgePrefs.get(applicationContext,"device_id"); val devicePassword=BridgePrefs.get(applicationContext,"device_password")
        if(base.isBlank()||id.isBlank()||devicePassword.isBlank()) return Result.failure()
        val provider=inputData.getString("provider")?:return Result.failure()
        val message=inputData.getString("payment_message")?:return Result.failure()
        if(!message.trim().startsWith("mfp",true)) return Result.success()
        val amount=inputData.getString("amount")?:return Result.failure()
        val body=JSONObject().put("provider",provider).put("payment_message",message).put("amount",amount)
            .put("provider_transaction_id",inputData.getString("provider_transaction_id"))
            .put("transaction_at",inputData.getString("transaction_at") ?: java.time.Instant.now().toString()).toString().toRequestBody("application/json".toMediaType())
        return try {
            val request=Request.Builder().url("$base/api/payment-bridge/notifications").header("X-Payment-Device-Id",id)
                .header("X-Payment-Device-Password",devicePassword).post(body).build()
            OkHttpClient.Builder().callTimeout(20,TimeUnit.SECONDS).build().newCall(request).execute().use { response ->
                when { response.isSuccessful -> Result.success(); response.code in 400..499 -> Result.failure(); else -> Result.retry() }
            }
        } catch (_:Exception) { Result.retry() }
    }
}
