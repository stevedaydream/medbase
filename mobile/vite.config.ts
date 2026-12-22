import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// 桌機與手機共用的純邏輯放在 ../src/shared（ADR-013）。
// Vercel 只安裝 mobile/ 的套件，共用檔案裡 import 的套件一律指到 mobile/node_modules，
// 否則會往上找 ../node_modules，部署時不存在。
const SHARED_DEPS = ['fflate', 'pizzip', 'docxtemplater', 'markdown-it', 'markdown-it-footnote', 'katex']

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

// 只收集這個版本產生的靜態檔案。主題另外由試衣間或已選用的裝置要求快取。
function offlineAssets(): import('vite').Plugin {
  return {
    name: 'mobile-offline-assets',
    apply: 'build',
    writeBundle(options, bundle) {
      const base = new Set<string>()
      const cat = new Set<string>()
      function collect(file: string, files: Set<string>) {
        const chunk = bundle[file]
        if (!chunk || files.has('/'+file)) return
        files.add('/'+file)
        if (chunk.type !== 'chunk') return
        for (const ref of chunk.imports) collect(ref, files)
        for (const ref of chunk.viteMetadata?.importedCss ?? []) files.add('/'+ref)
        for (const ref of chunk.viteMetadata?.importedAssets ?? []) files.add('/'+ref)
      }
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk') {
          if (chunk.isEntry || ['HomeView','SettingsView','LoginView','MoreView'].includes(chunk.name)) collect(chunk.fileName, base)
          if (chunk.facadeModuleId?.endsWith('/themes/cat/pack.ts')) collect(chunk.fileName, cat)
        }
        if (chunk.type === 'asset' && chunk.originalFileNames.some(name => name.includes('themes/cat/'))) cat.add('/'+chunk.fileName)
      }
      for (const ref of base) if (!ref.endsWith('.png')) cat.delete(ref)
      if (![...cat].some(f => f.endsWith('.js'))) this.error('缺少喵咪主題包')
      const bytes = [...cat].reduce((n, ref) => {
        const file = bundle[ref.slice(1)]
        return n + Buffer.byteLength(file.type === 'chunk' ? file.code : file.source)
      }, 0)
      if (bytes > 150 * 1024) this.error('喵咪主題超過 150 KB')
      const source = readFileSync(here('./public/sw.js'), 'utf8')
        .replace('/* APP_FILES */', [...base].map(f => JSON.stringify(f)).join(','))
        .replace('/* CAT_FILES */', [...cat].map(f => JSON.stringify(f)).join(','))
      writeFileSync(resolve(options.dir!, 'sw.js'), source)
    },
  }
}

export default defineConfig({
  plugins: [vue(), tailwindcss(), offlineAssets()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  resolve: {
    alias: [
      { find: '@shared', replacement: here('../src/shared') },
      ...SHARED_DEPS.map(dep => ({ find: new RegExp(`^${dep}$`), replacement: here(`./node_modules/${dep}`) })),
    ],
    dedupe: ['vue'],
  },
  server: {
    watch: { ignored: ['**/native/**'] },
    // 本機開發：/api 由 `vercel dev` 提供；只跑 `npm run dev` 時轉給它
    proxy: { '/api': 'http://localhost:3000' },
  },
})
