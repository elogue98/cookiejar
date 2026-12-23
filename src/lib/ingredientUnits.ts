type MeasurementKind = 'volume' | 'mass'

type UnitId =
  | 'teaspoon'
  | 'tablespoon'
  | 'fluid_ounce'
  | 'cup'
  | 'pint'
  | 'quart'
  | 'gallon'
  | 'ounce'
  | 'pound'
  | 'stick'

type UnitDefinition = {
  id: UnitId
  kind: MeasurementKind
  metricUnit: 'ml' | 'g'
  ratio: number // multiplier to convert unit quantity to metric base unit
  aliases: string[]
}

type ConversionConfidence = 'high' | 'medium' | 'low'

export type MetricConversion = {
  metricUnit: 'ml' | 'g'
  ratio: number
  confidence: ConversionConfidence
  source: 'override' | 'default' | 'heuristic' | 'ai'
}

type Measurement = {
  unit: UnitDefinition
  values: number[]
  ingredientText: string
  // A second amount of the same ingredient, e.g. "1 cup plus 2 tablespoons"
  extra: { unit: UnitDefinition; value: number } | null
}

type MatchedUnit = {
  definition: UnitDefinition
  length: number
}

type ConversionAnalysis = {
  measurement: Measurement
  conversion: MetricConversion
}

type AiConversionInput = {
  unit: UnitDefinition
  ingredient: string
  line: string
}

export type AiConversionProvider = (
  input: AiConversionInput
) => Promise<MetricConversion | null>

type AppendMetricOptions = {
  cache?: Map<string, MetricConversion>
  aiProvider?: AiConversionProvider
}

export const FRACTION_MAP: Record<string, string> = {
  '¼': '1/4',
  '½': '1/2',
  '¾': '3/4',
  '⅓': '1/3',
  '⅔': '2/3',
  '⅛': '1/8',
  '⅜': '3/8',
  '⅝': '5/8',
  '⅞': '7/8',
}

const APPROX_PREFIX = /^(?:about|approximately|approx\.?|around|roughly|nearly)\s+/i
const METRIC_PAREN_PATTERN =
  /\((?:[^)]*\b(?:ml|millilit(er|re)s?|g|grams?|grammes?|kg|kilograms?|l|liters?|litres?)\b[^)]*)\)/i
const EXISTING_METRIC_PATTERN =
  /\b\d+(?:\.\d+)?\s*(?:g|grams?|grammes?|kg|kilograms?|ml|milliliters?|millilitres?|l|liters?|litres?)\b/i

const OPTIONAL_ADJECTIVE =
  /^(?:(?:lightly|loosely|firmly|tightly|well)[\s-]+)?(?:heaping|packed|scant|level|rounded|generous|heaped)\s+/i

const UNIT_DEFINITIONS: UnitDefinition[] = [
  {
    id: 'teaspoon',
    kind: 'volume',
    metricUnit: 'ml',
    ratio: 5,
    aliases: ['teaspoon', 'teaspoons', 'tsp', 'tsps'],
  },
  {
    id: 'tablespoon',
    kind: 'volume',
    metricUnit: 'ml',
    ratio: 15,
    aliases: ['tablespoon', 'tablespoons', 'tbsp', 'tbsps', 'tbs'],
  },
  {
    id: 'fluid_ounce',
    kind: 'volume',
    metricUnit: 'ml',
    ratio: 30,
    aliases: ['fluid ounce', 'fluid ounces', 'fl oz', 'floz', 'fl. oz'],
  },
  {
    id: 'cup',
    kind: 'volume',
    metricUnit: 'ml',
    ratio: 240,
    aliases: ['cup', 'cups', 'c'],
  },
  {
    id: 'pint',
    kind: 'volume',
    metricUnit: 'ml',
    ratio: 475,
    aliases: ['pint', 'pints', 'pt', 'pts'],
  },
  {
    id: 'quart',
    kind: 'volume',
    metricUnit: 'ml',
    ratio: 950,
    aliases: ['quart', 'quarts', 'qt', 'qts'],
  },
  {
    id: 'gallon',
    kind: 'volume',
    metricUnit: 'ml',
    ratio: 3800,
    aliases: ['gallon', 'gallons', 'gal', 'gals'],
  },
  {
    id: 'ounce',
    kind: 'mass',
    metricUnit: 'g',
    ratio: 28.35,
    aliases: ['ounce', 'ounces', 'oz', 'ozs'],
  },
  {
    id: 'pound',
    kind: 'mass',
    metricUnit: 'g',
    ratio: 453.6,
    aliases: ['pound', 'pounds', 'lb', 'lbs'],
  },
  {
    id: 'stick',
    kind: 'mass',
    metricUnit: 'g',
    ratio: 113,
    aliases: ['stick', 'sticks'],
  },
]

