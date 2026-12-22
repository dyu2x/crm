# Mesina Payment Bridge — GCash and Maya notification setup

## What this integration does

Mesina Payment Bridge uses Android's notification-listener permission on the owner's Samsung phone. It does **not** use a GCash/Maya Business API, paid wallet plan, wallet login, PIN, password, OTP, accessibility scraping, or payment initiation. It forwards only a supported visible notification from the exact GCash/Maya package IDs configured on the phone, and only when the exposed payment message begins with `mfp` (case-insensitive) and a PHP/₱ amount is visible.

A received notification is saved as **Pending Verification**. It does not affect petty cash or create a completed deposit until an authorized CRM user manually confirms it against the wallet owner's actual GCash/Maya activity.

## 1. Secure the CRM server

The installer generates `JWT_SECRET` and `POSTGRES_PASSWORD` and stores them in the server-side `.env` file. You can also generate the CRM signing secret yourself:

```bash
openssl rand -hex 32
```

Set the result as `JWT_SECRET` in `.env`. Keep this secret on the CRM server only. It is not a phone password and must never be copied to the browser, Samsung phone, chat, or source control. Restart the application after changing it. Rotating it invalidates existing CRM browser sessions and requires users to sign in again.

The CRM browser authenticates with a server-issued HttpOnly `crm_session` cookie. No `mesina_crm_token` in localStorage is required. The Samsung phone uses a separate per-device password described below.

## 2. Configure GCash and Maya so payments can be matched

For each incoming GCash or Maya payment, ask the sender to put the CRM matching note in the wallet's message/note field, beginning with `mfp`. Examples:

- `mfp INV-2026-001`
- `MFP ORDER 23051`
- `mFp FARM-ACCT-019`

The prefix match is case-insensitive, but it must be at the start of the message after leading whitespace. A message with `mfp` only in the middle or at the end is ignored. Do not put the prefix only in a separate CRM note—the wallet notification must visibly expose it in the payment notification.

The bridge parser also requires a visible amount formatted as `PHP 1,250.00` or `₱1,250.00`. A reference ID is forwarded only if the notification exposes one. The Android app ignores unrelated notifications and unsupported layouts. It does not try to read the GCash/Maya private inbox or transaction history.

## 3. Register a Samsung device in the CRM

1. Sign in to Mesina Farms CRM as an **Admin** or **Super Admin**.
2. Switch to **Expenses** and open **Mesina Payment Bridge**.
3. Under **Samsung device registration**, enter a recognizable device name, for example `Samsung Note 20 – Owner Payment Gateway`.
4. Press **Generate secure password**. The generated password is 32 random bytes encoded for use as a credential. You can alternatively generate one on a trusted workstation with `openssl rand -base64 32` and paste it into the field.
5. Press **Register device**.
6. Copy the displayed **Device ID** and **Device password** immediately. The password is displayed once. The CRM stores only its SHA-256 hash and cannot show it again.
7. Keep the password private. Do not place it in `.env`, browser localStorage, screenshots, chat, or source control. If it is lost or exposed, revoke the device and register a replacement.

A device password is distinct from the server `JWT_SECRET`, the CRM user's password, the CRM session cookie, and any wallet credentials.

## 4. Build and install the Android companion

1. On a trusted workstation, install Android Studio and open the `android-payment-bridge/` folder from this package.
2. Allow Gradle sync, then choose **Build → Build Bundle(s) / APK(s) → Build APK(s)**. The debug APK is normally created at `app/build/outputs/apk/debug/app-debug.apk`.
3. Transfer the APK to the Samsung phone using a trusted method and install it. Android 8.0 / API 26 or newer is required.
4. Install and connect NetBird on the phone. Ensure the phone peer can reach only the CRM API address and port. The bridge endpoint should not be exposed through a public Cloudflare Tunnel or public reverse-proxy route.
5. Open **Mesina Payment Bridge** on the phone and enter:
   - CRM base URL: the **private NetBird-reachable HTTPS** CRM URL, without `/api` at the end;
   - Device ID: the numeric ID from the CRM registration screen;
   - Samsung device password: the one-time password copied from CRM;
   - GCash package ID and Maya package ID: the exact Android package IDs installed on this phone.
