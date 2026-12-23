import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

const REQUEST_TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 3
// Sites occasionally drop a connection that succeeds moments later.
const CONNECTION_RETRY_DELAYS_MS = [250, 1_000]
const MAX_REMOTE_URL_CHARS = 2_048
const MAX_HTML_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const REMOTE_FETCH_USER_AGENT = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)'

const redirectStatuses = new Set([301, 302, 303, 307, 308])
const imageContentTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
const htmlContentTypes = new Set(['text/html', 'application/xhtml+xml'])

export class SafeFetchError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SafeFetchError'
  }
}

function ipv4ToNumber(address: string): number | null {
  const parts = address.split('.')
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return null
  const octets = parts.map(Number)
  if (octets.some((octet) => octet < 0 || octet > 255)) return null
  return ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3]
}

function isForbiddenIpv4(address: string): boolean {
  const value = ipv4ToNumber(address)
  if (value === null) return true
  const ranges: Array<[string, string]> = [
    ['0.0.0.0', '0.255.255.255'],
    ['10.0.0.0', '10.255.255.255'],
    ['100.64.0.0', '100.127.255.255'],
    ['127.0.0.0', '127.255.255.255'],
    ['169.254.0.0', '169.254.255.255'],
    ['172.16.0.0', '172.31.255.255'],
    ['192.0.0.0', '192.0.0.255'],
    ['192.0.2.0', '192.0.2.255'],
    ['192.88.99.0', '192.88.99.255'],
    ['192.168.0.0', '192.168.255.255'],
    ['198.18.0.0', '198.19.255.255'],
    ['198.51.100.0', '198.51.100.255'],
    ['203.0.113.0', '203.0.113.255'],
    ['224.0.0.0', '255.255.255.255'],
  ]
  return ranges.some(([start, end]) => value >= ipv4ToNumber(start)! && value <= ipv4ToNumber(end)!)
}

function ipv6ToGroups(address: string): number[] | null {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, '')
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':')
    const ipv4 = ipv4ToNumber(normalized.slice(lastColon + 1))
    if (ipv4 === null) return null
    const high = ((ipv4 >>> 16) & 0xffff).toString(16)
    const low = (ipv4 & 0xffff).toString(16)
    return ipv6ToGroups(`${normalized.slice(0, lastColon)}:${high}:${low}`)
  }

  const halves = normalized.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : []
  const missing = 8 - left.length - right.length
  if (halves.length === 1 && missing !== 0) return null
  if (missing < 0) return null
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right]
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
  return groups.map((group) => parseInt(group, 16))
}

function isForbiddenIpv6(address: string): boolean {
  const groups = ipv6ToGroups(address)
  if (groups === null) return true
  const ipv4Mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
  if (ipv4Mapped) {
    const ipv4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.')
    return isForbiddenIpv4(ipv4)
  }
  const allZero = groups.every((group) => group === 0)
  const isLoopback = groups[7] === 1 && groups.slice(0, 7).every((group) => group === 0)
  const startsWith = (prefix: string, bits: number): boolean => {
    const prefixGroups = ipv6ToGroups(prefix)
    if (!prefixGroups) return true
    const fullGroups = Math.floor(bits / 16)
    for (let index = 0; index < fullGroups; index += 1) {
      if (groups[index] !== prefixGroups[index]) return false
    }
    const remainingBits = bits % 16
    if (remainingBits === 0) return true
    const mask = 0xffff ^ ((1 << (16 - remainingBits)) - 1)
    return (groups[fullGroups] & mask) === (prefixGroups[fullGroups] & mask)
  }

  return allZero || isLoopback || [
    ['100::', 64], // discard-only
    ['2001::', 32], // protocol-assigned special-use range
    ['2001:1::', 48],
    ['2001:2::', 48],
    ['2001:3::', 48],
    ['2001:10::', 28], // ORCHID
    ['2001:db8::', 32], // documentation
    ['3fff::', 20], // documentation
    ['fc00::', 7], // unique local
    ['fe80::', 10], // link local
    ['fec0::', 10], // deprecated site local
    ['ff00::', 8], // multicast
  ].some(([prefix, bits]) => startsWith(prefix as string, bits as number))
}

function isForbiddenAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return isForbiddenIpv4(address)
  if (family === 6) return isForbiddenIpv6(address)
  return true
}