type UnitAlias = {
  alias: string
  definition: UnitDefinition
}

const UNIT_ALIASES: UnitAlias[] = UNIT_DEFINITIONS.flatMap((definition) =>
  definition.aliases.map((alias) => ({
    alias,
    definition,
  }))
).sort((a, b) => b.alias.length - a.alias.length)

export const UNIT_ALIAS_TERMS = UNIT_ALIASES.map((entry) => entry.alias)

type IngredientDensity = {
  pattern: RegExp
  // Grams in one US cup, or 'ml' for ingredients that are measured by volume
  cup: number | 'ml'
}

const density = (terms: string, cup: number | 'ml'): IngredientDensity => ({
  pattern: new RegExp(`\\b(?:${terms})\\b`, 'gi'),
  cup,
})

const ML_PER_CUP = 240

// Weights follow the King Arthur Baking and USDA charts, rounded for home use.
// The match nearest the end of the ingredient name wins ("almond milk" is milk,
// "rice vinegar" is vinegar), then the longest match ("powdered sugar").
const INGREDIENT_DENSITIES: IngredientDensity[] = [
  // Liquids and pourable ingredients
  density('water|milk|buttermilk|cream|half[- ]and[- ]half|half (?:&|n) half|juice|nectar|coffee|tea|espresso', 'ml'),
  density('stock|broth|bouillon|sauce|passata|salsa|gravy|dressing|marinade|mayonnaise|mayo|ketchup|mustard|pesto', 'ml'),
  density('oil|vinegar|wine|sherry|rum|vodka|tequila|bourbon|whiske?y|brandy|beer|stout|cider|soda|extract', 'ml'),
  density('soup|cream of (?:coconut|tartar)', 'ml'),
  density('jam|jelly|marmalade|preserves|pie filling|(?:marshmallow )?fluff|(?:coconut |liquid )?aminos', 'ml'),
  density('(?:tortilla|corn|potato|pita|plantain|banana) chips', 'ml'),
  density('honey|molasses|treacle|syrup|maple|agave|(?:sweetened )?condensed milk|egg whites?', 'ml'),

  // Baking
  density('flour', 125),
  density('(?:oat|chick ?pea|gram|barley|hazelnut) flour', 90),
  density('(?:spelt|rye) flour', 103),
  density('rice flour', 142),
  density('almond paste|marzipan', 259),
  density('almond (?:flour|meal)|ground almonds', 96),
  density('corn ?meal|polenta|grits|semolina', 160),
  density('corn ?starch|corn ?flour|(?:tapioca|potato) (?:starch|flour)|meal', 125),
  density('sugar', 200),
  density('brown sugar|muscovado(?: sugar)?', 213),
  density("(?:powdered|confectioner'?s'?|confectioners’|confectioner’s|icing) sugar", 115),
  density('coconut sugar', 155),
  density('cocoa(?: powder)?|cacao(?: powder)?', 85),
  density('chocolate(?: (?:chips?|chunks?|morsels?))?', 170),
  density('(?:peanut butter|butterscotch|white|dark|milk|semi-?sweet|bittersweet|cinnamon|mint|baking) (?:chips|morsels)', 170),
  density('bread ?crumbs?|crumbs?', 110),
  density('panko(?: bread ?crumbs?)?', 50),
  density('fresh bread ?crumbs?', 50),
  density('mini(?:ature)? marshmallows|marshmallows?', 45),
  density('granola', 120),
  density('cereal|rice krispies|(?:corn|bran) ?flakes|(?:corn |rice |wheat )?chex|cheerios', 30),
  density('nutella|(?:chocolate )?hazelnut spread', 300),

  // Fats and dairy
  density('butter|margarine|ghee', 226),
  density('shortening|lard', 190),
  density('(?:peanut|almond|cashew|nut|seed|sunflower|cookie) butter|tahini', 256),
  density('pumpkin butter|apple butter', 'ml'),
  density('yogh?o?urt|cr[eè]me fra[iî]che|quark|skyr', 'ml'),
  density('cheese|cheddar|mozzarella|monterey jack|pepper jack|gruy[eè]re|gouda|fontina|provolone|swiss|colby|havarti|manchego', 113),
  density('(?:cheddar|mozzarella|jack|gruy[eè]re|gouda|fontina|provolone|swiss|colby) cheese', 113),
  density('(?:parmesan|parmigiano|parmigiano[- ]reggiano|reggiano|pecorino|pecorino romano|romano|asiago|grana padano)(?: cheese)?', 100),
  density('(?:feta|cotija|queso fresco|blue|goat|gorgonzola|stilton)(?: cheese)?', 140),
  density('cream cheese|mascarpone(?: cheese)?', 230),
  density('(?:ricotta|cottage)(?: cheese)?', 245),

  // Grains, pasta and pulses
  density('rice|quinoa|farro|barley|freekeh|millet|risotto|arborio|basmati|jasmine', 200),
  density('couscous|bulgur|bulgh?ur wheat', 175),
  density('cooked [a-z -]*(?:rice|quinoa|farro|barley|couscous|bulgur|millet)', 180),
  density('oats|oatmeal', 90),
  density('steel[- ]cut oats', 175),
  density('pasta|noodles?|macaroni|spaghetti|penne|rigatoni|fusilli|farfalle|rotini|ziti|shells', 100),
  density('orzo', 170),
  density('beans?|chick ?peas?|garbanzos?|garbanzo beans?', 170),
  density('lentils?|split peas', 190),
  density('green beans?|french beans?|string beans?', 110),
  density('bean ?sprouts?', 100),

  // Nuts, seeds and dried fruit
  density('nuts?|walnuts?|pecans?|hazelnuts?|pistachios?|macadamias?', 120),
  density('almonds?|cashews?|peanuts?|pine nuts?|seeds?|pepitas', 140),
  density('(?:sliced|slivered|flaked) almonds', 95),
  density('chia seeds?', 170),
  density('raisins?|sultanas?|dates?|currants?|prunes?', 150),
  density('dried (?:cranberries|cherries|apricots|figs)|craisins', 125),
  density('coconut|coconut flakes', 85),

  // Leaves and herbs
  density('spinach|kale|arugula|rocket|greens|lettuce|chard|collards?|mizuna|mesclun|spring mix|salad|watercress', 30),
  density('cabbage|coleslaw(?: mix)?|slaw(?: mix)?|radicchio', 80),
  density('herbs?|parsley|cilantro|coriander|basil|mint|dill|thyme|tarragon|sage|rosemary|oregano', 25),
  density('chives', 48),
  density('chopped (?:fresh )?(?:flat[- ]leaf |italian |mixed |fresh )?(?:herbs?|parsley|cilantro|coriander|basil|mint)', 45),

  // Fruit
  density('berries|strawberries|blackberries|mixed berries', 145),
  density('blueberries|cherries|grapes', 150),
  density('raspberries', 125),
  density('cranberries', 100),
  density('fruit|apples?|pears?|peach(?:es)?|plums?|bananas?|mangos?|mangoes|pineapple|melon|watermelon|rhubarb|avocados?', 150),
  density('crushed pineapple', 250),
  density('mashed (?:[a-z]+ )?bananas?|apple ?sauce|(?:pumpkin|squash|fruit|apple|sweet potato) pur[eé]e|canned pumpkin', 240),

  // Vegetables
  density('tomato(?:es)?', 180),
  density('(?:cherry|grape|baby|plum) tomatoes', 150),
  density('(?:crushed|canned|tinned|stewed) tomatoes|tomato pur[eé]e', 'ml'),
  density('tomato paste', 260),
  density('sun[- ]?dried tomato(?:es)?', 85),
  density('mushrooms?', 75),
  density('zucchinis?|courgettes?|carrots?|cucumbers?|vegetables?|veggies?|parsnips?|asparagus', 125),
  density('water chestnuts?', 125),
  density('mashed potato(?:es)?', 210),
  density('mashed sweet potato(?:es)?', 240),
  density('(?:instant )?(?:mashed )?potato flakes', 86),
  density('(?:french |crispy )?fried onions', 60),
  density('celery|okra|cauliflower(?: (?:florets|rice))?|fennel', 105),
  density('broccoli|broccoli florets|leeks?|brussels sprouts?|kimchi', 90),
  density('eggplants?|aubergines?', 82),
  density('onions?|shallots?|(?:bell|green|red|yellow|orange) peppers?|peppers|capsicums?|chil(?:i|e|li)(?:es|s)', 150),
  density('scallions?|green onions?|spring onions?', 100),
  density('peas|corn|corn kernels|sweet ?corn|edamame', 150),
  density('pumpkin', 'ml'),
  density('(?:cubed|diced|chopped) (?:[a-z]+ )?pumpkin', 125),
  density('squash|potato(?:es)?|yams?|beets?|beetroots?|turnips?|swedes?|rutabagas?', 145),
  density('olives?|capers|pickles?|artichokes?|artichoke hearts', 140),

  // Protein
  density('chicken|turkey|beef|pork|ham|lamb|bacon|sausages?|tempeh|seitan|shrimp|prawns?|crab|lobster|tuna|salmon', 140),
  density('tofu', 250),
]

