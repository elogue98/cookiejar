import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(),
}))

vi.mock('@/lib/imageOptimization', () => ({
  uploadOptimizedImage: vi.fn(),
}))

vi.mock('@/lib/ai', () => ({
  aiComplete: vi.fn(),
}))

vi.mock('@/lib/aiTagging', () => ({
  generateTagsForRecipe: vi.fn(),
}))

vi.mock('openai', () => ({
  default: vi.fn(function OpenAI() {
    return {
      chat: {
        completions: {
          create: vi.fn(),
        },
      },
    }
  }),
}))

const mocks = vi.hoisted(() => ({ insert: vi.fn(), safeFetchText: vi.fn() }))

vi.mock('@/lib/apiSecurity', () => ({
  authenticateApiRequest: vi.fn(async () => ({ profile: { profileId: 'profile-1' } })),
  checkApiRateLimit: vi.fn(async () => null),
}))

vi.mock('@/lib/safeFetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/safeFetch')>()),
  safeFetchText: mocks.safeFetchText,
  safeFetchImage: vi.fn(async () => { throw new Error('no image') }),
}))

vi.mock('@/lib/recipeResponses', () => ({
  toRecipeResponse: vi.fn(async (_supabase: unknown, recipe: unknown) => recipe),
}))

const aiRecipe = {
  title: 'Smashed Potatoes',
  description: 'Crispy garlic potatoes.',
  sourceUrl: null,
  image: null,
  servings: 4,
  prepTime: '10 minutes',
  cookTime: '25 minutes',
  totalTime: '55 minutes',
  cuisine: null,
  mealType: 'side dish',
  nutrition: { calories: 266, protein: 9, fat: 16, carbs: 19 },
  ingredientSections: [{ section: null, items: ['1 lb potatoes'] }],
  instructionSections: [{ section: null, steps: ['Bake.'] }],
  tags: ['potatoes'],
}