export async function validateRemoteUrl(rawUrl: string): Promise<URL> {
  if (rawUrl.length > MAX_REMOTE_URL_CHARS) throw new SafeFetchError('Remote URL is too long')

  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new SafeFetchError('Invalid remote URL')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeFetchError('Only HTTP(S) URLs are allowed')
  }
  if (url.username || url.password) throw new SafeFetchError('URL credentials are not allowed')
  if (url.href.length > MAX_REMOTE_URL_CHARS) throw new SafeFetchError('Remote URL is too long')

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new SafeFetchError('Remote address is not allowed')
  }

  let addresses: Array<{ address: string }>
  try {
    addresses = isIP(hostname)
      ? [{ address: hostname }]
      : await lookup(hostname, { all: true, verbatim: true })
  } catch {
    throw new SafeFetchError('Remote address is not available')
  }
  if (!addresses.length || addresses.some(({ address }) => isForbiddenAddress(address))) {
    throw new SafeFetchError('Remote address is not allowed')
  }

  return url
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelResponseBody(response)
    throw new SafeFetchError('Remote response is too large')
  }
  if (!response.body) return new Uint8Array()

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = new Uint8Array(value)
      total += chunk.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new SafeFetchError('Remote response is too large')
      }
      chunks.push(chunk)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // The original response error is the useful failure to surface.
  }
}

type SafeFetchOptions = { headers?: Record<string, string>; timeoutMs?: number; retry?: boolean }
type SafeFetchResult = { url: string; contentType: string; charset: string | null; bytes: Uint8Array }

/** Network error codes behind a failed fetch, for logs. Never includes the URL. */
export function describeNetworkCause(error: unknown): string | undefined {
  const codes: string[] = []
  const collect = (value: unknown, depth = 0) => {
    if (!(value instanceof Error) || depth > 4) return
    const code = (value as NodeJS.ErrnoException).code
    codes.push(typeof code === 'string' ? code : value.name)
    if (value instanceof AggregateError) value.errors.forEach((inner) => collect(inner, depth + 1))
    collect(value.cause, depth + 1)
  }
  collect(error instanceof Error ? error.cause : undefined)
  return codes.length > 0 ? Array.from(new Set(codes)).join(', ') : undefined
}

async function fetchSafeBytes(
  rawUrl: string,
  allowedTypes: Set<string>,
  maxBytes: number,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const delays = options.retry === false ? [] : CONNECTION_RETRY_DELAYS_MS
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetchSafeBytesOnce(rawUrl, allowedTypes, maxBytes, options)
    } catch (error) {
      const connectionFailed = error instanceof SafeFetchError && error.message === 'Remote request failed'
      if (!connectionFailed || attempt >= delays.length) throw error
      console.warn('Remote connection failed, retrying', { cause: describeNetworkCause(error) })
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
    }
  }
}

async function fetchSafeBytesOnce(
  rawUrl: string,
  allowedTypes: Set<string>,
  maxBytes: number,
  options: SafeFetchOptions,
): Promise<SafeFetchResult> {
  let currentUrl = (await validateRemoteUrl(rawUrl)).href

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    try {
      const requestUrl = new URL(currentUrl)
      // Waitrose recipe pages time out for the link-expanding bot but serve
      // their HTML (including Recipe JSON-LD) to a browser user-agent.
      const isWaitroseRecipe = allowedTypes === htmlContentTypes &&
        (requestUrl.hostname === 'www.waitrose.com' || requestUrl.hostname === 'waitrose.com') &&
        requestUrl.pathname.startsWith('/ecom/recipe/')
      const response = await fetch(currentUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': isWaitroseRecipe ? 'Mozilla/5.0' : REMOTE_FETCH_USER_AGENT, ...options.headers },
      })
      if (redirectStatuses.has(response.status)) {
        const location = response.headers.get('location')
        await cancelResponseBody(response)
        if (redirectCount === MAX_REDIRECTS) throw new SafeFetchError('Too many redirects')
        if (!location) throw new SafeFetchError('Invalid redirect')
        currentUrl = (await validateRemoteUrl(new URL(location, currentUrl).href)).href
        continue
      }

      if (!response.ok) {
        await cancelResponseBody(response)
        throw new SafeFetchError(`Remote response unavailable (HTTP ${response.status})`)
      }
      const contentTypeHeader = response.headers.get('content-type') || ''
      const contentType = contentTypeHeader.split(';', 1)[0].trim().toLowerCase()
      const charset = /charset=["']?([\w-]+)/i.exec(contentTypeHeader)?.[1] ?? null
      if (!allowedTypes.has(contentType)) {
        await cancelResponseBody(response)
        throw new SafeFetchError('Unexpected content type')
      }
      const bytes = await readLimitedBody(response, maxBytes)
      return { url: currentUrl, contentType, charset, bytes }
    } catch (error) {
      if (error instanceof SafeFetchError) throw error
      if (controller.signal.aborted) throw new SafeFetchError('Remote request timed out')
      throw new SafeFetchError('Remote request failed', { cause: error })
    } finally {
      clearTimeout(timeout)
    }
  }

  throw new SafeFetchError('Too many redirects')
}

