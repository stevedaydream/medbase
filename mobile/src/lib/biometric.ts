import { ref } from 'vue'

/**
 * 閒置上鎖的生物辨識解鎖（Face ID／Touch ID／指紋）。
 * 用 WebAuthn 平台驗證器在本機驗證使用者；不送伺服器，和密碼解鎖一樣只是本機的鎖。
 * Android App 的 WebView 沒有 WebAuthn，改由 App 跳出系統驗證（Biometric.java），憑證 id 固定為 native。
 * 只存憑證 id（不是秘密），登出時隨 mb_ 前綴一起清掉。
 */
const KEY = 'mb_bio'
const NATIVE_ID = 'native'

interface NativeBridge {
  postMessage(message: string): void
  addEventListener(type: 'message', listener: (event: MessageEvent<string>) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent<string>) => void): void
}
const native = (window as Window & { medbaseBiometric?: NativeBridge }).medbaseBiometric
export const hasNativeBio = !!native

function askNative(request: 'available' | 'verify'): Promise<string> {
  return new Promise(resolve => {
    const prefix = `${request}:`
    const listener = (event: MessageEvent<string>) => {
      if (!event.data.startsWith(prefix)) return
      native!.removeEventListener('message', listener)
      resolve(event.data.slice(prefix.length))
    }
    native!.addEventListener('message', listener)
    native!.postMessage(request)
  })
}

/** 取消時丟出和 WebAuthn 相同的 NotAllowedError，畫面端共用同一套處理 */
async function verifyNative(): Promise<boolean> {
  const result = await askNative('verify')
  if (result === 'cancel') throw new DOMException('已取消', 'NotAllowedError')
  return result === 'ok'
}

interface Saved { id: string; his: string }

function b64url(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
function read(): Saved | null {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') } catch { return null }
}

/** 目前帳號是否已開啟生物辨識解鎖 */
export const bioEnabled = ref(false)
export function refreshBio(his: string | undefined) {
  const s = read()
  bioEnabled.value = !!s && !!his && s.his === his
}

/** 這支手機有沒有可用的平台驗證器（Face ID／指紋） */
export async function bioAvailable(): Promise<boolean> {
  if (native) return await askNative('available') === 'true'
  try {
    return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch { return false }
}

/** 開啟：建立一把綁在這支手機的憑證（會跳出 Face ID／指紋） */
export async function enableBio(his: string, name: string): Promise<void> {
  if (native) {
    if (!await verifyNative()) throw new Error('生物辨識未通過')
    localStorage.setItem(KEY, JSON.stringify({ id: NATIVE_ID, his } satisfies Saved))
    bioEnabled.value = true
    return
  }
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'MedBase', id: location.hostname },
      user: { id: new TextEncoder().encode(`medbase:${his}`), name: his, displayName: name || his },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60_000,
      attestation: 'none',
    },
  }) as PublicKeyCredential | null
  if (!cred) throw new Error('未建立')
  localStorage.setItem(KEY, JSON.stringify({ id: b64url(cred.rawId), his } satisfies Saved))
  bioEnabled.value = true
}

export function disableBio() {
  localStorage.removeItem(KEY)
  bioEnabled.value = false
}

/** 用生物辨識驗證；成功（且驗證器確認有驗到本人）回 true */
export async function verifyBio(his: string): Promise<boolean> {
  const s = read()
  if (!s || s.his !== his) return false
  if (native) return s.id === NATIVE_ID && verifyNative()
  const a = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: fromB64url(s.id), transports: ['internal'] }],
      userVerification: 'required',
      timeout: 60_000,
    },
  }) as PublicKeyCredential | null
  if (!a) return false
  const data = new Uint8Array((a.response as AuthenticatorAssertionResponse).authenticatorData)
  // flags 在第 33 個位元組：bit0 = 使用者在場，bit2 = 已驗證使用者（生物辨識／裝置密碼）
  return data.length > 32 && (data[32] & 0x05) === 0x05
}