const importRecipe = async (body: Record<string, string>) => {
  const { POST } = await import('./route')
  const response = await POST(new Request('http://localhost/api/import/ai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  return { status: response.status, body: await response.json() }
}

describe('POST /api/import/ai', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    vi.stubEnv('OPENAI_API_KEY', '')
    const { createServerClient } = await import('@/lib/supabase/server')
    mocks.insert.mockImplementation((row) => ({
      select: () => ({ single: async () => ({ data: { id: 'recipe-1', ...row }, error: null }) }),
    }))
    vi.mocked(createServerClient).mockResolvedValue({ from: () => ({ insert: mocks.insert }) } as never)
  })

  const mockAi = async (recipe: Record<string, unknown>) => {
    const { aiComplete } = await import('@/lib/ai')
    vi.mocked(aiComplete).mockResolvedValue(JSON.stringify(recipe))
    return vi.mocked(aiComplete)
  }

  it('drops unusable optional values instead of failing the import', async () => {
    await mockAi({
      ...aiRecipe,
      sourceUrl: 'N/A',
      image: '/potatoes.jpg',
      cuisine: 'Garlic Cuisine, '.repeat(20),
      nutrition: { calories: 266.4, protein: -1, fat: 16, carbs: 19 },
      tags: ['potatoes', '', 'x'.repeat(51)],
    })

    const { status } = await importRecipe({ text: 'Smashed potatoes' })

    expect(status).toBe(201)
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({ cuisine: null, source_url: null, tags: ['potatoes'] })
  })

  it('refuses to save a page without a recipe', async () => {
    await mockAi({ ...aiRecipe, ingredientSections: [{ section: null, items: [] }], instructionSections: [] })

    const { status, body } = await importRecipe({ text: 'Local news' })

    expect(status).toBe(422)
    expect(body.code).toBe('NO_RECIPE_FOUND')
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('refuses content the AI says is not a recipe, even if it goes on to invent one', async () => {
    await mockAi({ containsRecipe: false, ...aiRecipe })

    const { status, body } = await importRecipe({ text: 'Actor dies' })

    expect(status).toBe(422)
    expect(body.code).toBe('NO_RECIPE_FOUND')
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('saves the submitted link, not one suggested by the page', async () => {
    mocks.safeFetchText.mockResolvedValue({ text: '<h1>Potatoes</h1><p>Bake them.</p>' })
    await mockAi({ ...aiRecipe, sourceUrl: 'https://elsewhere.example/' })

    await importRecipe({ url: 'https://example.com/potatoes' })

    expect(mocks.insert.mock.calls[0][0].source_url).toBe('https://example.com/potatoes')
  })

  it('reads recipes far down a long page that has no recipe data', async () => {
    mocks.safeFetchText.mockResolvedValue({
      text: `<title>Challah</title><article><p>${'A long story. '.repeat(1_500)}</p><p>LAST STEP</p></article>`,
    })
    const ai = await mockAi(aiRecipe)

    await importRecipe({ url: 'https://example.com/challah' })

    const prompt = ai.mock.calls[0][0][1].content
    expect(prompt).toContain('Page title: Challah')
    expect(prompt).toContain('LAST STEP')
  })

  it('ignores recipes that readers post in the comments', async () => {
    const block = (name: string) =>
      `<p>1 cup ${name}<br>2 cups flour<br>3 eggs<br>4 tbsp oil<br>5 g salt</p><p>Mix the ${name}.</p>`
    mocks.safeFetchText.mockResolvedValue({
      text: `<h1>Challah</h1><div class="entry-content">${block('honey')}</div>
        <div id="comments"><div class="comment-content">${block('margarine')}<p>1 cup nuts</p></div></div>`,
    })
    const ai = await mockAi(aiRecipe)

    await importRecipe({ url: 'https://example.com/challah' })

    const prompt = ai.mock.calls[0][0][1].content
    expect(prompt).toContain('Mix the honey.')
    expect(prompt).not.toContain('margarine')
  })

  it('keeps a recipe whose wrapper is merely named comments', async () => {
    mocks.safeFetchText.mockResolvedValue({
      text: `<div class="post comments"><h1>Challah</h1><p>Mix the honey.</p></div><p>${' '.repeat(200_000)}</p>`,
    })
    const ai = await mockAi(aiRecipe)
    await importRecipe({ url: 'https://example.com/challah' })
    expect(ai.mock.calls[0][0][1].content).toContain('Mix the honey.')
  })

  it('ignores blank schema times and tolerates raw line breaks in JSON-LD', async () => {
    mocks.safeFetchText.mockResolvedValue({
      text: `<script type="application/ld+json">{"@type":"Recipe","name":"Lasagna","prepTime":"PT1H","cookTime":"PT0S",
        "recipeIngredient":["1 lb beef"],"recipeInstructions":"Brown the beef.\nBake."}</script>`,
    })
    const ai = await mockAi({ ...aiRecipe, cookTime: '45 minutes' })

    await importRecipe({ url: 'https://example.com/lasagna' })

    const prompt = ai.mock.calls[0][0][1].content
    expect(prompt).toContain('Title: Lasagna')
    expect(prompt).toContain('Prep Time: PT1H')
    expect(prompt).not.toContain('PT0S')
    expect(mocks.insert.mock.calls[0][0].ingredients[0].items).toEqual(['1 lb beef'])
    expect(mocks.insert.mock.calls[0][0].instructions[0].steps).toEqual(['Brown the beef.', 'Bake.'])
  })

  it('asks the AI only for details when the page supplies the recipe', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test')
    mocks.safeFetchText.mockResolvedValue({
      text: `<script type="application/ld+json">{"@type":"Recipe","name":"Eggs","recipeIngredient":["2 eggs"],
        "recipeInstructions":[{"@type":"HowToStep","text":"Crack."},{"@type":"HowToStep","text":"Fry."}]}</script>`,
    })
    const { aiComplete } = await import('@/lib/ai')
    const details = { ...aiRecipe, ingredientSections: undefined, instructionSections: undefined }
    vi.mocked(aiComplete).mockImplementation(async (_messages, options) => {
      const format = options?.response_format
      const name = format?.type === 'json_schema' ? format.json_schema.name : ''
      return JSON.stringify(name === 'expected_matches'
        ? { matches: [{ stepId: 'step-0', ingredientIds: ['0-0'] }] }
        : details)
    })

    const { status } = await importRecipe({ url: 'https://example.com/eggs' })

    expect(status).toBe(201)
    const formats = vi.mocked(aiComplete).mock.calls.map(([, options]) => JSON.stringify(options?.response_format))
    expect(formats).toHaveLength(2)
    expect(formats.some((format) => format.includes('ingredientSections'))).toBe(false)
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      ingredients: [{ section: '', items: ['2 eggs'] }],
      instructions: [{ section: '', steps: ['Crack.', 'Fry.'] }],
      expected_matches: { 'step-0': ['0-0'] },
    })
  })

  it('keeps a second inline list with the ingredients', async () => {
    mocks.safeFetchText.mockResolvedValue({
      text: `<h1>Challah</h1><p>1 cup honey<br>2 cups flour<br>3 eggs<br>4 tbsp oil<br>5 g salt</p>
        <p>To finish<br>1 large egg<br>Poppy seeds</p><p>1. Mix.</p>`,
    })
    const ai = await mockAi(aiRecipe)

    await importRecipe({ url: 'https://example.com/challah' })

    expect(ai.mock.calls[0][0][1].content).toContain('=== To finish ===\n- 1 large egg\n- Poppy seeds\n\n=== Instructions')
  })

  it('splits a method published as one very long block', async () => {
    const sentence = 'Stir the sauce gently until it thickens. '
    await mockAi({ ...aiRecipe, instructionSections: [{ section: null, steps: [sentence.repeat(80)] }] })

    const { status } = await importRecipe({ text: 'Sauce' })

    const steps: string[] = mocks.insert.mock.calls[0][0].instructions[0].steps
    expect(status).toBe(201)
    expect(steps.length).toBeGreaterThan(1)
    expect(steps.join(' ')).toBe(sentence.repeat(80).trim())
  })

  it.each([
    ['Remote response unavailable (HTTP 403)', 'blocks automatic imports'],
    ['Remote response unavailable (HTTP 404)', 'could not be found'],
    ['Remote request timed out', 'took too long'],
    ['Remote request failed', 'connection to that website dropped'],
    ['Remote address is not available', 'Could not open that link'],
  ])('explains "%s"', async (reason, message) => {
    const { SafeFetchError } = await import('@/lib/safeFetch')
    mocks.safeFetchText.mockRejectedValue(new SafeFetchError(reason))

    const { status, body } = await importRecipe({ url: 'https://example.com/recipe' })

    expect(status).toBe(502)
    expect(body.error).toContain(message)
  })

  it('rejects oversized pasted text rather than silently cutting it', async () => {
    const { status, body } = await importRecipe({ text: 'x'.repeat(60_001) })
    expect(status).toBe(413)
    expect(body.error).toContain('Paste only the recipe')
  })
})

