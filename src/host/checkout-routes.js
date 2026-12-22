/**
 * 追问分支（checkout）与并回 / 丢弃 / 重新打开的路由处理。
 *
 * 路由外壳（鉴权、POST 只收 JSON、64 KiB 上限、出错 `{error}`）全在 `http.js` 的
 * `route()` 里；这里只做业务，出错抛 `HttpError(status, code)`。错误体里的字符串就是
 * 设计稿 §4.4 的 code（例如 `checkout/turn-not-complete`），人类可读文案由客户端按前缀生成。
 *
 * 所有写操作都走 `checkout` 账本（branches.json），**不碰 `shape.json`**。
 */
import { randomUUID } from 'node:crypto'
import { HttpError } from './http.js'
import { StaleError } from './checkout.js'
import { foldOutline } from './outline.js'
import { isSubagentFork } from './fork-kind.js'
import { lineage } from './lineage.js'
import { statusProbe } from './rewind.js'
import { graft, isClaudeSession } from './graft.js'
import { scheduleGraftRetry } from './adopt.js'
import { MERGE_MAX_NODES, buildMergeText, extractTurnConclusion, probeMergeInject } from './merge-inject.js'

/** 追问文本上限。 */
export const QUESTION_MAX_CHARS = 8000
/** requestId 上限。 */
export const REQUEST_ID_MAX_CHARS = 64
/** 引用文本上限。 */
export const QUOTE_MAX_CHARS = 8000

/** 400：请求体形状不对。上下文写进日志，响应体只放 code。 */
function badRequest(logger, detail) {
	if (detail !== undefined) logger?.warn?.(`dsh-chat-tree: 请求体不合法（${detail}）`)
	return new HttpError(400, 'checkout/bad-request')
}

/**
 * 把切点之前的 Agent Teams 选择原样带进子会话。
 *
 * 原生 fork 只复制事件和 seed 边界：`team/mode` 是继承事件，投影会按
 * `inheritedEventCount` 忽略它；而 DSH 的 defaultEnabled 只对 startup 会话生效，
 * 追问分支不是 startup，于是团队工具消失。子会话的历史里又留着一堆
 * team_task_* 调用，下一轮请求就成了「工具声明里没有、历史里却调过」，
 * 某些兼容网关（如 hualong-ai）会直接回 400 invalid_request_error。
 */
async function restoreTeamMode(ctx, { events, atSeq, inheritedFrom, handle, childId, logger }) {
	let enabled
	for (const event of events) {
		if (event?.seq > atSeq) break
		if (event?.seq < inheritedFrom) continue
		if (event?.type === 'team/mode') enabled = event?.data?.enabled === true
	}
	if (enabled === undefined) return
	const teams = typeof ctx.get === 'function' ? ctx.get('agentTeams') : undefined
	const child = handle?.agent ?? handle
	if (teams === undefined || typeof teams.setEnabled !== 'function' || child === undefined) {
		logger?.warn?.(`dsh-chat-tree: 子会话 ${childId} 没恢复 Agent Teams（宿主没有 agentTeams 服务）`)
		return
	}
	try {
		await teams.setEnabled(child, enabled)
	} catch (error) {
		logger?.warn?.(`dsh-chat-tree: 子会话 ${childId} 没恢复 Agent Teams（${String(error?.message ?? error)}）`)
	}
}

/**
 * 建追问子会话：与原生的 fork 等价，但 header 里直接写上 parentSession。
 *
 * 宿主原生 `sessionController.fork` 不写 `parentSession`；而 DSH 自己又把
 * `parentSession` 当成「子智能体」标记来拼会话列表 —— 之后补写会导致
 * 磁盘 header 与内存 header 不一致、`/api/session/list` 直接报错。
 * billion-context 的 DSH 插件还依赖 `isSeeded && parentSession` 认一条 fork
 * 会话并继承父会话的压缩态（#4215），缺了它就超模型窗口。
 * 所以不走「先 fork 再补写」，按宿主同样的步骤自己建：seed 前缀 + 每个字段
 * 与原生 fork 对齐，只多写 parentSession。任何一步做不了就返回 undefined，
 * 由调用方回退到原生 fork。
 * @returns 子会话 id；失败时 undefined
 */
