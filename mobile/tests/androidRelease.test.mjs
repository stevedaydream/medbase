import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { ANDROID_VERSION, apkPath, installedVersion, isNewer, updateUrl } from '../src/lib/androidRelease.ts'

const file = path => new URL(`../${path}`, import.meta.url)

test('the advertised Android version, manifest, native build and APK agree', () => {
  assert.equal(JSON.parse(readFileSync(file('public/downloads/android.json'), 'utf8')).version, ANDROID_VERSION)
  assert.match(readFileSync(file('native/android/app/build.gradle'), 'utf8'), new RegExp(`versionName = "${ANDROID_VERSION.replaceAll('.', '\\.')}"`))
  assert.ok(existsSync(file(`public${apkPath(ANDROID_VERSION)}`)))
})

test('versions compare numerically and apps without a version count as old', () => {
  assert.equal(isNewer('1.0.10', '1.0.9'), true)
  assert.equal(isNewer('1.0.3', '1.0.3'), false)
  assert.equal(isNewer('1.0.3', '1.1'), false)
  assert.equal(isNewer('1.0.3', ''), true)
})

test('the installed version comes from the user agent and old apps download outside the site', () => {
  assert.equal(installedVersion('Mozilla/5.0 (Linux; Android 16) Chrome/140 MedBaseAndroid/1.0.3'), '1.0.3')
  assert.equal(installedVersion('Mozilla/5.0 (Linux; Android 16) Chrome/140'), '')
  assert.equal(updateUrl('1.0.4', '1.0.3'), '/downloads/MedBase-Android-1.0.4.apk')
  assert.match(updateUrl('1.0.4', ''), /^https:\/\/github\.com\/.*MedBase-Android-1\.0\.4\.apk$/)
})
