/**
 * 并回内容的注入与对账。**只走一条路：主会话下一次起轮时 `agent/pre-step` 注入**
 * （延迟注入，设计稿 §5.1）。
 *
 * 热路径约定：每个会话每个 step 都会走一遍 pre-step；没有 pending 的会话必须零 I/O、
 * 零动态 import、直接放行（`checkout.pendingMergesFor` 只查内存 Map）。
 *
 * `@deepseek-ai/dsh-llm` 只做**懒加载 + 缓存**：
 *   · 不用静态 import —— 插件被用 `link:` 链接安装在 profile 里时，只有 `package.json`
 *     声明了 peer 才由宿主的运行时解析供应；而且离线单测在 plain node 里跑，静态 import
 *     失败会把整个模块拖挂。
 *   · 不可用时 pre-step 放行不注入；`/branch/merge` 在登记 pending 之前调
 *     `probeMergeInject()`，不可用直接 503 `merge/inject-unavailable`（lead 已确认）。
 *   · **不自行降级成普通用户消息**（方案 C 需用户确认，未批准）。
 */
import { textOf } from './outline.js'

/** 一次并回最多选几个节点（UI 超出的禁用并说明）。 */
export const MERGE_MAX_NODES = 20
/** 注入文本总长度上限（含头尾模板）。 */
export const MERGE_MAX_CHARS = 24000
/** 单个节点结论文本上限。 */
export const MERGE_NODE_MAX_CHARS = 6000
/** 注入文本的 source.kind（对账与日志识别用）。 */
export const MERGE_SOURCE_KIND = 'plugin:chat-tree'
/** 文本末尾的 marker 前缀，用来在主会话日志里认出这条注入。 */
export const MERGE_MARKER_PREFIX = 'chat-tree:merge'
const TRUNCATED = '（已截断）'

/** 懒加载缓存的宿主 LLM 模块。 */
let llmModulePromise

/**
 * 默认的 `@deepseek-ai/dsh-llm` 加载器（动态 import，成功结果缓存）。
 * @returns 模块 promise
 */
function defaultLoadLlm() {
	if (!llmModulePromise) {
		llmModulePromise = import('@deepseek-ai/dsh-llm').catch((error) => {
			llmModulePromise = undefined
			throw error
		})
	}
	return llmModulePromise
}

/**
 * 探测注入能力：`createUserMessage` 能不能拿到。
 * `/branch/merge` 在写 pending 前调用；false 时路由返回 503 `merge/inject-unavailable`。
 * @param loadLlm - 测试可替换的加载器
 * @returns 是否可用
 */
export async function probeMergeInject(loadLlm = defaultLoadLlm) {
	try {
		const llm = await loadLlm()
		return typeof llm?.createUserMessage === 'function'
	} catch {
		return false
	}
}

/**
 * 把选中的轮次裁成一个节点的正文：空白归一 + 单节点限额。
 * @param text - 原始结论文本
 * @returns 裁剪后的文本（可能带「（已截断）」）
 */
function clipNode(text) {
	const raw = String(text ?? '').trim()
	if (raw.length <= MERGE_NODE_MAX_CHARS) return raw
	return raw.slice(0, MERGE_NODE_MAX_CHARS - TRUNCATED.length) + TRUNCATED
}

/**
 * 组装注入正文（设计稿 §5.2 模板 + 限额）。存进 `merges[id].text` 的就是这份文本，
 * 保证「面板里看到的」和「实际注入的」是同一份。
 * @param branch - 分支记录（至少 id/cutTurn/cutSeq/question；可带 title）
 * @param selectedTurns - `[{ turn, text }]`，选中的分支局部轮次与结论文本
 * @param options - `{ mergeId }`，写进末尾 marker 行
 * @returns 注入文本
 */