async function forkChild(ctx, { sessionId, events, atSeq, logger }) {
	const controller = ctx.sessionController
	const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
	const agents = ctx.agents
	const apiAgents = controller?.agents
	const defaultModel = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined
	const canCustom =
		query !== undefined &&
		typeof query.observeSession === 'function' &&
		agents !== undefined &&
		typeof agents.create === 'function' &&
		apiAgents !== undefined &&
		typeof apiAgents.composeAgent === 'function' &&
		typeof apiAgents.presetForObservation === 'function' &&
		defaultModel !== undefined &&
		typeof defaultModel.currentSelection === 'function'

	if (canCustom) {
		let observation
		let childId
		let created = false
		try {
			observation = await query.observeSession(sessionId)
			const boundaryIndex = observation.events?.findIndex?.((event) => event?.seq === atSeq) ?? -1
			if (boundaryIndex < 0) throw new Error(`边界事件 ${atSeq} 不存在`)
			const seed = observation.events.slice(0, boundaryIndex + 1)
			seed.push({
				type: 'session/end-seed',
				seq: atSeq + 1,
				time: observation.events[boundaryIndex].time,
				data: { inherited: true },
			})
			const composition = await apiAgents.composeAgent(apiAgents.presetForObservation(observation))
			const selection = defaultModel.currentSelection()
			childId = `session-${randomUUID()}`
			const handle = await agents.create({
				sessionId: childId,
				seed,
				inheritedEventCount: atSeq + 1,
				meta: {
					...(observation.header.cwd === undefined ? {} : { cwd: observation.header.cwd }),
					parentSession: sessionId,
					isSeeded: true,
					...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
				},
				agentOptions: { provider: selection.provider, model: selection.model },
				setup: composition.setup,
			})
			created = true
			await restoreTeamMode(ctx, {
				events: seed,
				atSeq,
				inheritedFrom: observation.inheritedEventCount ?? 0,
				handle,
				childId,
				logger,
			})
			const workspaces = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry')?.list?.() ?? [] : []
			const workspace = workspaces.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId))
			if (workspace !== undefined && typeof workspace.attachSession === 'function') {
				try {
					await workspace.attachSession(childId)
				} catch (error) {
					logger?.warn?.(`dsh-chat-tree: 子会话没挂上工作区 ${childId}（${String(error?.message ?? error)}）`)
				}
			}
			return childId
		} catch (error) {
			if (created && typeof childId === 'string') return childId
			logger?.warn?.(`dsh-chat-tree: 自定义 fork 失败 ${sessionId}（${String(error?.message ?? error)}）`)
		} finally {
			try {
				observation?.[Symbol.dispose]?.()
			} catch {
				/* 关观察句柄失败不影响结果 */
			}
		}
	}

	if (controller === undefined || typeof controller.fork !== 'function') {
		logger?.warn?.('dsh-chat-tree: sessionController.fork 不可用，无法建追问分支')
		return undefined
	}
	try {
		const forked = await controller.fork({ sessionId, atSeq })
		return forked?.sessionId
	} catch (error) {
		logger?.warn?.(`dsh-chat-tree: fork 失败 ${sessionId}（${String(error?.code ?? error?.message ?? error)}）`)
		return undefined
	}
}