6. Press **Save configuration**. The phone stores the device password using Android EncryptedSharedPreferences; it is masked in the app configuration screen.
7. Tap **Enable notification access**, then enable Mesina Payment Bridge under Android Settings → Apps / Special app access → Notification access (wording varies by Samsung One UI version).
8. In Samsung Settings → Apps → Mesina Payment Bridge → Battery, allow background activity or set battery usage to **Unrestricted**, where available. Keep NetBird connected.

### Find the exact GCash and Maya package IDs

Do not guess or copy package names from another phone; app package IDs can vary by app distribution. With USB debugging enabled and the phone connected to a trusted workstation, run:

```bash
adb shell pm list packages | grep -Ei 'gcash|maya|paymaya'
```

On Windows Command Prompt, use:

```bat
adb shell pm list packages | findstr /i "gcash maya paymaya"
```

Verify each result by opening the corresponding app on the phone and observing which package is installed. Paste the full value after `package:` into the corresponding field. Do not add spaces.

## 5. Validate one provider at a time

1. Confirm NetBird shows the Samsung peer as connected.
2. Confirm both package IDs are correct and Android Notification Access is enabled.
3. Make a low-value, legitimate test payment and put a unique message beginning with `mfp`, such as `mfp TEST-2026-001`, in the wallet payment note/message field.
4. Check that the Samsung phone actually displays the payment notification and that the note and PHP amount are visible in the notification. Some wallet notifications may hide or truncate the note; the bridge will ignore those rather than infer missing data.
5. In CRM → Expenses → Mesina Payment Bridge, check for a **Pending Verification** record. Repeat separately for the other wallet.
6. Compare the notification with the wallet owner's actual transaction record. Only then use **Confirm payment**. Confirming creates a completed row in the existing **Deposit Transactions** table. Rejecting does not create a deposit.

If the note field is not exposed to Android notifications by a provider, this notification-only method cannot enforce the `mfp` rule for that notification type. Leave that provider disabled rather than weakening the message filter or attempting to scrape wallet screens.

## 6. Security and operations

- CRM Admin/Super Admin can register, list, and revoke devices. Access to review notifications is permission-controlled.
- Each Samsung device has its own high-entropy password. The CRM stores a SHA-256 hash and never returns a registered password from the list endpoint.
- The Android app stores the password in EncryptedSharedPreferences and sends it in `X-Mesina-Device-Password` over HTTPS.
- Device revocation immediately blocks new submissions from that device.
- The bridge should be restricted to the private NetBird network. Do not expose `/api/payment-bridge/*` publicly.
- The notification is not provider-signed proof of payment. Manual wallet-side verification is required before confirmation.
- Notification access is a broad Android permission. Keep it enabled only on the owner's dedicated phone, protect the device with a screen lock, and do not log or forward unrelated notification content.

## 7. Troubleshooting

**No notification appears in CRM:** Verify the Samsung package IDs, Android notification access, the phone's internet/NetBird status, the private HTTPS CRM URL, and the active Device ID/password. Check that the notification contains a visible `mfp`-prefixed message and PHP/₱ amount.

**Device authentication returns 401:** Re-enter the correct Device ID/password. The credential is shown only once; if it was lost, revoke the old device and create a new registration. Do not use the CRM browser cookie or `JWT_SECRET` as the device password.

**Notification appears but is ignored:** The notification parser is intentionally conservative. It may not support the current GCash/Maya notification layout, or the wallet may have hidden the message note. Do not change the prefix requirement without reviewing a real notification format and testing it safely.

**A pending record does not change petty cash:** This is expected. Pending notifications never post to petty cash. An authorized user must verify the incoming transaction and manually confirm it.
