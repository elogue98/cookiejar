import * as cheerio from 'cheerio'

/** Some publishers leave entities such as &nbsp; inside plain-text recipe data. */
export function decodeHtmlEntities(value: string): string {
  return value.includes('&') ? cheerio.load(value).root().text() : value
}