const STICK_INGREDIENT = /\b(?:butter|margarine|shortening)\b/i

const UNITS_WITHOUT_CONVERSION = new Set<UnitId>(['teaspoon', 'tablespoon'])

const FRACTION_CHARS = Object.keys(FRACTION_MAP).join('')
// Longest forms first, so "1 1/2", "1-1/2" and "1½" are not read as just "1".
const NUMBER_PATTERN = [
  `\\d+(?:\\s+(?:and|&)\\s+|\\s*)[${FRACTION_CHARS}]`,
  '\\d+(?:\\s+(?:and|&)\\s+|\\s+|-)\\d+\\/\\d+',
  '\\d+\\/\\d+',
  '\\d*\\.\\d+',
  '\\d+',
  `[${FRACTION_CHARS}]`,
].join('|')
const RANGE_PATTERN = '\\s*(?:-|–|—|−|\\bto\\b|\\bthrough\\b|\\bthru\\b|\\bor\\b)\\s*'
const QUANTITY_PATTERN = new RegExp(`^(${NUMBER_PATTERN})(?:${RANGE_PATTERN}(${NUMBER_PATTERN}))?`, 'i')
const PACKAGE_PATTERN =
  /^[\s-]*(?:packages?|pkgs?|packets?|cans?|tins?|jars?|bags?|box(?:es)?|bottles?|cartons?|containers?|blocks?|tubs?)\b/i
