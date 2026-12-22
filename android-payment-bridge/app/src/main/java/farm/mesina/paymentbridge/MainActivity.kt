package farm.mesina.paymentbridge

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.text.InputType
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    private lateinit var baseUrl: EditText; private lateinit var deviceId: EditText; private lateinit var devicePassword: EditText
    private lateinit var gcashPackage: EditText; private lateinit var mayaPackage: EditText; private lateinit var status: TextView
    override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState)
        val root=LinearLayout(this).apply { orientation=LinearLayout.VERTICAL; setPadding(32,32,32,32) }
        root.addView(TextView(this).apply { text="Mesina Payment Bridge\nConfigure your private CRM connection. NetBird must be connected." })
        baseUrl=field("CRM API base URL (https://private-crm-host:port)","base_url"); root.addView(baseUrl)
        deviceId=field("Device ID from CRM", "device_id"); root.addView(deviceId)
        devicePassword=field("Samsung device password (minimum 32 characters)", "device_password").apply { inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD }; root.addView(devicePassword)
        gcashPackage=field("GCash Android package ID", "gcash_package"); root.addView(gcashPackage)
        mayaPackage=field("Maya Android package ID", "maya_package"); root.addView(mayaPackage)
        root.addView(Button(this).apply { text="Save configuration"; setOnClickListener {
            val url=baseUrl.text.toString().trim().trimEnd('/'); val id=deviceId.text.toString().trim(); val password=devicePassword.text.toString().trim()
            when {
                !url.startsWith("https://",true) -> status.text="Use the CRM's private HTTPS URL. Plain HTTP is not accepted."
                !id.matches(Regex("^[0-9]+$")) -> status.text="Enter the numeric Device ID from CRM."
                password.length < 32 -> status.text="Device password must contain at least 32 characters."
                gcashPackage.text.toString().trim().isEmpty() || mayaPackage.text.toString().trim().isEmpty() -> status.text="Enter and verify both installed GCash and Maya package IDs."
                else -> {
                    BridgePrefs.put(this@MainActivity,mapOf("base_url" to url,"device_id" to id,"device_password" to password,"gcash_package" to gcashPackage.text.toString().trim(),"maya_package" to mayaPackage.text.toString().trim()))
                    devicePassword.setText(""); status.text="Configuration saved. Device password is encrypted on this phone."
                }
            }
        } })
        root.addView(Button(this).apply { text="Enable notification access"; setOnClickListener { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) } })
        status=TextView(this).apply { text="Notification access and NetBird connectivity must be enabled." }; root.addView(status); setContentView(root)
    }
    private fun field(hintText:String,key:String)=EditText(this).apply { hint=hintText; setSingleLine(true); setText(BridgePrefs.get(this@MainActivity,key)) }
}
