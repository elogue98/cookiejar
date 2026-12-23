import * as cheerio from 'cheerio'

/** Some publishers leave entities such as &nbsp; inside plain-text recipe data. */
export function decodeHtmlEntities(value: string): string {
  // Only entities are decoded: a literal "<optional>" must not be parsed as a tag
  return value.includes('&') ? cheerio.load(value.replace(/</g, '&lt;')).root().text() : value
}
