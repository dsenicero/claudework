(globalThis.__glFixtureLog ||= []).push('nosemi')
// Semicolon-free style: the bundler must find where each export declaration ends (ASI).
import { add } from './math.js'

const source = { alpha: 1, beta: { deep: 2 }, list: [10, 20, undefined, 40, 50], 'quoted key': 7 }
export const { alpha, beta: { deep: beta }, list: [first, , second = 99, ...rest], ['quoted key']: quoted, missing = 'dflt' } = source
export const one = 1, two = add(one, one),
  three = two + one
let hidden = 5, alsoHidden = 6
export var legacy = hidden + alsoHidden
export const nosemi = () => [one, two, three].map((v) => v * 2)
const re = /=> export const fake = 1, alsoFake = 2/
export const reSource = re.source
export const fn = function named() { return 'fn' }
function notExported() { return hidden }
export const viaHelper = notExported()
