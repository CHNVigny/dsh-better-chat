/**
 * 「删除这一轮」——把一轮对话从模型可见的 surface 里整段遮掉，并留一条聊天树自己的标记。
 *
 * DSH 的日志只追加，没有删事件的 API；但模型看到的是 `surfaceOp` 折出来的 surface。
 * 用一条空的 `system/message` 做 replace carrier（`content: []` 不进模型上下文），
 * 遮掉这一轮的提问行到这一轮最后一个 surface 节点（回答 / 工具结果 / developer 更新），
 * 模型下一轮请求就不再看到它。宿主 0.2 的 `SystemPromptProjection` 会把空 system 节点当
 * 休眠节点忽略，不会影响真正的系统提示（详见 DESIGN.md「删除一轮」）。
 *
 * 注意：这不会抹掉已经蒸馏进长期记忆（memory 插件）的内容，也不会改写已经 fork 出去的
 * 子分支；它只作用于这条会话自己的模型上下文和以后 resume 出来的历史。
 */
import { randomUUID } from 'node:crypto'
import { HttpError } from './http.js'
import { foldOutline, surfaceNodeSeqs } from './outline.js'
import { statusProbe } from './rewind.js'

/** 聊天树标记的固定字段；测试与 outline 都靠它认。 */
export const DELETE_MARK = 'dsh-chat-tree'
export const DELETE_KIND = 'turn-delete'

/**
 * 算删除这一轮要遮掉的 surface 区间。
 * @param events - 该会话全部事件
 * @param entry - foldOutline 折出来的一轮
 * @returns `{startSeq, endSeq, sourceEventSeqs}`；算不出来返回 undefined
 */
export function turnDeleteRangeOf(events, entry) {
	if (!entry || entry.promptSeq === undefined) return undefined
	const nodes = surfaceNodeSeqs(events)
	const startIdx = nodes.indexOf(entry.promptSeq)
	if (startIdx === -1) return undefined
	// 只遮这一轮自己 turn/end 之前的节点：turn/end 之后可能是下一轮开始前的
	// system/developer 更新（比如工具集变更），不能顺手带走。
	let limit = Number.isSafeInteger(entry.endSeq) ? entry.endSeq : undefined
	if (limit === undefined) {
		// 答到一半被中止的轮没有 turn/end：用下一轮的 turn/start 当上界，别把后面的轮也遮了。
		for (const event of events) {
			if (event.type === 'turn/start' && event.seq > entry.promptSeq) {
				limit = event.seq
				break
			}
		}
	}
	let endIdx = startIdx
	for (let i = startIdx + 1; i < nodes.length; i += 1) {
		if (limit === undefined || nodes[i] < limit) endIdx = i
		else break
	}
	const range = nodes.slice(startIdx, endIdx + 1)
	return { startSeq: range[0], endSeq: range[range.length - 1], sourceEventSeqs: range }
}

/**
 * 构造删除这一轮的标记事件（不含 seq/time 之外的字段，seq 由调用方补）。
 * @param events - 该会话全部事件
 * @param entry - 要删的那一轮
 * @returns 事件数据与 surface 意图；这一轮不能删时抛 HttpError
 */
export function turnDeletePayloadOf(events, entry) {
	const range = turnDeleteRangeOf(events, entry)
	if (range === undefined) throw new HttpError(409, '这一轮没有可删除的提问行')
	const data = {
		turn: entry.turn,
		step: 1,
		message: {
			id: randomUUID(),
			role: 'system',
			content: [],
			source: { kind: 'system-prompt' },
		},
		deletedBy: DELETE_MARK,
		deletedKind: DELETE_KIND,
		deletedTurn: entry.turn,
		deletedPromptSeq: entry.promptSeq,
		deletedStartSeq: range.startSeq,
		deletedEndSeq: range.endSeq,
	}
	const surfaceOp = { op: 'replace', startSeq: range.startSeq, endSeq: range.endSeq }
	return { data, surfaceOp, sourceEventSeqs: range.sourceEventSeqs }
}

/**
 * 检查一轮能不能删，返回折叠后的计划。
 * @param events - 该会话全部事件
 * @param entry - 目标轮
 * @returns 可删时 `{turn, promptSeq, range}`；不可删抛 HttpError
 */
