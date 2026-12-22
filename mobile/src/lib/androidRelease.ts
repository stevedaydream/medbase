/** 目前提供下載的 Android 版本；發布時和 public/downloads/android.json、build.gradle 一起改（測試會擋不一致） */
export const ANDROID_VERSION = '1.0.3'

export const apkPath = (version: string) => `/downloads/MedBase-Android-${version}.apk`

/** 1.0.3 起 App 會在 User-Agent 附上版本；更早的版本沒有 */
export const installedVersion = (userAgent: string) => /\bMedBaseAndroid\/(\d+(?:\.\d+)*)/.exec(userAgent)?.[1] ?? ''

export function isNewer(latest: string, installed: string): boolean {
  if (!installed) return true
  const a = latest.split('.').map(Number), b = installed.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff) return diff > 0
  }
  return false
}

/** 1.0.2 以前的 App 點站內下載連結沒有反應，只有站外連結會交給瀏覽器，所以改從公開的 GitHub 下載同一個檔案 */
export const updateUrl = (version: string, installed: string) =>
  installed ? apkPath(version) : `https://github.com/stevedaydream/medbase/raw/main/mobile/public${apkPath(version)}`
