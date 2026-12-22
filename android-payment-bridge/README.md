# Mesina Payment Bridge Android companion

This Android companion forwards only selected GCash/Maya payment notifications that contain a visible payment message beginning with `mfp` (case-insensitive). It is intended for the owner's Samsung phone and a private HTTPS route to the CRM, preferably over NetBird.

## Credentials

The CRM Admin creates a device entry in **Expenses → Mesina Payment Bridge → Samsung device registration**. The registration generates a unique device password (at least 32 characters) and shows it once. This is not a CRM login password, not the CRM session cookie, and not the server `JWT_SECRET`. The Android app stores it in Android EncryptedSharedPreferences and sends it only in the `X-Mesina-Device-Password` request header. The CRM stores only a SHA-256 hash. Revoke and re-register a device if the password is lost or exposed.

## Build

Open this `android-payment-bridge/` folder in Android Studio (current stable version with Android Gradle Plugin 8.7.3 support). Allow Gradle sync, then choose **Build → Build Bundle(s) / APK(s) → Build APK(s)**. The debug APK is created under `app/build/outputs/apk/debug/`. Android 8.0 (API 26) or newer is required.

## Required configuration

- Private CRM HTTPS base URL reachable from the phone.
- Numeric Device ID and one-time device password from the CRM Admin screen.
- Actual installed package IDs of GCash and Maya on the phone.
- Android Notification Access enabled for Mesina Payment Bridge.

Do not use a public Cloudflare route for the bridge. Do not configure wallet credentials or OTPs. The app cannot initiate payments or access wallet inbox/history.
