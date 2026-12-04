/**
 * The Content Security Policy of both renderer pages. Production stays `script-src 'self'`;
 * the single exception is the hash of the inline script Vite's React plugin injects in
 * development, recomputed here from the installed plugin so an upgrade that changes its
 * text fails this test instead of silently blanking the dev windows.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { describe, expect, it } from 'vitest'

const PAGES: readonly string[] = [
  '../../src/renderer/overlay/index.html',
  '../../src/renderer/settings/index.html',
]

/** The dev server serves the pages under base `/`, which is what the preamble is generated for. */
const DEV_PREAMBLE = react.preambleCode.replace('__BASE__', '/')
const DEV_PREAMBLE_HASH = `'sha256-${createHash('sha256').update(DEV_PREAMBLE, 'utf8').digest('base64')}'`

function policy(html: string): string {
  const match = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html)
  if (match?.[1] === undefined) throw new Error('the page declares no Content-Security-Policy meta tag')
  return match[1].replace(/&quot;/g, '"')
}

function directive(content: string, name: string): string {
  const match = new RegExp(`(?:^|;)\\s*${name}\\s+([^;]+)`).exec(content)
  if (match?.[1] === undefined) throw new Error(`the policy has no ${name} directive`)
  return match[1].trim()
}

describe('renderer Content-Security-Policy', () => {
  for (const page of PAGES) {
    const html = readFileSync(new URL(page, import.meta.url), 'utf8')

    describe(page, () => {
      it('is declared before any script and keeps production locked to its own origin', () => {
        const meta = html.indexOf('http-equiv="Content-Security-Policy"')
        const script = html.indexOf('<script')
        expect(meta).toBeGreaterThan(-1)
        expect(meta).toBeLessThan(script)
        expect(directive(policy(html), 'default-src')).toBe("'self'")
        // No wildcard, no eval, and no blanket inline scripts.
        const scriptSource = directive(policy(html), 'script-src')
        expect(scriptSource).not.toContain('*')
        expect(scriptSource).not.toContain('unsafe-eval')
        expect(scriptSource).not.toMatch(/'unsafe-inline'/)
        expect(scriptSource.split(/\s+/)).toContain("'self'")
        expect(scriptSource.split(/\s+/).length).toBe(2)
      })

      it('allows exactly the development preamble by hash', () => {
        expect(directive(policy(html), 'script-src')).toBe(`'self' ${DEV_PREAMBLE_HASH}`)
      })

      it('allows inline styles and nothing but local and data images', () => {
        expect(directive(policy(html), 'style-src')).toBe("'self' 'unsafe-inline'")
        expect(directive(policy(html), 'img-src')).toBe("'self' data:")
        expect(directive(policy(html), 'object-src')).toBe("'none'")
        expect(directive(policy(html), 'base-uri')).toBe("'none'")
      })

      it('lets the development server connect only to loopback for hot reload', () => {
        const sources = directive(policy(html), 'connect-src').split(/\s+/)
        expect(sources[0]).toBe("'self'")
        expect(sources.slice(1).every(source => /^(ws|http):\/\/(localhost|127\.0\.0\.1):\*$/.test(source))).toBe(true)
        expect(sources).toEqual(expect.arrayContaining([
          'ws://localhost:*', 'http://localhost:*', 'http://127.0.0.1:*',
        ]))
        expect(sources.some(source => source.includes('*:*') || source === '*')).toBe(false)
      })

      it('loads its entry as a module from the page itself', () => {
        const entry = /<script type="module" src="([^"]+)"><\/script>/.exec(html)?.[1]
        expect(entry).toMatch(/^\/(overlay|settings)\/src\/main\.tsx$/)
        expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>\S/)
      })
    })
  }

  it('gives both pages the same policy', () => {
    const [overlay, settings] = PAGES.map(page => policy(readFileSync(new URL(page, import.meta.url), 'utf8')))
    expect(overlay).toBe(settings)
  })

  it('is pinned to the installed React plugin, whose inline development script it must allow', () => {
    // Guard the derivation itself: a changed preamble must yield a different digest.
    expect(DEV_PREAMBLE).toContain('/@react-refresh')
    expect(DEV_PREAMBLE).toContain('injectIntoGlobalHook')
    const digest = DEV_PREAMBLE_HASH.slice("'sha256-".length, -1)
    expect(digest).toMatch(/^[A-Za-z0-9+/]{43}=$/)
    expect(createHash('sha256').update(`${DEV_PREAMBLE} `, 'utf8').digest('base64')).not.toBe(digest)
  })
})