const EXTRA_AMOUNT_PATTERN = new RegExp(`^[\\s,]*(?:(?:plus|and|&|\\+)\\s*)?(${NUMBER_PATTERN})`, 'i')

/**
 * Append a metric conversion snippet using heuristics only (synchronous).
 */
export function appendMetricMeasurement(line: string): string {
  if (!line || hasExistingMetric(line)) {
    return line
  }

  const analysis = analyzeLine(line)
  if (!analysis) {
    return line
  }

  return formatLineWithConversion(line, analysis.measurement, analysis.conversion)
}

/**
 * Append a metric conversion snippet with optional AI fallback for ambiguous cases.
 */
export async function appendMetricMeasurementWithAI(
  line: string,
  options?: AppendMetricOptions
): Promise<string> {
  if (!line || hasExistingMetric(line)) {
    return line
  }

  const analysis = analyzeLine(line)
  if (!analysis) {
    return line
  }

  let conversion = analysis.conversion

  if (
    analysis.measurement.unit.kind === 'volume' &&
    conversion.confidence === 'low'
  ) {
    const aiConversion = await getAiConversion(line, analysis.measurement, options)
    if (aiConversion) {
      conversion = aiConversion
    }
  }

  return formatLineWithConversion(line, analysis.measurement, conversion)
}

