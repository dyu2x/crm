package farm.mesina.paymentbridge

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.work.Data
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit

class WalletNotificationListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val gcash=BridgePrefs.get(this,"gcash_package"); val maya=BridgePrefs.get(this,"maya_package")
        val provider=when {
            gcash.isNotBlank() && sbn.packageName == gcash -> "GCash"
            maya.isNotBlank() && sbn.packageName == maya -> "Maya"
            else -> return
        }
        val extras=sbn.notification.extras
        val candidates=listOfNotNull(extras.getCharSequence("android.bigText")?.toString(),extras.getCharSequence("android.text")?.toString()).filter { it.isNotBlank() }
        val parsed=candidates.asSequence().mapNotNull { NotificationParser.parse(it) }.firstOrNull() ?: return
        val data=Data.Builder().putString("provider",provider).putString("payment_message",parsed.message)
            .putString("amount",parsed.amount).putString("provider_transaction_id",parsed.reference)
            .putString("transaction_at",java.time.Instant.ofEpochMilli(sbn.postTime).toString()).build()
        val request=OneTimeWorkRequestBuilder<ForwardNotificationWorker>().setInputData(data)
            .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build()
        WorkManager.getInstance(this).enqueue(request)
    }
}

data class ParsedPayment(val message:String,val amount:String,val reference:String?)
object NotificationParser {
    // Deliberately conservative. Only the explicit message/note segment is matched.
    fun parse(body:String):ParsedPayment? {
        val note=Regex("(?im)(?:message|payment message|note|remarks?)\\s*[:：-]\\s*([^\\r\\n]+)").find(body)?.groupValues?.get(1)?.trim()
            ?: body.lineSequence().map { it.trim() }.firstOrNull { it.startsWith("mfp",true) }
            ?: return null
        if (!note.trim().startsWith("mfp",true)) return null
        val amount=Regex("(?i)(?:PHP|₱)\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)").find(body)?.groupValues?.get(1)?.replace(",","") ?: return null
        val ref=Regex("(?i)(?:reference|ref(?:erence)?(?: no\\.?| #)?)\\s*[:#-]?\\s*([A-Z0-9-]{5,})").find(body)?.groupValues?.get(1)
        return ParsedPayment(note,amount,ref)
    }
}