/** 非空字符串且不超过上限。 */
function isText(value, max) {
	return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

/** 非负安全整数。 */
function isNonNegInt(value) {
	return Number.isSafeInteger(value) && value >= 0
}

/** 把选中文字写成 Markdown 引用块，再附上追问。 */
export function quotePromptText(quote, question) {
	const body = quote.split(/\r?\n/).map((line) => (line === '' ? '>' : `> ${line}`)).join('\n')
	return `${body}\n\n${question}`
}

/** 读一个会话的全部事件（只读句柄，照 outlineOf 的开合方式）。 */
async function readEvents(ctx, sessionId) {
	const handle = await ctx.sessionPersistence.open(sessionId, 'read')
	try {
		const result = await handle.read()
		return Array.isArray(result?.events) ? result.events : []
	} finally {
		await handle?.close?.().catch?.(() => {})
	}
}

/** 分支局部可并回轮次号：非继承、未撤回、且 `turn/end` reason 为 completed。 */
function localTurnsOf(events) {
	const outline = foldOutline(events)
	return outline.turns
		.filter((entry) => entry !== null && entry.inherited !== true && entry.rewound !== true && entry.done === true && Number.isSafeInteger(entry.turn))
		.map((entry) => entry.turn)
}

/**
 * 建路由处理函数。
 * @param ctx - 插件 context（需要 sessionPersistence / sessionController / agents）
 * @param deps - `{ checkout, logger?, loadLlm?, graft?, scheduleGraftRetry?, isClaudeSession?, now?, newId? }`
 * @returns `{checkout, quoteAsk, resend, mergeBranch, discardBranch, reopenBranch}`
 */
export function createCheckoutRoutes(ctx, deps) {
	const checkout = deps.checkout
	const logger = deps.logger ?? ctx?.logger
	const loadLlm = deps.loadLlm
	const graftFn = deps.graft ?? graft
	const scheduleGraftRetryFn = deps.scheduleGraftRetry ?? scheduleGraftRetry
	const isClaudeFn = deps.isClaudeSession ?? isClaudeSession
	const now = deps.now ?? (() => new Date().toISOString())
	const newId = deps.newId ?? (() => randomUUID())
	const status = statusProbe(ctx)
	// 同 requestId 的在途建分支任务：并发双击/重试共享一次 fork/prompt，
	// 避免各建一条分支（后面那条还会因为 childId 冲突写盘失败）。
	const inflightCheckouts = new Map()
	const inflightQuotes = new Map()
	const turnLocks = new Map()

	/** 写盘失败统一回 500；日志留原始错误。 */
	const writeFailed = (what, error) => {
		logger?.warn?.(`dsh-chat-tree: ${what}失败（${String(error?.message ?? error)}）`)
		return new HttpError(500, 'checkout/overlay-write-failed')
	}

	/**
	 * POST /checkout：建追问分支。九步顺序不可换（设计稿 §4.2）。
	 * @param body - `{sessionId, anchorSeq, question, requestId}`
	 * @returns `{branch, deduped?, warning?}`
	 */
	async function checkoutRoute(body) {
		if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest(logger, 'body 不是对象')
		const { sessionId, anchorSeq, question, requestId } = body
		if (!isText(sessionId, 4096)) throw badRequest(logger, 'sessionId')
		if (!isNonNegInt(anchorSeq)) throw badRequest(logger, 'anchorSeq')
		if (!isText(question, QUESTION_MAX_CHARS)) throw badRequest(logger, 'question')
		if (!isText(requestId, REQUEST_ID_MAX_CHARS)) throw badRequest(logger, 'requestId')

		const running = inflightCheckouts.get(requestId)
		if (running !== undefined) return running
		const task = executeCheckout({ sessionId, anchorSeq, question, requestId }).finally(() => {
			if (inflightCheckouts.get(requestId) === task) inflightCheckouts.delete(requestId)
		})
		inflightCheckouts.set(requestId, task)
		return task
	}

	/** 真正执行建分支九步（同一 requestId 的并发请求共用同一份任务）。 */
	async function executeCheckout({ sessionId, anchorSeq, question, requestId }) {
		// 2. 幂等：同一个 requestId 直接给回已有分支（哪怕父会话已经变了）。
		const existing = checkout.branchByRequestId(requestId)
		if (existing !== undefined) return { branch: existing, deduped: true }

		// 3. 读父会话日志（只读，不读旁车）。
		const snapshots = await ctx.sessionPersistence.list()
		const snapshot = Array.isArray(snapshots) ? snapshots.find((item) => item?.header?.id === sessionId) : undefined
		if (snapshot === undefined) throw new HttpError(404, 'checkout/session-not-found')
		const header = snapshot.header
		let events
		try {
			events = await readEvents(ctx, sessionId)
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 读父会话日志失败 ${sessionId}（${String(error?.message ?? error)}）`)
			throw new HttpError(404, 'checkout/session-not-found')
		}
		const outline = foldOutline(events)
		const end = events.find((event) => event !== null && typeof event === 'object' && event.type === 'turn/end' && typeof event.seq === 'number' && event.seq >= anchorSeq)
		if (end === undefined) {
			// 切点所在的那一轮还在输出（没有 turn/end）：明确说「没答完」，不是日志里找不到锚点。
			const pending = outline.turns.find(
				(entry) => entry !== null && typeof entry === 'object' && Number.isSafeInteger(entry.seq) && entry.seq <= anchorSeq && (entry.endSeq === undefined || anchorSeq <= entry.endSeq),
			)
			if (pending !== undefined && pending.done !== true) throw new HttpError(409, 'checkout/turn-not-complete')
			throw new HttpError(409, 'checkout/anchor-not-found')
		}
		const cutTurn = end.data?.turn ?? end.turn
		if (!Number.isSafeInteger(cutTurn) || cutTurn < 1) throw new HttpError(409, 'checkout/anchor-not-found')
		if (end.data?.reason?.kind !== 'completed') throw new HttpError(409, 'checkout/turn-not-complete')
		if (extractTurnConclusion(events, cutTurn) === undefined) throw new HttpError(409, 'checkout/no-answer')
		const turnEntry = outline.turns.find((entry) => entry.turn === cutTurn)
		if (turnEntry?.rewound === true) throw new HttpError(409, 'checkout/turn-rewound')
		// 继承来的轮次不属于当前会话，不能拿它的回答当切点；自己在本分支里问出来的轮次可以继续开追问。
		if (turnEntry?.inherited === true) throw new HttpError(409, 'checkout/parent-is-branch')

		// 4. 门禁。父会话可以继续在跑：只要求切点轮已经答完（第 3 步已校验）。
		//    追问分支里允许继续追问（嵌套分支），只要切点是它自己的轮次。
		if (isSubagentFork(header)) throw new HttpError(409, 'checkout/parent-is-subagent')

		// 5. 建 fork 子会话（带上 parentSession，bili 继承压缩态用）。
		const controller = ctx.sessionController
		let atSeq = end.seq
		const childId = await forkChild(ctx, { sessionId, events, atSeq, logger })
		if (typeof childId !== 'string' || childId.length === 0) {
			logger?.warn?.(`dsh-chat-tree: fork 没返回 sessionId（${sessionId}）`)
			throw new HttpError(502, 'checkout/fork-failed')
		}

		// 6. 写 overlay（必须在 prompt 之前；写失败不删子会话）。
		const createdAt = now()
		try {
			await checkout.addBranch({
				id: childId,
				parent: sessionId,
				cutSeq: atSeq,
				cutTurn,
				question,
				requestId,
				questionSent: false,
				status: 'open',
				createdAt,
				nodes: {},
				history: [],
			})
			lineage.set(childId, sessionId)
		} catch (error) {
			throw writeFailed(`写分支账本 ${childId} `, error)
		}

		// 7. 补跑 graft（dsh-claude 用户；必须在 prompt 之前）。
		let warning
		let graftResult
		if (isClaudeFn(sessionId)) {
			let result
			try {
				result = graftFn(childId, sessionId, cutTurn, (id) => status(id) !== 'idle')
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 补接上下文异常 ${childId}（${String(error?.message ?? error)}）`)
				result = { grafted: false, reason: 'bad-request' }
			}
			graftResult = result
			const ok =
				result?.grafted === true ||
				result?.reason === 'native-context-is-enough' ||
				result?.reason === 'child-already-bound'
			if (!ok) {
				if (result?.reason === 'parent-busy') {
					try {
						scheduleGraftRetryFn(ctx, childId, sessionId, cutTurn)
					} catch (error) {
						logger?.warn?.(`dsh-chat-tree: 排补接重试失败 ${childId}（${String(error?.message ?? error)}）`)
					}
				} else {
					logger?.warn?.(`dsh-chat-tree: 追问分支没接上上下文 ${childId}（${String(result?.reason ?? 'unknown')}）`)
					warning = 'checkout/graft-skipped'
				}
			}
		}

		// 8. 注入追问；失败仍 200 + warning。
		let promptOk = false
		try {
			if (controller === undefined || typeof controller.prompt !== 'function') throw new Error('sessionController.prompt 不可用')
			await controller.prompt(
				{
					requestId,
					sessionId: childId,
					mode: 'queue',
					content: [{ type: 'text', text: question }],
				},
				new AbortController().signal,
			)
			promptOk = true
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 追问没发出去 ${childId}（${String(error?.code ?? error?.message ?? error)}）`)
			warning = 'checkout/prompt-failed'
		}
		if (promptOk) {
			try {
				await checkout.updateBranch(childId, { questionSent: true })
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 记 questionSent 失败 ${childId}（${String(error?.message ?? error)}）`)
			}
		}

		// 9. 不等回答。
		let branch = checkout.getBranch(childId)
		if (branch !== undefined && graftResult !== undefined) branch = Object.assign({}, branch, { graft: graftResult })
		return { branch, ...(warning !== undefined ? { warning } : {}) }
	}

	/**
	 * POST /checkout/resend：追问没发出时重发（幂等：已发出就不再发）。
	 * @param body - `{branchId, requestId}`
	 * @returns `{branch, warning?}`
	 */
	async function resend(body) {
		if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest(logger, 'body 不是对象')
		const { branchId, requestId } = body
		if (!isText(branchId, 4096)) throw badRequest(logger, 'branchId')
		if (!isText(requestId, REQUEST_ID_MAX_CHARS)) throw badRequest(logger, 'requestId')
		const branch = checkout.getBranch(branchId)
		if (branch === undefined) throw new HttpError(404, 'checkout/branch-not-found')
		if (branch.requestId !== requestId) throw badRequest(logger, 'requestId 与该分支不一致')
		if (branch.status !== 'open') throw new HttpError(409, 'merge/branch-closed')
		if (branch.questionSent === true) return { branch }

		const controller = ctx.sessionController
		let warning
		let promptOk = false
		try {
			if (controller === undefined || typeof controller.prompt !== 'function') throw new Error('sessionController.prompt 不可用')
			await controller.prompt(
				{
					requestId,
					sessionId: branchId,
					mode: 'queue',
					content: [{ type: 'text', text: branch.question }],
				},
				new AbortController().signal,
			)
			promptOk = true
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 重发追问失败 ${branchId}（${String(error?.code ?? error?.message ?? error)}）`)
			warning = 'checkout/prompt-failed'
		}
		// prompt 已发出但状态没写进去：不能再报 prompt-failed（前端会以为没发出而让用户再点重发）
		if (promptOk) {
			try {
				await checkout.updateBranch(branchId, { questionSent: true })
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 记 questionSent 失败 ${branchId}（${String(error?.message ?? error)}）`)
			}
		}
		const updated = checkout.getBranch(branchId) ?? branch
		return { branch: updated, ...(warning !== undefined ? { warning } : {}) }
	}

	/**
	 * POST /branch/merge：把选中的分支局部轮次并回主会话（延迟注入）。
	 * @param body - `{branchId, nodes:[turn…], revision}`
	 * @returns `{branch, merge:{id, pending:true}, skipped:[{turn,reason}]}`
	 */
	async function mergeBranch(body) {
		if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest(logger, 'body 不是对象')
		const { branchId, nodes, revision } = body
		if (!isText(branchId, 4096)) throw badRequest(logger, 'branchId')
		if (!isNonNegInt(revision)) throw badRequest(logger, 'revision')
		if (!Array.isArray(nodes)) throw badRequest(logger, 'nodes 不是数组')
		if (nodes.length > MERGE_MAX_NODES) throw badRequest(logger, `nodes 超过 ${MERGE_MAX_NODES} 个`)
		const requested = []
		const seen = new Set()
		for (const turn of nodes) {
			if (!Number.isSafeInteger(turn) || turn < 1) throw badRequest(logger, 'nodes 里有非法轮次号')
			if (!seen.has(turn)) {
				seen.add(turn)
				requested.push(turn)
			}
		}

		const branch = checkout.getBranch(branchId)
		if (branch === undefined) throw new HttpError(404, 'checkout/branch-not-found')
		if (branch.status !== 'open') throw new HttpError(409, 'merge/branch-closed')
		if (checkout.read().revision !== revision) throw new HttpError(409, 'merge/stale')

		const snapshots = await ctx.sessionPersistence.list()
		const parentExists = Array.isArray(snapshots) && snapshots.some((item) => item?.header?.id === branch.parent)
		if (!parentExists) throw new HttpError(409, 'merge/parent-gone')
		if (status(branch.parent) !== 'idle') throw new HttpError(409, 'merge/main-busy')

		const available = await probeMergeInject(loadLlm)
		if (!available) {
			logger?.warn?.('dsh-chat-tree: @deepseek-ai/dsh-llm 不可用，并回被拒绝（不写 pending）')
			throw new HttpError(503, 'merge/inject-unavailable')
		}

		let events = []
		try {
			events = await readEvents(ctx, branchId)
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 读分支日志失败 ${branchId}（${String(error?.message ?? error)}）`)
		}
		const localTurns = localTurnsOf(events)
		const existingNodes = branch.nodes !== null && typeof branch.nodes === 'object' ? branch.nodes : {}
		const eligible = requested.filter((turn) => localTurns.includes(turn) && existingNodes[String(turn)] !== 'merged')
		if (eligible.length === 0) throw new HttpError(409, 'merge/no-nodes')

		const skipped = []
		const selected = []
		for (const turn of eligible) {
			const text = extractTurnConclusion(events, turn)
			if (text === undefined) skipped.push({ turn, reason: 'no-text' })
			else selected.push({ turn, text })
		}
		if (selected.length === 0) throw new HttpError(409, 'merge/no-nodes')

		const mergedTurns = selected.map((item) => item.turn)
		const nextNodes = Object.assign({}, existingNodes)
		for (const turn of localTurns) {
			const key = String(turn)
			if (nextNodes[key] === 'merged') continue
			nextNodes[key] = mergedTurns.includes(turn) ? 'merged' : 'discarded'
		}

		const mergeId = newId()
		const createdAt = now()
		const text = buildMergeText(branch, selected, { mergeId })
		try {
			await checkout.addMerge({
				id: mergeId,
				branch: branchId,
				target: branch.parent,
				nodes: mergedTurns,
				text,
				createdAt,
			})
		} catch (error) {
			throw writeFailed(`写并回记录 ${mergeId} `, error)
		}

		const expected = checkout.read().revision
		const history = Array.isArray(branch.history) ? branch.history.slice() : []
		history.push({ at: createdAt, action: 'merge', nodes: mergedTurns, mergeId })
		try {
			await checkout.updateBranch(branchId, { status: 'merged', nodes: nextNodes, history }, expected)
		} catch (error) {
			// 分支没改成：把刚写的 pending merge 撤掉，免得下次起轮注入一条没标记的结论。
			await checkout.removePendingMerge(mergeId).catch(() => {})
			if (error instanceof StaleError) throw new HttpError(409, 'merge/stale')
			throw writeFailed(`更新分支状态 ${branchId} `, error)
		}

		const updated = checkout.getBranch(branchId) ?? branch
		return { branch: updated, merge: { id: mergeId, pending: true }, skipped }
	}

	/**
	 * POST /branch/discard：整条分支丢弃（不动会话、不归档、不删日志）。
	 * @param body - `{branchId, revision}`
	 * @returns `{branch}`
	 */
	async function discardBranch(body) {
		if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest(logger, 'body 不是对象')
		const { branchId, revision } = body
		if (!isText(branchId, 4096)) throw badRequest(logger, 'branchId')
		if (!isNonNegInt(revision)) throw badRequest(logger, 'revision')
		const branch = checkout.getBranch(branchId)
		if (branch === undefined) throw new HttpError(404, 'checkout/branch-not-found')
		if (branch.status !== 'open') throw new HttpError(409, 'merge/branch-closed')
		if (checkout.read().revision !== revision) throw new HttpError(409, 'merge/stale')

		let localTurns = []
		try {
			localTurns = localTurnsOf(await readEvents(ctx, branchId))
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 丢弃时读分支日志失败 ${branchId}（${String(error?.message ?? error)}）`)
		}
		const existingNodes = branch.nodes !== null && typeof branch.nodes === 'object' ? branch.nodes : {}
		const nextNodes = Object.assign({}, existingNodes)
		const marked = []
		for (const turn of localTurns) {
			const key = String(turn)
			if (nextNodes[key] === 'merged') continue
			nextNodes[key] = 'discarded'
			marked.push(turn)
		}
		const createdAt = now()
		const history = Array.isArray(branch.history) ? branch.history.slice() : []
		history.push({ at: createdAt, action: 'discard', nodes: marked })
		try {
			await checkout.updateBranch(branchId, { status: 'discarded', nodes: nextNodes, history }, revision)
		} catch (error) {
			if (error instanceof StaleError) throw new HttpError(409, 'merge/stale')
			throw writeFailed(`更新分支状态 ${branchId} `, error)
		}
		return { branch: checkout.getBranch(branchId) ?? branch }
	}

	/**
	 * POST /branch/reopen：恢复 / 重新打开（discarded 清空可再选，merged 保留）。
	 * @param body - `{branchId, revision}`
	 * @returns `{branch}`
	 */
	async function reopenBranch(body) {
		if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest(logger, 'body 不是对象')
		const { branchId, revision } = body
		if (!isText(branchId, 4096)) throw badRequest(logger, 'branchId')
		if (!isNonNegInt(revision)) throw badRequest(logger, 'revision')
		const branch = checkout.getBranch(branchId)
		if (branch === undefined) throw new HttpError(404, 'checkout/branch-not-found')
		if (checkout.read().revision !== revision) throw new HttpError(409, 'merge/stale')
		if (branch.status === 'open') return { branch }

		const existingNodes = branch.nodes !== null && typeof branch.nodes === 'object' ? branch.nodes : {}
		const nextNodes = {}
		for (const [key, value] of Object.entries(existingNodes)) {
			if (value !== 'discarded') nextNodes[key] = value
		}
		const createdAt = now()
		const history = Array.isArray(branch.history) ? branch.history.slice() : []
		history.push({ at: createdAt, action: 'reopen' })
		try {
			await checkout.updateBranch(branchId, { status: 'open', nodes: nextNodes, history }, revision)
		} catch (error) {
			if (error instanceof StaleError) throw new HttpError(409, 'merge/stale')
			throw writeFailed(`更新分支状态 ${branchId} `, error)
		}
		return { branch: checkout.getBranch(branchId) ?? branch }
	}


	/** 同一回复（父会话 + turn）的引用追问串行执行：两条并发请求只能复用同一条分支。 */
	const withTurnLock = (key, task) => {
		const previous = turnLocks.get(key) ?? Promise.resolve()
		const run = previous.catch(() => {}).then(task)
		const tail = run.then(
			() => undefined,
			() => undefined,
		)
		turnLocks.set(key, tail)
		tail.then(() => {
			if (turnLocks.get(key) === tail) turnLocks.delete(key)
		})
		return run
	}

	/**
	 * POST /quote-ask：在助手回复里选中一段文字后追问。
	 * 同一条回复（parent + cutTurn）沿用同一子会话；不同回复各开一条分支。
	 * @param body - `{sessionId, turn, quote, question, requestId}`
	 * @returns `{branch, existing?, deduped?, warning?}`
	 */
	async function quoteAsk(body) {
		if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest(logger, 'body 不是对象')
		const { sessionId, turn, quote, question, requestId } = body
		if (!isText(sessionId, 4096)) throw badRequest(logger, 'sessionId')
		if (!Number.isSafeInteger(turn) || turn < 1) throw badRequest(logger, 'turn')
		if (!isText(quote, QUOTE_MAX_CHARS)) throw badRequest(logger, 'quote')
		if (!isText(question, QUESTION_MAX_CHARS)) throw badRequest(logger, 'question')
		if (!isText(requestId, REQUEST_ID_MAX_CHARS)) throw badRequest(logger, 'requestId')

		const running = inflightQuotes.get(requestId)
		if (running !== undefined) return running
		const key = `${sessionId}:${turn}`
		const task = withTurnLock(key, () => executeQuoteAsk({ sessionId, turn, quote, question, requestId })).finally(() => {
			if (inflightQuotes.get(requestId) === task) inflightQuotes.delete(requestId)
		})
		inflightQuotes.set(requestId, task)
		return task
	}

	/** 引用追问真正做事：同一回复复用 open 分支，否则 fork 一条新分支。 */
	async function executeQuoteAsk({ sessionId, turn, quote, question, requestId }) {
		const text = quotePromptText(quote.trim(), question.trim())

		// requestId 幂等：同一请求重试时不再建分支；上次 prompt 没发出去才补发。
		const byRequest = checkout.branchByRequestId(requestId)
		if (byRequest !== undefined) {
			if (byRequest.parent !== sessionId || byRequest.cutTurn !== turn) {
				throw badRequest(logger, 'requestId 属于别的会话或轮次')
			}
			if (byRequest.questionSent === true) return { branch: byRequest, deduped: true }
			if (byRequest.status !== 'open') throw new HttpError(409, 'checkout/branch-closed')
			return await promptQuoteBranch(byRequest.id, requestId, text, false)
		}

		// 读父会话：必须找到这一轮已完成的回答。
		const snapshots = await ctx.sessionPersistence.list()
		const snapshot = Array.isArray(snapshots) ? snapshots.find((item) => item?.header?.id === sessionId) : undefined
		if (snapshot === undefined) throw new HttpError(404, 'checkout/session-not-found')
		const header = snapshot.header
		let events
		try {
			events = await readEvents(ctx, sessionId)
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 读父会话日志失败 ${sessionId}（${String(error?.message ?? error)}）`)
			throw new HttpError(404, 'checkout/session-not-found')
		}
		const outline = foldOutline(events)
		const end = events.find((event) => event !== null && typeof event === 'object' && event.type === 'turn/end' && (event.data?.turn ?? event.turn) === turn)
		if (end === undefined) {
			// 这一轮还在输出（没有 turn/end）：与 /checkout 一样报「没答完」。
			const pending = outline.turns.find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
			if (pending !== undefined && pending.done !== true) throw new HttpError(409, 'checkout/turn-not-complete')
			throw new HttpError(409, 'checkout/anchor-not-found')
		}
		if (end.data?.reason?.kind !== 'completed') throw new HttpError(409, 'checkout/turn-not-complete')
		if (extractTurnConclusion(events, turn) === undefined) throw new HttpError(409, 'checkout/no-answer')
		const turnEntry = outline.turns.find((entry) => entry.turn === turn)
		if (turnEntry?.rewound === true) throw new HttpError(409, 'checkout/turn-rewound')
		if (turnEntry?.inherited === true) throw new HttpError(409, 'checkout/parent-is-branch')

		// 子智能体不能当父会话；追问分支里允许继续追问，只看切点是不是它自己的轮次（上面已查 inherited）。
		if (isSubagentFork(header)) throw new HttpError(409, 'checkout/parent-is-subagent')

		// 同一条回复已有分支：复用其中最新的 open 分支（多个不同追问都算同一子会话）。
		const related = Object.entries(checkout.read().branches)
			.map(([id, branch]) => Object.assign({ id }, branch))
			.filter((branch) => branch.parent === sessionId && branch.cutTurn === turn)
		const open = related
			.filter((branch) => branch.status === undefined || branch.status === 'open')
			.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
		const reused = open[open.length - 1]
		if (reused !== undefined) return await promptQuoteBranch(reused.id, requestId, text, true)
		if (related.length > 0) throw new HttpError(409, 'checkout/branch-closed')

		// 父会话正在跑新的轮次不影响：这一轮已经答完（上面已校验），照常开分支。
		const controller = ctx.sessionController
		let atSeq = end.seq
		const childId = await forkChild(ctx, { sessionId, events, atSeq, logger })
		if (typeof childId !== 'string' || childId.length === 0) {
			logger?.warn?.(`dsh-chat-tree: fork 没返回 sessionId（${sessionId}）`)
			throw new HttpError(502, 'checkout/fork-failed')
		}

		// 写账本（prompt 之前；写失败不删子会话）。
		try {
			await checkout.addBranch({
				id: childId,
				parent: sessionId,
				cutSeq: atSeq,
				cutTurn: turn,
				question: question.trim(),
				requestId,
				questionSent: false,
				status: 'open',
				createdAt: now(),
				nodes: {},
				history: [],
			})
			lineage.set(childId, sessionId)
		} catch (error) {
			throw writeFailed(`写分支账本 ${childId} `, error)
		}

		// 补跑 graft（dsh-claude；必须在 prompt 之前）。
		let warning
		let graftResult
		if (isClaudeFn(sessionId)) {
			let result
			try {
				result = graftFn(childId, sessionId, turn, (id) => status(id) !== 'idle')
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 补接上下文异常 ${childId}（${String(error?.message ?? error)}）`)
				result = { grafted: false, reason: 'bad-request' }
			}
			graftResult = result
			const ok =
				result?.grafted === true ||
				result?.reason === 'native-context-is-enough' ||
				result?.reason === 'child-already-bound'
			if (!ok) {
				if (result?.reason === 'parent-busy') {
					try {
						scheduleGraftRetryFn(ctx, childId, sessionId, turn)
					} catch (error) {
						logger?.warn?.(`dsh-chat-tree: 排补接重试失败 ${childId}（${String(error?.message ?? error)}）`)
					}
				} else {
					logger?.warn?.(`dsh-chat-tree: 追问分支没接上上下文 ${childId}（${String(result?.reason ?? 'unknown')}）`)
					warning = 'checkout/graft-skipped'
				}
			}
		}

		try {
			if (typeof controller.prompt !== 'function') throw new Error('sessionController.prompt 不可用')
			await controller.prompt(
				{ requestId, sessionId: childId, mode: 'queue', content: [{ type: 'text', text }] },
				new AbortController().signal,
			)
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 引用追问没发出去 ${childId}（${String(error?.code ?? error?.message ?? error)}）`)
			warning = 'checkout/prompt-failed'
		}
		if (warning !== 'checkout/prompt-failed') {
			try {
				await checkout.updateBranch(childId, { questionSent: true })
			} catch (error) {
				logger?.warn?.(`dsh-chat-tree: 记 questionSent 失败 ${childId}（${String(error?.message ?? error)}）`)
			}
		}
		let branch = checkout.getBranch(childId)
		if (branch !== undefined && graftResult !== undefined) branch = Object.assign({}, branch, { graft: graftResult })
		return { branch, ...(warning !== undefined ? { warning } : {}) }
	}

	/** 把引用追问发进已有子会话，并维护 questionSent。 */
	async function promptQuoteBranch(branchId, requestId, text, existing) {
		const controller = ctx.sessionController
		let warning
		try {
			if (controller === undefined || typeof controller.prompt !== 'function') throw new Error('sessionController.prompt 不可用')
			await controller.prompt(
				{ requestId, sessionId: branchId, mode: 'queue', content: [{ type: 'text', text }] },
				new AbortController().signal,
			)
		} catch (error) {
			logger?.warn?.(`dsh-chat-tree: 引用追问没发出去 ${branchId}（${String(error?.code ?? error?.message ?? error)}）`)
			warning = 'checkout/prompt-failed'
		}
		if (warning === undefined) {
			const current = checkout.getBranch(branchId)
			if (current !== undefined && current.questionSent !== true) {
				try {
					await checkout.updateBranch(branchId, { questionSent: true })
				} catch (error) {
					logger?.warn?.(`dsh-chat-tree: 记 questionSent 失败 ${branchId}（${String(error?.message ?? error)}）`)
				}
			}
		}
		const branch = checkout.getBranch(branchId)
		return { branch, ...(existing ? { existing: true } : {}), ...(warning !== undefined ? { warning } : {}) }
	}

	return { checkout: checkoutRoute, quoteAsk, resend, mergeBranch, discardBranch, reopenBranch }
}

/**
 * `/outlines` 顶层的增量字段：本 cwd 的分支记录 + 仅 pending 的并回记录。
 * `branchIds` 是账本里**全部** checkout 分支会话 id（不限 cwd），给左侧会话列表
 * 跨工作区隐藏分支行用；`branches` / `merges` 仍只带本 cwd 的（树和面板要用的）。
 * @param checkout - 账本句柄
 * @param sessions - `collect()` 返回的会话记录（本 cwd 的）
 * @returns `{branchIds, branches, merges}`，branches/merges 是带 `id` 的数组
 */
export function outlinesMeta(checkout, sessions) {
	if (checkout === undefined || checkout === null) return { revision: 0, branchIds: [], branches: [], merges: [] }
	const state = checkout.read()
	const ids = new Set((Array.isArray(sessions) ? sessions : []).map((session) => session?.id).filter((id) => typeof id === 'string'))
	const branches = Object.entries(state.branches)
		.filter(([id, branch]) => ids.has(id) || ids.has(branch?.parent))
		.map(([id, branch]) => Object.assign({ id }, branch))
	const merges = Object.entries(state.merges)
		.filter(([, merge]) => merge !== null && typeof merge === 'object' && merge.consumedAt == null && ids.has(merge.target))
		.map(([id, merge]) => Object.assign({ id }, merge))
	const branchIds = Object.keys(state.branches)
	// revision 给客户端写操作带回（merge / discard / reopen 都要校验）
	return { revision: state.revision, branchIds, branches, merges }
}