export function buildMergeText(branch, selectedTurns, options = {}) {
	const title = String(branch.title ?? branch.question ?? '').trim() || branch.id
	const header = [
		'【分支并回 · dsh-chat-tree】',
		`来源：会话「${title}」（${branch.id}）`,
		`切点：主会话第 ${branch.cutTurn} 轮回答末尾（seq ${branch.cutSeq}）`,
		`分支追问：${String(branch.question ?? '').trim()}`,
		'以下是该分支中由用户选中并回主线的结论（未选中的节点已丢弃，不在此列）：',
	].join('\n')
	const footerLines = ['请把以上内容当作已确认的上下文，不要重复回答分支里已经回答过的问题。']
	if (typeof options.mergeId === 'string' && options.mergeId.length > 0) {
		footerLines.push(`<!-- ${MERGE_MARKER_PREFIX}:${options.mergeId} -->`)
	}
	const footer = footerLines.join('\n')

	const seen = new Set()
	const turns = (Array.isArray(selectedTurns) ? selectedTurns : [])
		.filter((item) => item !== null && typeof item === 'object' && Number.isFinite(item.turn))
		.map((item) => ({ turn: item.turn, text: clipNode(item.text) }))
		.filter((item) => {
			if (seen.has(item.turn)) return false
			seen.add(item.turn)
			return true
		})
		.sort((a, b) => a.turn - b.turn)

	let body = ''
	let budget = MERGE_MAX_CHARS - header.length - footer.length - 2 // 2：header 与正文、正文与 footer 之间各一个换行
	for (const item of turns) {
		if (budget <= 0) break
		const section = `### 分支第 ${item.turn} 轮\n${item.text}`
		if (section.length + 2 <= budget) {
			body += (body.length > 0 ? '\n\n' : '') + section
			budget -= section.length + 2
		} else {
			const room = budget - TRUNCATED.length - 2
			if (room > 0) body += (body.length > 0 ? '\n\n' : '') + section.slice(0, room) + TRUNCATED
			break
		}
	}
	return `${header}\n\n${body}\n\n${footer}`
}

/**
 * 从子会话事件里取某一轮**最后一条**助手消息的结论文本。
 * 块的字段名按设计稿：`data.message.content`，同时兼容 `data.content`（P8 核过后收口）。
 * @param events - 会话事件数组
 * @param turn - 分支局部轮次号
 * @returns 结论文本；没有文本返回 undefined
 */
export function extractTurnConclusion(events, turn) {
	if (!Array.isArray(events)) return undefined
	let currentTurn
	let last
	let completed = false
	for (const event of events) {
		if (!event) continue
		const explicitTurn = event.data?.turn ?? event.turn
		if (event.type === 'turn/start') {
			if (explicitTurn !== undefined) currentTurn = explicitTurn
			continue
		}
		const eventTurn = explicitTurn ?? currentTurn
		if (event.type === 'assistant/message') {
			if (eventTurn === turn) last = event
		} else if (event.type === 'turn/end') {
			// 只认 completed：aborted/error/interrupted 都是半截答案，0.2 宿主 fork 补的
			// forked 合成 turn/end 也一样不算答完（轮廓里 done 的判定同此）。
			if (eventTurn === turn) completed = event.data?.reason?.kind === 'completed'
		}
	}
	if (last === undefined || !completed) return undefined
	const content = last.data?.message?.content ?? last.data?.content
	if (!Array.isArray(content)) return undefined
	const pieces = []
	for (const block of content) {
		if (block && block.type === 'text' && typeof block.text === 'string') pieces.push(block.text)
	}
	if (pieces.length === 0) return undefined
	const text = pieces.join('\n').trim()
	return text.length > 0 ? text : undefined
}

/**
 * 从 payload 里认会话 id（P3 待隔离实例确认；按最可能到最保守的顺序取）。
 * @param payload - `agent/pre-step` 的 payload
 * @returns 会话 id 或 undefined
 */
export function sessionIdOf(payload) {
	const agent = payload?.agent
	const id = agent?.session?.id ?? agent?.id ?? payload?.sessionId
	return typeof id === 'string' && id.length > 0 ? id : undefined
}

/**
 * 注册 `agent/pre-step` 注入器。在 `ctx.effect` 里注册，随插件停用一起消失。
 * @param ctx - 插件 context（需要 ctx.on / ctx.effect）
 * @param deps - `{ checkout, logger?, loadLlm? }`
 * @returns ctx.effect 的返回值
 */