describe('extractStructuredRecipeDataFromHTML', () => {
  it('extracts Happy Foodie-style JSON-LD ingredients and HTML paragraph instructions', async () => {
    const { extractStructuredRecipeDataFromHTML } = await import('./route')
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "Recipe",
                  "name": "Orzo with Prawns",
                  "recipeIngredient": [
                    "200g feta, broken into 1-2cm pieces",
                    "4 tbsp olive oil"
                  ],
                  "recipeInstructions": "<p>1. Mix the feta with chilli flakes.</p><p>2. Fry the orzo until golden.</p>"
                }
              ]
            }
          </script>
        </head>
        <body></body>
      </html>
    `

    expect(extractStructuredRecipeDataFromHTML(html)).toEqual({
      ingredientSections: [
        {
          items: [
            '200g feta, broken into 1-2cm pieces',
            '4 tbsp olive oil',
          ],
        },
      ],
      instructionSections: [
        {
          steps: [
            'Mix the feta with chilli flakes.',
            'Fry the orzo until golden.',
          ],
        },
      ],
    })
  })

  it('keeps soft-wrapped HowToSteps whole and decodes entities', async () => {
    const { extractStructuredRecipeDataFromHTML } = await import('./route')
    const recipe = {
      '@type': 'Recipe',
      recipeIngredient: ['1 lb. baby Yukon Gold&nbsp;potatoes'],
      recipeInstructions: [
        { '@type': 'HowToStep', text: 'Cover potatoes with water and add\r\na pinch of salt.\r\nDrain.' },
        { '@type': 'HowToStep', text: 'Bake until bottoms are beginning to\r\ncrisp.' },
      ],
    }
    const html = `<script type="application/ld+json">${JSON.stringify([recipe])}</script>`

    expect(extractStructuredRecipeDataFromHTML(html)).toEqual({
      ingredientSections: [{ items: ['1 lb. baby Yukon Gold potatoes'] }],
      instructionSections: [{
        steps: [
          'Cover potatoes with water and add a pinch of salt. Drain.',
          'Bake until bottoms are beginning to crisp.',
        ],
      }],
    })
  })

  it('splits numbered lines and newline-separated ingredients', async () => {
    const { extractStructuredRecipeDataFromHTML } = await import('./route')
    const html = `<script type="application/ld+json">{"@type":"Recipe","recipeIngredient":"1 cup flour
2 eggs","recipeInstructions":[{"@type":"HowToStep","text":"1. Mix.
2. Rest."},{"@type":"HowToStep","text":"3. Bake until
golden."}]}</script>`

    expect(extractStructuredRecipeDataFromHTML(html)).toEqual({
      ingredientSections: [{ items: ['1 cup flour', '2 eggs'] }],
      instructionSections: [{ steps: ['Mix.', 'Rest.', 'Bake until golden.'] }],
    })
  })

  it('still splits a lone HowToStep that holds the whole method', async () => {
    const { extractStructuredRecipeDataFromHTML } = await import('./route')
    const recipe = {
      '@type': 'Recipe',
      recipeInstructions: [{ '@type': 'HowToStep', text: '1. Boil the potatoes.\n2. Bake them.' }],
    }
    const html = `<script type="application/ld+json">${JSON.stringify(recipe)}</script>`

    expect(extractStructuredRecipeDataFromHTML(html)?.instructionSections).toEqual([
      { steps: ['Boil the potatoes.', 'Bake them.'] },
    ])
  })

  it('drops overlong cuisine and meal type labels instead of failing the import', async () => {
    const { aiComplete } = await import('@/lib/ai')
    const { extractRecipeWithAI } = await import('./route')

    vi.mocked(aiComplete).mockResolvedValueOnce(JSON.stringify({
      title: 'Smashed Potatoes',
      description: 'Crispy garlic potatoes.',
      servings: 4,
      prepTime: '10 minutes',
      cookTime: '25 minutes',
      totalTime: '55 minutes',
      cuisine: 'Garlic Cuisine, '.repeat(20),
      mealType: 'weeknight meals, '.repeat(20),
      nutrition: { calories: 266, protein: 9, fat: 16, carbs: 19 },
      ingredientSections: [{ section: null, items: ['1 lb potatoes'] }],
      instructionSections: [{ section: null, steps: ['Bake.'] }],
    }))

    const recipe = await extractRecipeWithAI('Recipe content', 'html')

    expect(recipe.title).toBe('Smashed Potatoes')
    expect(recipe.cuisine).toBeNull()
    expect(recipe.mealType).toBeNull()
  })

  it('validates with trusted structured sections when AI omits sections', async () => {
    const { aiComplete } = await import('@/lib/ai')
    const { extractRecipeWithAI } = await import('./route')

    vi.mocked(aiComplete).mockResolvedValueOnce(JSON.stringify({
      title: 'Orzo with Prawns',
      description: 'Orzo and prawns with marinated feta.',
      servings: 4,
      prepTime: '15 minutes',
      cookTime: '30 minutes',
      totalTime: '45 minutes',
      nutrition: {
        calories: 450,
        protein: 20,
        fat: 18,
        carbs: 50,
      },
      ingredientSections: [],
      instructionSections: [],
    }))

    const recipe = await extractRecipeWithAI(
      'Recipe content',
      'html',
      {
        ingredientSections: [{ items: ['200g feta'] }],
        instructionSections: [{ steps: ['Mix the feta.'] }],
      },
    )

    expect(recipe.ingredientSections).toEqual([{ items: ['200g feta'] }])
    expect(recipe.instructionSections).toEqual([{ steps: ['Mix the feta.'] }])
    expect(recipe.description).toBe('Orzo and prawns with marinated feta.')
  })
})
