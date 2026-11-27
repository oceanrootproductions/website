// Private previews: unreleased work shown to partners at /preview, behind an access code.
//
// This site's repository is public, so nothing about a preview lives here: not its files, not even its name. They sit in
// the R2 bucket (cloudflare/web-assets), in a folder whose name is worked out from the access code. The page works out
// the same name from what the visitor types and asks the file server for that folder's manifest: there or not there.
// The server lists nothing, so without the code there is no address to ask for.
// Published with cloudflare/web-assets/publish-preview.mjs, which shares previewKey.json with this file.
import type { WebGame } from './games'
import keyParams from './previewKey.json'

/** The R2 file server. `VITE_PREVIEW_BASE=http://localhost:8787 npm run dev` points at `wrangler dev` instead. */
export const PREVIEW_BASE: string = (
  (import.meta.env.VITE_PREVIEW_BASE as string | undefined) ??
  'https://oceanroot-web-assets.oceanrootproductions.workers.dev'
).replace(/\/+$/, '')

export type PreviewGame = WebGame & {
  /** URL of the web build's index.html. */
  build: string
  trailer?: string
}

export type Preview = {
  title: string
  note?: string
  games: PreviewGame[]
}

/** The folder an access code opens. Slow on purpose (a quarter of a million rounds), so guessing codes is slow too. */
export async function previewKey(code: string): Promise<string> {
  const text = new TextEncoder()
  const material = await crypto.subtle.importKey('raw', text.encode(code.trim()), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: text.encode(keyParams.salt), iterations: keyParams.iterations },
    material,
    keyParams.bytes * 8,
  )
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** What a key opens, or null when nothing is published under it (a wrong code). Throws when the server can't be reached. */
export async function loadPreview(key: string): Promise<Preview | null> {
  if (!/^[0-9a-f]{16,}$/.test(key)) return null
  const root = `${PREVIEW_BASE}/previews/${key}/`
  const res = await fetch(`${root}manifest.json`, { cache: 'no-cache' })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`the preview server answered ${res.status}`)
  const manifest = (await res.json()) as Preview
  if (!manifest || !Array.isArray(manifest.games)) throw new Error('the preview is not in a form this page reads')
  const at = (path: string) => new URL(path, root).href
  return {
    title: manifest.title,
    note: manifest.note,
    games: manifest.games.map((game) => ({
      ...game,
      cover: at(game.cover),
      build: at(game.build),
      trailer: game.trailer ? at(game.trailer) : undefined,
    })),
  }
}
