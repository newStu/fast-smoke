/**
 * 结构化配方库 —— 物化（场景探测方案 F2，纯函数 node --test 直测）：
 * 配方骨架 × probe 探测证据 → 步骤库节点（真实 selector 已代入、首档数据默认、meta.probe 溯源）。
 *
 * 代入契约（方案 F2「实例化契约」）：
 * - `${selector}`：以 probe 该 match 的最终 selector 文本**烘焙进 steps**（不占参数名）；
 * - `${caseValue}`：首档 dataSets.value 作步骤库默认（裸 use 即跑第 1 档；flow 用 use 条目覆盖 caseValue 逐档跑）；
 * - 其余占位：probe 代入不了 → 声明成 null 参数（flow use 条目必须给，展开期显式报缺参不静默）。
 * 产物必须能过步骤库校验并参与合法 flow——回归测试（每条配方 × 桩选择器实例化 → use 引用展开 → validateFlow 零错误）锁。
 */

import { substituteStepParams } from '../lib/vars.cjs'
import { RECIPE_LIBRARY } from './data.cjs'
import type { Recipe } from './schema.cjs'
import type { ProbePattern, ProbeMatch } from '../probe/patterns.cjs'

export interface ProbeNodeIndexEntry {
  name: string
  recipeId: string
  patternId: string
  /** 一句话意图 + 坑注记（节点索引给 AI 读的一行摘要） */
  intent: string
  /** 数据表（逐档跑时 flow use 条目按 name / value 覆盖 caseValue） */
  datasets: Array<{ name: string, value: string, expectHint: string }>
  /** 烘焙的 selector（模式级配方没有 match 时为 null） */
  selector: string | null
  /** 版本门槛注记（引用 0.5.0+ op 的配方） */
  minRunnerVersion?: string
}

export interface MaterializeResult {
  /** kind: smoke-steps 的库本体（直接写 <base>.steps.json） */
  library: { kind: string, version: number, name: string, description: string, steps: Record<string, any> }
  /** 节点索引（写进 probe.json 的 nodes 字段——AI 只读索引不读配方散文） */
  nodes: ProbeNodeIndexEntry[]
}

const RECIPE_MAP: Map<string, Recipe> = new Map(RECIPE_LIBRARY.map((recipe) => [recipe.id, recipe]))

const PLACEHOLDER_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 物化主入口。patterns 的每条模式 × 挂的每条配方 × 每个匹配 → 一个节点（模式级配方无 match 也物化一个，
 * 供 AI 手补选择器后引用）。全库统一序号保证节点名唯一。
 */
function materializeProbeRecipes(patterns: ProbePattern[]): MaterializeResult {
  const steps: Record<string, any> = {}
  const nodes: ProbeNodeIndexEntry[] = []
  let seq = 0
  for (const pattern of patterns) {
    for (const recipeId of pattern.recipes) {
      const recipe = RECIPE_MAP.get(recipeId)
      if (!recipe) continue // patterns 引用了配方库没有的 id（防漂移测试会抓，这里跳过不炸探测）
      const matches: Array<ProbeMatch | null> = pattern.matches.length ? pattern.matches.slice(0, 8) : [null]
      for (const match of matches) {
        seq += 1
        const nodeName = 'probe-' + recipe.id + '-' + seq
        // 代入：${selector} 烘焙；${caseValue} 首档默认；其余占位进 params（null = flow 必须给）
        const params: Record<string, string | null> = {}
        const firstDataset = recipe.dataSets.length ? recipe.dataSets[0] : null
        // match 为 null（模式级配方，probe 无可代入元素）：${selector} 不烘焙、保留占位声明 null 参数
        const baked: Record<string, string> = match ? { selector: match.selector } : {}
        const template = recipe.steps.map((op: any) => substituteStepParams(op, baked))
        // 扫代入后仍存的占位 → 声明参数
        const remaining = new Set<string>()
        const scan = (value: unknown): void => {
          if (typeof value === 'string') {
            for (const m of value.matchAll(PLACEHOLDER_RE)) remaining.add(m[1])
          } else if (Array.isArray(value)) {
            value.forEach(scan)
          } else if (isPlainObject(value)) {
            for (const key of Object.keys(value)) {
              if (key !== 'op') scan(value[key])
            }
          }
        }
        for (const op of template) scan(op)
        for (const name of remaining) {
          if (name === 'caseValue' && firstDataset) params.caseValue = firstDataset.value
          else params[name] = null
        }
        const descriptionParts = [recipe.intent]
        if (recipe.minRunnerVersion) descriptionParts.push('需 fast-smoke ≥' + recipe.minRunnerVersion + '（缺了用降级配方 ' + (recipe.fallbackRecipe || '无') + '）')
        if (Array.isArray(recipe.notes) && recipe.notes.length) descriptionParts.push('坑：' + recipe.notes.join('；'))
        steps[nodeName] = {
          description: descriptionParts.join('｜'),
          params,
          meta: { probe: { recipeId: recipe.id, patternId: pattern.id, selector: match ? match.selector : null } },
          steps: template,
        }
        nodes.push({
          name: nodeName,
          recipeId: recipe.id,
          patternId: pattern.id,
          intent: recipe.intent,
          datasets: recipe.dataSets.map((set) => ({ name: set.name, value: set.value, expectHint: set.expectHint })),
          selector: match ? match.selector : null,
          ...(recipe.minRunnerVersion ? { minRunnerVersion: recipe.minRunnerVersion } : {}),
        })
      }
    }
  }
  return {
    library: {
      kind: 'smoke-steps',
      version: 1,
      name: 'probe-materialized',
      description: 'probe 物化节点库（场景探测方案 F2）：probe-<配方id>-<序号>，真实 selector 已代入；AI 按节点索引组合 use 序列',
      steps,
    },
    nodes,
  }
}

export { materializeProbeRecipes, RECIPE_MAP }
