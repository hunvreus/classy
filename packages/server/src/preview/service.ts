import { request as httpRequest } from 'node:http'
import { request as httpsRequest, type RequestOptions } from 'node:https'
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import { decodeHTMLStrict } from 'entities'

import { createPreviewCache, hasLinkContent, type ImageMeta, type LinkPreview } from '@classy/contracts/preview'
import { ApiError } from '@/server/api-error'
import { previewTarget } from '@/server/preview/target'
import { resolvePublicUrl, type PublicUrlResolution } from '@/server/url'

const linkCache = createPreviewCache<LinkPreview>(500)
const imageCache = createPreviewCache<ImageMeta>(500)

const PREVIEW_MAX_BODY_BYTES = 1024 * 1024
const PREVIEW_MAX_REDIRECTS = 5
const PREVIEW_TIMEOUT_MS = 5000

export async function getLinkPreview(url: string): Promise<LinkPreview> {
  const cached = linkCache.get(url)
  if (cached) return cached

  const response = await requestPublicPreview(url, { 'user-agent': 'classy-link-preview' })
  if (!isOkStatus(response.message.statusCode)) {
    response.message.resume()
    if (response.message.statusCode === 404 || response.message.statusCode === 410) {
      throw new ApiError(404, 'Link not found')
    }
    throw new Error(`Link preview upstream failed: ${response.message.statusCode}`)
  }

  const html = await readResponseText(response.message)
  const preview = buildLinkPreview(response.url, html)
  if (hasLinkContent(preview)) linkCache.set(url, preview)
  return preview
}

export async function getImagePreview(url: string): Promise<ImageMeta> {
  const cached = imageCache.get(url)
  if (cached) return cached

  const response = await requestPublicPreview(url, { 'user-agent': 'classy-image-preview' })
  response.message.destroy()
  if (!isOkStatus(response.message.statusCode)) {
    throw new Error(`Image preview upstream failed: ${response.message.statusCode}`)
  }

  const contentType = readHeader(response.message.headers, 'content-type')
  const preview = {
    url: response.url,
    contentType,
    bytes: parseContentLength(readHeader(response.message.headers, 'content-length')),
    format: inferImageFormat(contentType, response.url),
  }
  imageCache.set(url, preview)
  return preview
}

async function requestPublicPreview(
  url: string,
  headers: Record<string, string>,
  redirectsRemaining = PREVIEW_MAX_REDIRECTS,
): Promise<{ message: IncomingMessage; url: string }> {
  const resolution = await resolvePublicUrl(url)
  const message = await requestPreview(resolution, headers)

  if (!isRedirectStatus(message.statusCode)) {
    return { message, url: resolution.url.toString() }
  }

  const location = readHeader(message.headers, 'location')
  message.resume()
  if (!location || redirectsRemaining <= 0) {
    throw new Error('Preview upstream redirect failed')
  }

  return requestPublicPreview(new URL(location, resolution.url).toString(), headers, redirectsRemaining - 1)
}

function requestPreview(
  resolution: PublicUrlResolution,
  headers: Record<string, string>,
): Promise<IncomingMessage> {
  const request = resolution.url.protocol === 'https:' ? httpsRequest : httpRequest
  const options: RequestOptions = {
    ...previewTarget(resolution),
    headers: {
      ...headers,
      Host: resolution.url.host,
    },
    method: 'GET',
    path: `${resolution.url.pathname}${resolution.url.search}`,
    port: resolution.url.port || undefined,
    protocol: resolution.url.protocol,
  }

  return new Promise((resolve, reject) => {
    const clientRequest = request(options, resolve)
    clientRequest.setTimeout(PREVIEW_TIMEOUT_MS, () => {
      clientRequest.destroy(new Error('Preview upstream timed out'))
    })
    clientRequest.on('error', reject)
    clientRequest.end()
  })
}

function isOkStatus(statusCode: number | undefined) {
  return Boolean(statusCode && statusCode >= 200 && statusCode < 300)
}

function isRedirectStatus(statusCode: number | undefined) {
  return statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308
}

function readHeader(headers: IncomingHttpHeaders, name: string) {
  const value = headers[name]
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null)
}

function readResponseText(response: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Array<Buffer> = []
    let bytes = 0
    let settled = false
    const timeout = setTimeout(() => {
      response.destroy(new Error('Preview upstream timed out'))
    }, PREVIEW_TIMEOUT_MS)
    const cleanup = () => {
      settled = true
      clearTimeout(timeout)
    }

    response.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += buffer.byteLength
      if (bytes > PREVIEW_MAX_BODY_BYTES) {
        response.destroy(new Error('Preview upstream response too large'))
        return
      }
      chunks.push(buffer)
    })
    response.on('error', (error) => {
      if (settled) return
      cleanup()
      reject(error)
    })
    response.on('end', () => {
      if (settled) return
      cleanup()
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
  })
}

function buildLinkPreview(url: string, html: string): LinkPreview {
  const baseUrl = new URL(url)
  const title = chooseTitle(
    readTagText(html, 'title'),
    readMetaContent(html, 'property', 'og:title'),
    readMetaContent(html, 'name', 'twitter:title'),
  )
  const description =
    readMetaContent(html, 'property', 'og:description') ||
    readMetaContent(html, 'name', 'description') ||
    readMetaContent(html, 'name', 'twitter:description')
  const icon = readIconHref(html)

  return {
    url,
    title,
    description,
    favicon: icon ? new URL(icon, baseUrl).toString() : `${baseUrl.origin}/favicon.ico`,
  }
}

function chooseTitle(title: string | null, ogTitle: string | null, twitterTitle: string | null) {
  if (title && ogTitle && title.toLocaleLowerCase().startsWith(ogTitle.toLocaleLowerCase()) && title.length > ogTitle.length) {
    return title
  }

  return ogTitle || twitterTitle || title
}

function readMetaContent(html: string, attribute: string, value: string) {
  const key = `${attribute}=["']${escapeRegExp(value)}["']`
  const content = /content=(?:"([^"]*)"|'([^']*)')/.source
  const pattern = new RegExp(`<meta[^>]+${key}[^>]+${content}[^>]*>`, 'i')
  const reversePattern = new RegExp(`<meta[^>]+${content}[^>]+${key}[^>]*>`, 'i')
  const match = pattern.exec(html) ?? reversePattern.exec(html)
  return decodeText(match?.[1] ?? match?.[2])
}

function readTagText(html: string, tag: string) {
  return decodeText(new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, 'i').exec(html)?.[1])
}

function decodeText(text: string | undefined) {
  return decodeHTMLStrict(text ?? '').trim() || null
}

function readIconHref(html: string) {
  const match = /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>/i.exec(html)
  const reverseMatch = /<link[^>]+href=["']([^"']+)["'][^>]+rel=["'][^"']*icon[^"']*["'][^>]*>/i.exec(html)
  return match?.[1] || reverseMatch?.[1] || null
}

function parseContentLength(value: string | null) {
  if (!value) {
    return null
  }

  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : null
}

function inferImageFormat(contentType: string | null, url: string) {
  const normalized = contentType?.split(';')[0]?.trim().toLocaleLowerCase()

  if (normalized?.startsWith('image/')) {
    return normalized.slice('image/'.length).toLocaleUpperCase()
  }

  try {
    const match = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)
    return match ? match[1].toLocaleUpperCase() : null
  } catch {
    return null
  }
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