/** Resolve a user-supplied redirect URL without downloading an unbounded body. */
export async function safeFetchRedirect(rawUrl: string): Promise<{ url: string }> {
  let currentUrl = (await validateRemoteUrl(rawUrl)).href

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(currentUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': REMOTE_FETCH_USER_AGENT },
      })
    } catch {
      if (controller.signal.aborted) throw new SafeFetchError('Remote request timed out')
      throw new SafeFetchError('Remote request failed')
    } finally {
      clearTimeout(timeout)
    }

    if (redirectStatuses.has(response.status)) {
      const location = response.headers.get('location')
      await cancelResponseBody(response)
      if (redirectCount === MAX_REDIRECTS) throw new SafeFetchError('Too many redirects')
      if (!location) throw new SafeFetchError('Invalid redirect')
      currentUrl = (await validateRemoteUrl(new URL(location, currentUrl).href)).href
      continue
    }

    await cancelResponseBody(response)
    if (!response.ok) throw new SafeFetchError(`Remote response unavailable (HTTP ${response.status})`)
    if (response.url && response.url !== currentUrl) {
      currentUrl = (await validateRemoteUrl(response.url)).href
    }
    return { url: currentUrl }
  }

  throw new SafeFetchError('Too many redirects')
}

/** Older sites are not UTF-8; decoding them as such corrupts characters like ½ and °. */
function decodeHtml(bytes: Uint8Array, headerCharset: string | null): string {
  const hasUtf8Mark = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  if (hasUtf8Mark) return new TextDecoder().decode(bytes)

  const metaCharset =
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 2_048)))?.[1]
  // A meta tag that reads as ASCII cannot be UTF-16, so browsers use UTF-8 there
  const declared = headerCharset ?? (/^(?:utf-?16|unicode|ucs-?2)/i.test(metaCharset ?? '') ? 'utf-8' : metaCharset)
  try {
    return new TextDecoder(declared || 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

/** Only public Waitrose recipe pages may be read through the Reader service. */
function canUseReader(rawUrl: string): boolean {
  if (!URL.canParse(rawUrl)) return false
  const source = new URL(rawUrl)
  return source.protocol === 'https:' && !source.port &&
    !source.username && !source.password &&
    (source.hostname === 'www.waitrose.com' || source.hostname === 'waitrose.com') &&
    /^\/ecom\/recipe\/[a-z0-9-]+\/?$/.test(source.pathname)
}

export async function safeFetchText(rawUrl: string) {
  const hasReaderFallback = canUseReader(rawUrl)
  try {
    const result = await fetchSafeBytes(rawUrl, htmlContentTypes, MAX_HTML_BYTES, { retry: !hasReaderFallback })
    return { ...result, text: decodeHtml(result.bytes, result.charset) }
  } catch (error) {
    // Waitrose can leave requests from Vercel unanswered. Reader retrieves the
    // public HTML from another network; never forward credentials or queries.
    const unavailable = error instanceof SafeFetchError && (
      error.message === 'Remote request timed out' ||
      error.message === 'Remote request failed' ||
      error.message === 'Remote response unavailable (HTTP 403)'
    )
    if (!unavailable || !hasReaderFallback) throw error

    const publicUrl = `https://www.waitrose.com${new URL(rawUrl).pathname}`
    const result = await fetchSafeBytes(
      `https://r.jina.ai/${publicUrl}`,
      new Set([...htmlContentTypes, 'text/plain']),
      MAX_HTML_BYTES,
      { headers: { 'X-Return-Format': 'html', 'X-Timeout': '20' }, timeoutMs: 30_000 },
    )
    const text = new TextDecoder().decode(result.bytes)
    if (!/^\s*(?:<!doctype html[^>]*>\s*)?<html[\s>]/i.test(text)) {
      throw new SafeFetchError('Reader did not return HTML')
    }
    return { ...result, url: rawUrl, contentType: 'text/html', text }
  }
}

export async function safeFetchImage(rawUrl: string) {
  return fetchSafeBytes(rawUrl, imageContentTypes, MAX_IMAGE_BYTES)
}
