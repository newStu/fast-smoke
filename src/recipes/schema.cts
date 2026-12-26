/**
 * 结构化配方库 —— 配方 schema 与校验（场景探测方案 F2，纯函数 node --test 直测）。
 * 配方 = 参数化节点模板：steps 里 selector / 可变值用 `${参数名}` 占位；dataSets 是按字段类型分族的
 * 标准数据表（等价类 / 边界值，expectHint 是提示不是断言）；notes 沉淀坑注记（物化进节点后 AI 不用读注记）。
 * 校验契约（对齐步骤库 validateStepLibrary 的口径）：占位免声明（probe 物化时 selector 占位未代入自动补 null 参数）、
 * minRunnerVersion 是 semver 字符串（引用引擎新 op 的配方做版本门槛）。
 */

import { validateSingleOp, type ValidationError } from '../flowSchema.cjs'
import { isValidVarName } from '../lib/vars.cjs'

export const RECIPE_KIND = 'smoke-recipe'
export const RECIPE_VERSION = 1

/** 配方条目的合法字段（方案 F2 的配方形状） */
const RECIPE_FIELDS = ['id', 'appliesTo', 'scenarioType', 'name', 'intent', 'steps', 'dataSets', 'notes', 'minRunnerVersion', 'fallbackRecipe']

export interface RecipeDataSet {
  name: string
  value: string
  /** 提示不是断言：业务语义仍由 AI / 人拍板 */
  expectHint: string
}

export interface Recipe {
  id: string
  /** 挂的探测模式 id（patterns.cts 的 recipes 引用要能对上） */
  appliesTo: string
  scenarioType: string
  name: string
  intent: string
  /** op 骨架：selector / 可变值用 ${参数名} 占位（占位名 = 参数名） */
  steps: any[]
  dataSets: RecipeDataSet[]
  notes: string[]
  /** 引用引擎新 op 的配方带版本门槛（如 responseOrder / hold 需 ≥0.5.0） */
  minRunnerVersion?: string
  /** 引擎版本不足时的降级配方 id（如 sequence 版 tab 竞争） */
  fallbackRecipe?: string
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function pushError(errors: ValidationError[], path: string, message: string): void {
  errors.push({ path, message })
}

/** 配方里的 ${占位} 名收集（步骤字段扫描，免声明依据） */
function collectPlaceholders(steps: any[]): Set<string> {
  const names = new Set<string>()
  const scan = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(match[1])
    } else if (Array.isArray(value)) {
      value.forEach(scan)
    } else if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        if (key !== 'op') scan(value[key])
      }
    }
  }
  for (const step of steps) scan(step)
  return names
}

const SEMVER_RE = /^\d+\.\d+\.\d+$/

