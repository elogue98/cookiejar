import { describe, expect, it } from 'vitest'
import {
  appendMetricMeasurement,
  appendMetricMeasurementWithAI,
  MetricConversion,
} from './ingredientUnits'

describe('appendMetricMeasurement', () => {
  it('uses grams for cup measurements of rice/grains', () => {
    expect(appendMetricMeasurement('1 cup arborio rice')).toBe('1 cup arborio rice (200 g)')
  })

  it('keeps ml for liquids', () => {
    expect(appendMetricMeasurement('1 cup water')).toBe('1 cup water (240 ml)')
  })

  it('handles unicode fraction quantities', () => {
    expect(appendMetricMeasurement('½ cup sugar')).toBe('½ cup sugar (100 g)')
  })

  it('converts hyphenated ranges', () => {
    expect(appendMetricMeasurement('1-2 cups flour')).toBe('1-2 cups flour (125-250 g)')
  })

  it('leaves tablespoon measurements unchanged', () => {
    expect(appendMetricMeasurement('1 to 2 tablespoons olive oil')).toBe(
      '1 to 2 tablespoons olive oil'
    )
  })
  it('leaves teaspoon measurements unchanged', () => {
    expect(appendMetricMeasurement('2 teaspoons kosher salt')).toBe('2 teaspoons kosher salt')
  })


  it('converts approximate values like 3-ish cups', () => {
    expect(appendMetricMeasurement('3-ish cups chicken broth')).toBe(
      '3-ish cups chicken broth (720 ml)'
    )
  })

  it('adds grams for pounds and ounces', () => {
    expect(appendMetricMeasurement('2 pounds potatoes')).toBe('2 pounds potatoes (907 g)')
    expect(appendMetricMeasurement('8 oz pasta')).toBe('8 oz pasta (227 g)')
  })

  it('preserves bullets and notes', () => {
    expect(appendMetricMeasurement('- 1 cup milk (room temp)')).toBe(
      '- 1 cup milk (room temp) (240 ml)'
    )
  })

  it('skips when metric data already exists', () => {
    const alreadyMetric = '1 cup milk (240 ml)'
    expect(appendMetricMeasurement(alreadyMetric)).toBe(alreadyMetric)
  })

  it('converts sticks of butter to grams', () => {
    expect(appendMetricMeasurement('1 stick butter, melted')).toBe('1 stick butter, melted (113 g)')
  })

  it('converts fluid ounces separately from weight ounces', () => {
    expect(appendMetricMeasurement('4 fl oz cream')).toBe('4 fl oz cream (120 ml)')
  })

  it('uses flour override when cups are mentioned', () => {
    expect(appendMetricMeasurement('2 cups all-purpose flour')).toBe('2 cups all-purpose flour (250 g)')
  })

  it('uses cheese override for cups', () => {
    expect(appendMetricMeasurement('1 cup grated Parmesan cheese')).toBe(
      '1 cup grated Parmesan cheese (100 g)'
    )
  })

  it('uses leafy greens override for cups', () => {
    expect(appendMetricMeasurement('4 cups spinach or kale')).toBe('4 cups spinach or kale (120 g)')
  })

  it.each([
    ['1/2 cup sugar', '100 g'],
    ['1½ cups flour', '188 g'],
    ['1 ½ cups flour', '188 g'],
    ['1-1/2 cups water', '360 ml'],
    ['1.5 cups milk', '360 ml'],
    ['1/2-3/4 cup water', '120-180 ml'],
    ['2 and 1/4 cups flour', '281 g'],
    ['1 1⁄2 cups flour', '188 g'],
  ])('reads the whole quantity in %s', (line, metric) => {
    expect(appendMetricMeasurement(line)).toBe(`${line} (${metric})`)
  })

  it.each([
    ['2 c. baby spinach', '60 g'],
    ['1/2 c. heavy cream', '120 ml'],
    ['1/4 c. freshly grated Parmesan', '25 g'],
    ['1 1/2 c. halved cherry tomatoes', '225 g'],
    ['1 lb. baby potatoes', '454 g'],
  ])('converts abbreviated units in %s', (line, metric) => {
    expect(appendMetricMeasurement(line)).toBe(`${line} (${metric})`)
  })

  it.each([
    ['1 cup almond milk', '240 ml'],
    ['1/2 cup rice vinegar', '120 ml'],
    ['1 cup vegetable or chicken broth', '240 ml'],
    ['1 cup vegetable or canola oil', '240 ml'],
    ['1 cup coconut or olive oil', '240 ml'],
    ['2 cups chicken, beef, or vegetable broth', '480 ml'],
    ['1 cup coconut, almond, or oat milk', '240 ml'],
    ['1 cup tomato or pasta sauce', '240 ml'],
    ['1/2 cup butter or vegetable oil', '113 g'],
    ['4 cups tortilla chips', '960 ml'],
    ['1 cup pumpkin puree', '240 g'],
    ['1 cup pumpkin', '240 ml'],
    ['1 cup cubed pumpkin', '125 g'],
    ['1 cup marshmallow fluff', '240 ml'],
    ['1 cup peach preserves', '240 ml'],
    ['1 cup coconut aminos', '240 ml'],
    ['1 cup instant mashed potato flakes', '86 g'],
    ['1 cup mashed sweet potato', '240 g'],
    ['3 cups Corn Chex', '90 g'],
    ['1 cup chopped green pepper', '150 g'],
    ['1 cup crushed pineapple', '250 g'],
    ['1 cup cauliflower rice', '105 g'],
    ['1 cup couscous', '175 g'],
    ['1 cup oat flour', '90 g'],
    ['1 cup almond paste', '259 g'],
    ['2 cups cubed bread, toasted in butter', '480 ml'],
    ['2 cups croutons, for salad', '480 ml'],
    ['1 cup cherry or grape tomatoes', '150 g'],
    ['1 cup peanut butter', '256 g'],
    ['1 cup butter, softened', '226 g'],
    ['1 cup powdered sugar', '115 g'],
    ['1 cup rolled oats', '90 g'],
    ['1 cup cream cheese', '230 g'],
    ['1 cup chocolate chips', '170 g'],
    ['1 pint cherry tomatoes', '297 g'],
    ['1 cup something unfamiliar', '240 ml'],
  ])('weighs the main ingredient in %s', (line, metric) => {
    expect(appendMetricMeasurement(line)).toBe(`${line} (${metric})`)
  })

  it.each([
    ['1 cup plus 2 tablespoons flour', '141 g'],
    ['1 stick plus 2 tbsp butter', '141 g'],
    ['1 lb 8 oz beef', '680 g'],
    ['1 cup sugar, plus 2 tablespoons for dusting', '200 g'],
    ['1 cup 2% milk', '240 ml'],
  ])('handles combined amounts in %s', (line, metric) => {
    expect(appendMetricMeasurement(line)).toBe(`${line} (${metric})`)
  })

  it.each(['1 stick cinnamon', '2 sticks of lemongrass', '2-8 oz packages cream cheese', '3 cloves garlic', '2 carrots', '4 chicken thighs'])(
    'does not invent a conversion for %s',
    (line) => {
      expect(appendMetricMeasurement(line)).toBe(line)
    },
  )

  it('uses AI fallback when heuristics are unsure', async () => {
    const mockConversion: MetricConversion = {
      metricUnit: 'g',
      ratio: 150,
      confidence: 'high',
      source: 'ai',
    }

    const result = await appendMetricMeasurementWithAI('1 cup mystery mix', {
      aiProvider: async () => mockConversion,
    })

    expect(result).toBe('1 cup mystery mix (150 g)')
  })
})