function analyzeLine(line: string): ConversionAnalysis | null {
  const trimmed = line.replace(/^[\s•*-]+/, '').trim()
  if (!trimmed) {
    return null
  }

  const measurement = parseMeasurement(trimmed)
  if (!measurement) {
    return null
  }

  if (UNITS_WITHOUT_CONVERSION.has(measurement.unit.id)) {
    return null
  }

  const conversion = determineConversion(measurement)
  if (!conversion) {
    return null
  }

  return { measurement, conversion }
}

function formatLineWithConversion(
  originalLine: string,
  measurement: Measurement,
  conversion: MetricConversion
): string {
  const { extra } = measurement
  const extraAmount = extra
    ? extra.value * extraRatio(measurement.unit, extra.unit, conversion)
    : 0
  const metricValues = measurement.values.map((value) =>
    Math.round(value * conversion.ratio + extraAmount)
  )

  if (metricValues.length === 0 || metricValues.some((value) => Number.isNaN(value))) {
    return originalLine
  }

  const metricText =
    metricValues.length === 1
      ? `${metricValues[0]} ${conversion.metricUnit}`
      : `${metricValues[0]}-${metricValues[1]} ${conversion.metricUnit}`

  const trailingWhitespace = originalLine.match(/\s*$/)?.[0] ?? ''
  const base = trailingWhitespace
    ? originalLine.slice(0, -trailingWhitespace.length)
    : originalLine

  return `${base} (${metricText})${trailingWhitespace}`
}

/** Express the second unit of a combined amount in the first unit's metric scale. */
function extraRatio(
  unit: UnitDefinition,
  extraUnit: UnitDefinition,
  conversion: MetricConversion
): number {
  if (unit.id === 'stick' && extraUnit.kind === 'volume') {
    return (extraUnit.ratio / ML_PER_CUP) * 226
  }
  return conversion.ratio * (extraUnit.ratio / unit.ratio)
}

function parseMeasurement(text: string): Measurement | null {
  let working = text.replace(/⁄/g, '/').replace(APPROX_PREFIX, '').trim()
  working = working.replace(/(\d)\s*-?\s*ish\b/gi, '$1')
  if (!working) {
    return null
  }

  const quantityMatch = matchQuantity(working)
  if (!quantityMatch) {
    return null
  }

  const remainder = working.slice(quantityMatch.length)
  const unitMatch = matchUnit(remainder)
  if (!unitMatch) {
    return null
  }

  let ingredientText = remainder.slice(unitMatch.length)
  // "2-8 oz packages" is two packages, not a range from 2 to 8 ounces
  if (quantityMatch.values.length > 1 && PACKAGE_PATTERN.test(ingredientText)) {
    return null
  }

  let extra: Measurement['extra'] = null

  const extraQuantity = ingredientText.match(EXTRA_AMOUNT_PATTERN)
  if (extraQuantity) {
    const afterQuantity = ingredientText.slice(extraQuantity[0].length)
    const extraUnit = matchUnit(afterQuantity)
    const value = parseSingleQuantity(extraQuantity[1])
    const isCompatible =
      extraUnit !== null &&
      (extraUnit.definition.kind === unitMatch.definition.kind ||
        unitMatch.definition.id === 'stick') &&
      extraUnit.definition.ratio < unitMatch.definition.ratio
    if (extraUnit && isCompatible && value !== null) {
      extra = { unit: extraUnit.definition, value }
      ingredientText = afterQuantity.slice(extraUnit.length)
    }
  }

  return {
    unit: unitMatch.definition,
    values: quantityMatch.values,
    ingredientText: ingredientText.trim(),
    extra,
  }
}