export function registerMergeInject(ctx, { checkout, logger = ctx?.logger, loadLlm = defaultLoadLlm } = {}) {
	return ctx.effect(() => {
		const handler = async (payload, next) => {
			const decision = await next()
			if (!decision || decision.kind !== 'enter') return decision
			const sessionId = sessionIdOf(payload)
			if (sessionId === undefined) return decision
			const pending = checkout.pendingMergesFor(sessionId)
			if (pending.length === 0) return decision
			// P3 断言：只注入目标会话就是本会话的记录；对不上只警告、不注入
			const usable = []
			for (const merge of pending) {
				if (merge.target === sessionId) usable.push(merge)
				else logger?.warn?.(`dsh-chat-tree: 并回 ${merge.id} 的目标是 ${merge.target}，不属于 ${sessionId}，跳过注入`)
			}
			if (usable.length === 0) return decision
			let llm
			try {
				llm = await loadLlm()
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 注入库不可用，放行不注入（${error?.message ?? error}）`)
				return decision
			}
			const createUserMessage = llm?.createUserMessage
			if (typeof createUserMessage !== 'function') {
				logger?.warn?.('dsh-chat-tree: dsh-llm 没有 createUserMessage，放行不注入')
				return decision
			}
			let injections
			try {
				injections = usable.map((merge) =>
					createUserMessage({
						content: [{ type: 'text', text: merge.text }],
						source: { kind: MERGE_SOURCE_KIND, form: 'merge', mergeId: merge.id },
					}),
				)
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 组装并回消息失败，放行不注入（${error?.message ?? error}）`)
				return decision
			}
			let saved = true
			try {
				saved = await checkout.markConsumed(usable.map((merge) => merge.id))
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 并回消费状态落盘失败（${error?.message ?? error}）`)
				saved = false
			}
			if (saved === false) logger?.warn?.('dsh-chat-tree: 并回消费状态没落盘，仍注入；等日志对账补标记')
			const messages = Array.isArray(decision.messages) ? decision.messages : []
			return { ...decision, messages: [...injections, ...messages] }
		}
		const off = ctx.on('agent/pre-step', handler)
		return () => {
			if (typeof off === 'function') off()
		}
	}, 'dsh-chat-tree: 并回内容注入')
}

/**
 * 在主会话事件里认出并回注入消息：`source.kind` 或正文末尾 marker 任一命中即可。
 * @param event - 一条事件
 * @returns mergeId 或 undefined
 */
function mergeIdOf(event) {
	if (!event || event.type !== 'user/message') return undefined
	const data = event.data || {}
	const source = data.source
	if (source && source.kind === MERGE_SOURCE_KIND && typeof source.mergeId === 'string' && source.mergeId.length > 0) {
		return source.mergeId
	}
	const text = textOf(data)
	if (text.length === 0) return undefined
	const match = new RegExp(`<!--\\s*${MERGE_MARKER_PREFIX}:([^\\s>]+)\\s*-->`).exec(text)
	return match ? match[1] : undefined
}

/**
 * 日志对账：主会话日志里出现了注入消息，就把 overlay 里的 `consumedAt` / `mainSeq` 补上。
 * **日志是唯一真相**，overlay 只是索引。幂等：已对上的记录不再写盘。
 * @param checkout - 账本
 * @param targetId - 主会话 id
 * @param events - 主会话事件数组
 * @param logger - 可选日志器
 * @returns 本次补上的 mergeId 列表
 */
export async function reconcileMerges(checkout, targetId, events, logger) {
	if (!Array.isArray(events)) return []
	const seen = new Map()
	for (const event of events) {
		const mergeId = mergeIdOf(event)
		if (mergeId === undefined || typeof event.seq !== 'number') continue
		const previous = seen.get(mergeId)
		if (previous === undefined || event.seq < previous) seen.set(mergeId, event.seq)
	}
	if (seen.size === 0) return []
	const merges = checkout.read().merges
	const touched = []
	for (const [mergeId, seq] of seen) {
		const merge = merges[mergeId]
		if (merge === undefined || merge.target !== targetId) continue
		if (merge.consumedAt != null && merge.mainSeq === seq) continue
		if (merge.consumedAt != null && merge.mainSeq != null) continue
		try {
			await checkout.markConsumed([mergeId], seq)
			touched.push(mergeId)
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 并回对账写盘失败 ${mergeId}（${error?.message ?? error}）`)
		}
	}
	return touched
}

/**
 * `/outlines` 入口调用的对账：只扫「还可能要补」的目标会话（有未消费或没 mainSeq 的 merge）。
 * 读失败只 warn，不影响大纲返回。
 * @param ctx - 插件 context（需要 sessionPersistence）
 * @param checkout - 账本
 * @param logger - 可选日志器
 * @returns 补上的 mergeId 列表
 */
export async function reconcileOutlines(ctx, checkout, logger) {
	const merges = checkout.read().merges
	const targets = new Set()
	for (const merge of Object.values(merges)) {
		if (typeof merge?.target !== 'string') continue
		if (merge.consumedAt == null || merge.mainSeq == null) targets.add(merge.target)
	}
	const touched = []
	for (const targetId of targets) {
		try {
			const handle = await ctx.sessionPersistence.open(targetId, 'read')
			try {
				const { events } = await handle.read()
				touched.push(...(await reconcileMerges(checkout, targetId, events, logger)))
			} finally {
				await handle.close?.()
			}
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 并回对账读主会话 ${targetId} 失败（${error?.message ?? error}）`)
		}
	}
	return touched
}
