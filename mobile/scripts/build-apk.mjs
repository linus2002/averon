// Local build of the test APK: web assets -> Capacitor sync -> Gradle assembleRelease ->
// dist/averon-test.apk (+ SHA-256). Same steps as .github/workflows/android-test-build.yml.
//   AVERON_SERVER_URL   default server inside the app (default http://192.168.1.10:4300)
//   JAVA_HOME / ANDROID_HOME   found automatically on Windows when Android Studio is installed
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const env = { ...process.env };
if (!env.JAVA_HOME && win) {
  const jbr = 'C:/Program Files/Android/Android Studio/jbr';
  if (existsSync(jbr)) env.JAVA_HOME = jbr;
}
if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) {
  const sdk = win ? join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Android', 'Sdk') : join(homedir(), 'Android', 'Sdk');
  if (existsSync(sdk)) env.ANDROID_HOME = sdk;
}
if (!env.JAVA_HOME) console.warn('JAVA_HOME is not set: Gradle needs JDK 21 (Android Studio ships one in its jbr folder).');
if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) console.warn('ANDROID_HOME is not set: point it at your Android SDK.');

const run = (cmd, args, cwd = root) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  // .cmd / .bat launchers (npx, gradlew.bat) need a shell on Windows; node itself does not.
  if (win && cmd !== process.execPath) execSync([cmd, ...args].join(' '), { cwd, env, stdio: 'inherit' });
  else execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });
};
run(process.execPath, [join(root, 'scripts', 'prepare-web.mjs')]);
run('npx', ['cap', 'sync', 'android']);
run(win ? '.\\gradlew.bat' : './gradlew', ['assembleRelease', '--no-daemon', '--stacktrace'], join(root, 'android'));

const apk = join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!existsSync(apk)) { console.error('No APK at ' + apk); process.exit(1); }
mkdirSync(join(root, 'dist'), { recursive: true });
const out = join(root, 'dist', 'averon-test.apk');
copyFileSync(apk, out);
const sha = createHash('sha256').update(readFileSync(out)).digest('hex');
console.log(`\nAPK: ${out}\nSize: ${statSync(out).size} bytes\nSHA-256: ${sha}`);