function matchQuantity(text: string): { values: number[]; length: number } | null {
  const match = text.match(QUANTITY_PATTERN)
  if (!match) {
    return null
  }

  const start = parseSingleQuantity(match[1])
  const end = match[2] ? parseSingleQuantity(match[2]) : null
  if (start === null || (match[2] && end === null)) {
    return null
  }

  return {
    values: end === null ? [start] : [start, end],
    length: match[0].length,
  }
}

/** Parse one number such as "2", "1.5", "3/4", "1 1/2", "1-1/2" or "1½". */
function parseSingleQuantity(value: string): number | null {
  const parts = value
    .replace(new RegExp(`[${FRACTION_CHARS}]`, 'g'), (char) => ` ${FRACTION_MAP[char]}`)
    .replace(/and|&|-/gi, ' ')
    .trim()
    .split(/\s+/)

  let total = 0
  for (const part of parts) {
    const [numerator, denominator = '1'] = part.split('/')
    const amount = Number(numerator) / Number(denominator)
    if (!Number.isFinite(amount)) {
      return null
    }
    total += amount
  }

  return total
}

function matchUnit(text: string): MatchedUnit | null {
  let working = text.replace(/^[,.:()\s-]+/, '')

  while (OPTIONAL_ADJECTIVE.test(working)) {
    working = working.replace(OPTIONAL_ADJECTIVE, '')
  }

  for (const entry of UNIT_ALIASES) {
    // Abbreviations may carry a full stop: "1 c. milk", "8 oz. pasta"
    const match = working.match(new RegExp(`^${escapeRegex(entry.alias)}(?![\\w'’-])\\.?`, 'i'))
    if (match) {
      return {
        definition: entry.definition,
        length: text.length - working.length + match[0].length,
      }
    }
  }

  return null
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const SHARED_NOUN = 'stock|broth|bouillon|juice|vinegar|wine|milk|cream|oil|sauce|butter|sugar|flour|syrup|jam'
// "vegetable or canola oil" and "chicken, beef, or vegetable broth" name one
// ingredient, but "butter or vegetable oil" names two.
const SHARED_NOUN_PATTERN = new RegExp(
  `(?:[\\w-]+,\\s*)*\\b(?!(?:${SHARED_NOUN}|honey|water)\\b)[\\w-]+,?\\s+or\\s+([\\w-]+\\s+(?:${SHARED_NOUN}))\\b`,
  'gi'
)

/** Drop asides and what the ingredient is prepared with or used for. */
function withoutAsides(text: string): string {
  return text
    .replace(/\([^)]*\)/g, ' ')
    .split(/[(]|(?:^|[\s,])(?:in|with|for|from|such as|like|plus)\s/i)[0]
}

/** The ingredient's name without preparation notes or alternatives. */
function ingredientName(text: string): string {
  return text.replace(SHARED_NOUN_PATTERN, '$1').split(/[,;]|\sor\s/i)[0]
}

function findDensity(text: string): IngredientDensity | null {
  let best: { entry: IngredientDensity; end: number; length: number } | null = null

  for (const entry of INGREDIENT_DENSITIES) {
    for (const match of text.matchAll(entry.pattern)) {
      const end = match.index + match[0].length
      const length = match[0].length
      if (!best || end > best.end || (end === best.end && length > best.length)) {
        best = { entry, end, length }
      }
    }
  }

  return best?.entry ?? null
}

function determineConversion(measurement: Measurement): MetricConversion | null {
  const { unit, ingredientText } = measurement

  // "1 stick butter" is a US weight; "1 stick celery" or "1 stick cinnamon" is not.
  if (unit.id === 'stick' && !STICK_INGREDIENT.test(ingredientText)) {
    return null
  }

  if (unit.kind === 'mass') {
    return {
      metricUnit: unit.metricUnit,
      ratio: unit.ratio,
      confidence: 'high',
      source: 'default',
    }
  }

  const described = withoutAsides(ingredientText)
  const match = findDensity(ingredientName(described)) ?? findDensity(described)
  if (match && match.cup !== 'ml' && unit.id !== 'fluid_ounce') {
    return {
      metricUnit: 'g',
      ratio: match.cup * (unit.ratio / ML_PER_CUP),
      confidence: 'high',
      source: 'override',
    }
  }

  // Volume is always a correct conversion, even for an unfamiliar ingredient.
  return {
    metricUnit: unit.metricUnit,
    ratio: unit.ratio,
    confidence: match ? 'high' : 'low',
    source: match ? 'heuristic' : 'default',
  }
}

function hasExistingMetric(line: string): boolean {
  return METRIC_PAREN_PATTERN.test(line) || EXISTING_METRIC_PATTERN.test(line)
}

async function getAiConversion(
  line: string,
  measurement: Measurement,
  options?: AppendMetricOptions
): Promise<MetricConversion | null> {
  if (!options?.aiProvider && !process.env.OPENAI_API_KEY) {
    return null
  }

  const ingredientKey = (measurement.ingredientText || line).toLowerCase()
  const cacheKey = `${measurement.unit.id}::${ingredientKey}`
  const cache = options?.cache
  if (cache?.has(cacheKey)) {
    return cache.get(cacheKey) ?? null
  }

  const provider =
    options?.aiProvider ?? (await getDefaultAiProvider())

  if (!provider) {
    return null
  }

  try {
    const conversion = await provider({
      unit: measurement.unit,
      ingredient: measurement.ingredientText || line,
      line,
    })

    if (conversion && cache) {
      cache.set(cacheKey, conversion)
    }

    return conversion
  } catch (error) {
    console.warn('[ingredientUnits] AI conversion failed:', error)
    return null
  }
}

let defaultAiProviderPromise:
  | Promise<AiConversionProvider | null>
  | null = null

async function getDefaultAiProvider(): Promise<AiConversionProvider | null> {
  if (defaultAiProviderPromise) {
    return defaultAiProviderPromise
  }

  defaultAiProviderPromise = (async () => {
    if (!process.env.OPENAI_API_KEY) {
      return null
    }

    const { aiComplete } = await import('./ai')
    const { CONVERSION_JSON_SCHEMA, conversionOutputSchema } = await import('./aiSchemas')

    const provider: AiConversionProvider = async (input) => {
      const systemPrompt =
        'You convert US recipe measurements to metric. Decide whether an ingredient measured in US units should be expressed in milliliters (liquids) or grams (solids). Return JSON with keys metricUnit ("ml" or "g") and valuePerUnit (metric amount for ONE original unit such as 1 cup or 1 tablespoon). Keep values as whole numbers.'

      const userPrompt = `Ingredient line: "${input.line}"
Unit: ${input.unit.id}
Ingredient focus: ${input.ingredient}

Respond with: {"metricUnit":"g","valuePerUnit":30}`

      const response = await aiComplete(
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        {
          temperature: 0,
          max_tokens: 200,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'metric_conversion', strict: true, schema: CONVERSION_JSON_SCHEMA },
          },
        }
      )

      try {
        const parsed = conversionOutputSchema.parse(JSON.parse(response))
        const unit = parsed.metricUnit
        const value = parsed.valuePerUnit

        return {
          metricUnit: unit,
          ratio: Math.round(value),
          confidence: 'high',
          source: 'ai',
        }
      } catch {
        return null
      }
    }

    return provider
  })()

  return defaultAiProviderPromise
}
