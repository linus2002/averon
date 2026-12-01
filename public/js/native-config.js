// Build-time settings for the Android app. In the web app this file is never used: the app always
// talks to the server that served it (see server.js, apiBase() is '' on the web).
// mobile/scripts/prepare-web.mjs overwrites the copy bundled into the APK with the value of
// AVERON_SERVER_URL (default http://192.168.1.10:4300). Do not put secrets here.
export const DEFAULT_SERVER = '';