export function turnDeletePlanOf(events, entry) {
	if (entry === undefined) throw new HttpError(404, '找不到这一轮')
	if (entry.inherited === true) throw new HttpError(409, '这一轮是从父分支继承来的，只能去父分支里删')
	if (entry.deleted === true) throw new HttpError(409, '这一轮已经删过了')
	if (entry.rewound === true) throw new HttpError(409, '这一轮已经撤回了')
	if (entry.compact === true) throw new HttpError(409, '压缩轮删不了；要清掉压缩前的对话，请删具体的轮次')
	if (entry.promptSeq === undefined) throw new HttpError(409, '这一轮没有可删除的提问行')
	const range = turnDeleteRangeOf(events, entry)
	if (range === undefined) throw new HttpError(409, '这一轮已经不在当前对话里了')
	return { turn: entry.turn, promptSeq: entry.promptSeq, range }
}

/** 数这条会话里还活着的自有轮次（不含继承、撤回、删除）。 */
function ownLiveTurns(outline) {
	return outline.turns.filter((item) => item.inherited !== true && item.rewound !== true && item.deleted !== true).length
}

/**
 * 读一条会话（live 优先，冷会话走 write handle），并执行删除。
 * @param ctx - 宿主 context
 * @param body - `{id, turn}`
 * @returns `{id, turn, deleted:true, archived, remaining}`
 */
export async function deleteTurnOf(ctx, body) {
	const id = body && typeof body.id === 'string' ? body.id.trim() : ''
	const turn = body && body.turn
	if (id === '' || id.length > 128) throw new HttpError(400, 'id 参数无效')
	if (!Number.isSafeInteger(turn) || turn < 0) throw new HttpError(400, 'turn 参数无效')

	const status = statusProbe(ctx)(id)
	if (status === 'running') throw new HttpError(409, '这条会话正在运行，等它停下来再删')
	if (status === 'unknown') throw new HttpError(409, '无法确认这条会话是否空闲，稍后再试')

	let sessions
	try {
		sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
	} catch {
		sessions = undefined
	}
	const live = sessions && typeof sessions.get === 'function' ? sessions.get(id) : undefined

	let events
	let header
	let handle
	let liveEvents = false
	if (live && typeof live.snapshotEvents === 'function' && typeof live.append === 'function') {
		events = live.snapshotEvents()
		header = live.header
		liveEvents = true
	} else {
		try {
			handle = await ctx.sessionPersistence.open(id, 'write')
			const result = await handle.read()
			events = Array.isArray(result?.events) ? result.events : []
			header = handle.header
		} catch (error) {
			try { await handle?.close?.() } catch { /* 已失败，忽略 */ }
			throw new HttpError(404, '读不到这个会话')
		}
	}

	try {
		const outline = foldOutline(events)
		const entry = outline.turns.find((item) => item.turn === turn)
		const plan = turnDeletePlanOf(events, entry)
		const payload = turnDeletePayloadOf(events, entry)
		const seq = events.reduce((max, item) => (Number.isSafeInteger(item?.seq) ? Math.max(max, item.seq) : max), -1) + 1
		const marker = { type: 'system/message', seq, time: Date.now(), data: payload.data, surfaceOp: payload.surfaceOp, sourceEventSeqs: payload.sourceEventSeqs }
		if (liveEvents) {
			live.append('system/message', payload.data, { surfaceOp: payload.surfaceOp, sourceEventSeqs: payload.sourceEventSeqs })
			if (sessions && typeof sessions.flush === 'function') await sessions.flush(live)
		} else {
			await handle.append([marker])
			await handle.flush()
		}
		const after = liveEvents ? live.snapshotEvents() : [...events, marker]
		const next = foldOutline(after)
		const remaining = ownLiveTurns(next)
		let archived = false
		const isBranch = header?.isSeeded === true || next.seeded === true
		if (isBranch && remaining === 0) {
			let registry
			try {
				registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
			} catch {
				registry = undefined
			}
			if (registry && typeof registry.archiveSession === 'function') {
				try {
					await registry.archiveSession(id, {})
					archived = true
				} catch (error) {
					ctx.logger?.warn?.(`dsh-chat-tree: 删除最后一轮后归档分支失败（${String(error?.message ?? error)}）`)
				}
			}
		}
		return { id, turn: plan.turn, deleted: true, archived, remaining }
	} finally {
		if (handle) {
			try { await handle.close() } catch { /* 关闭失败不影响已落盘的删除 */ }
		}
	}
}
