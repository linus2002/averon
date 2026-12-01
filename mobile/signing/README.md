# Test signing key (public)

`averon-test.keystore` signs the **test builds only** (the APK published as the `test-build`
GitHub pre-release and local `assembleRelease` builds). Because every test build is signed with the
same key, a newer test build installs over an older one without uninstalling.

**This key is public. Test builds only — never use it for the Play Store or for real customers.**
Anyone can sign an app with it. Release builds need a private key kept in GitHub secrets (see below),
never in the repository.

| | |
|---|---|
| File | `mobile/signing/averon-test.keystore` (PKCS12) |
| Store password | `averon-test-only` |
| Key alias | `averon-test` |
| Key password | `averon-test-only` |
| Certificate | `CN=Averon Test Build (NOT FOR RELEASE), OU=Sandbox, O=Averon, C=PH` |
| SHA-256 | `25:95:9B:68:2E:CA:82:C7:A4:83:48:D0:1F:C9:D2:EB:57:06:AF:C2:4F:17:EB:5A:8F:88:D0:65:81:9B:4C:7B` |

## Using your own key instead

`mobile/android/app/build.gradle` reads these environment variables and falls back to the test key
when they are not set:

| Variable | Meaning |
|---|---|
| `AVERON_KEYSTORE` | path to the keystore file |
| `AVERON_KEYSTORE_PASSWORD` | store password |
| `AVERON_KEY_ALIAS` | key alias |
| `AVERON_KEY_PASSWORD` | key password |

The GitHub workflow (`.github/workflows/android-test-build.yml`) sets them from the repository
secrets `ANDROID_KEYSTORE_BASE64` (the keystore file, base64), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` when `ANDROID_KEYSTORE_BASE64` exists. Note that a
build signed with a different key cannot install over one signed with this test key (uninstall first).

Create a private key (keep it and its passwords out of git):

```powershell
& "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -genkeypair -keystore averon-release.keystore -storetype PKCS12 -alias averon -keyalg RSA -keysize 2048 -validity 10000
[Convert]::ToBase64String([IO.File]::ReadAllBytes("averon-release.keystore")) | Set-Clipboard
```