/** 校验单条配方。返回 { ok, errors }。 */
function validateRecipe(recipe: any, pathPrefix = 'recipe'): { ok: boolean, errors: ValidationError[] } {
  const errors: ValidationError[] = []
  if (!isPlainObject(recipe)) {
    pushError(errors, pathPrefix, '配方必须是 JSON 对象')
    return { ok: false, errors }
  }
  for (const key of Object.keys(recipe)) {
    if (!RECIPE_FIELDS.includes(key)) pushError(errors, pathPrefix + '.' + key, '未知字段: ' + key)
  }
  for (const field of ['id', 'appliesTo', 'scenarioType', 'name', 'intent'] as const) {
    if (typeof recipe[field] !== 'string' || !recipe[field].trim()) {
      pushError(errors, pathPrefix + '.' + field, field + ' 必须是非空字符串')
    }
  }
  if (recipe.minRunnerVersion !== undefined && !SEMVER_RE.test(String(recipe.minRunnerVersion))) {
    pushError(errors, pathPrefix + '.minRunnerVersion', 'minRunnerVersion 必须是 x.y.z semver 字符串')
  }
  if (recipe.fallbackRecipe !== undefined && (typeof recipe.fallbackRecipe !== 'string' || !recipe.fallbackRecipe.trim())) {
    pushError(errors, pathPrefix + '.fallbackRecipe', 'fallbackRecipe 必须是非空配方 id')
  }
  if (!Array.isArray(recipe.steps) || recipe.steps.length === 0) {
    pushError(errors, pathPrefix + '.steps', 'steps 必须是非空 op 数组（骨架）')
  } else {
    for (let i = 0; i < recipe.steps.length; i += 1) {
      const result = validateSingleOp(recipe.steps[i], pathPrefix + '.steps[' + i + ']', { allowPlaceholders: true })
      for (const err of result.errors) errors.push(err)
    }
  }
  if (!Array.isArray(recipe.dataSets)) {
    pushError(errors, pathPrefix + '.dataSets', 'dataSets 必须是数组（可为空：纯操作配方没有数据表）')
  } else {
    recipe.dataSets.forEach((set: any, i: number) => {
      const setPath = pathPrefix + '.dataSets[' + i + ']'
      if (!isPlainObject(set)) {
        pushError(errors, setPath, '数据档必须是 { name, value, expectHint }')
        return
      }
      if (typeof set.name !== 'string' || !set.name.trim()) pushError(errors, setPath + '.name', '档名必须是非空字符串')
      if (typeof set.value !== 'string') pushError(errors, setPath + '.value', '档 value 必须是字符串（可为空串）')
      if (typeof set.expectHint !== 'string' || !set.expectHint.trim()) pushError(errors, setPath + '.expectHint', 'expectHint 必须是非空提示（提示不是断言）')
    })
  }
  if (recipe.notes !== undefined && !Array.isArray(recipe.notes)) {
    pushError(errors, pathPrefix + '.notes', 'notes 必须是字符串数组')
  } else if (Array.isArray(recipe.notes)) {
    recipe.notes.forEach((note: unknown, i: number) => {
      if (typeof note !== 'string') pushError(errors, pathPrefix + '.notes[' + i + ']', '注记必须是字符串')
    })
  }
  // 占位名合法性（会被物化成参数名）
  for (const name of collectPlaceholders(Array.isArray(recipe.steps) ? recipe.steps : [])) {
    if (!isValidVarName(name)) pushError(errors, pathPrefix + '.steps', '占位名必须能作变量名: ${' + name + '}')
  }
  return { ok: errors.length === 0, errors }
}

/** 校验整份配方库（数组）。同 id 报错。 */
function validateRecipeLibrary(recipes: unknown, pathPrefix = 'recipeLib'): { ok: boolean, errors: ValidationError[] } {
  const errors: ValidationError[] = []
  if (!Array.isArray(recipes) || recipes.length === 0) {
    pushError(errors, pathPrefix, '配方库必须是非空数组')
    return { ok: false, errors }
  }
  const seen = new Set<string>()
  recipes.forEach((recipe: any, i: number) => {
    const check = validateRecipe(recipe, pathPrefix + '[' + i + ']')
    for (const err of check.errors) errors.push(err)
    if (recipe && typeof recipe.id === 'string') {
      if (seen.has(recipe.id)) pushError(errors, pathPrefix + '[' + i + '].id', '配方 id 重复: ' + recipe.id)
      seen.add(recipe.id)
    }
  })
  // fallbackRecipe 引用存在性
  for (let i = 0; i < recipes.length; i += 1) {
    const recipe = recipes[i]
    if (recipe && typeof recipe.fallbackRecipe === 'string' && !seen.has(recipe.fallbackRecipe)) {
      pushError(errors, pathPrefix + '[' + i + '].fallbackRecipe', '降级配方不存在: ' + recipe.fallbackRecipe)
    }
  }
  return { ok: errors.length === 0, errors }
}

export { validateRecipe, validateRecipeLibrary, collectPlaceholders, RECIPE_FIELDS }
