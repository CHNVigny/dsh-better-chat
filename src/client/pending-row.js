/**
 * 并回占位行：主会话聊天记录尾部的「⏳ 待注入 · 来自分支「…」· N 个节点」。
 *
 * 数据只来自最近一次 `/outlines` 的顶层 pending `merges`（checkoutStore），
 * 纯前端投影：不写日志、不触发起轮、不新增状态通道。它是否真的被注入，
 * 只由下一次 `/outlines` 里那条 merge 是否消失决定。
 */
import { h, react } from './runtime.js'
import { C } from './const.js'
import { TAPPABLE } from './pointer.js'
import { branchesList, mergesList } from './checkout-store.js'

/** 追问摘要最多显示几个字（太长会把一行撑爆）。 */
export const QUESTION_PREVIEW = 24

/**
 * 从槽位 owner 里取数字轮次。真实宿主的 `owner.turn` 是 `TurnLocation` 对象
 * （`{turn: number, start, end, status, steps, data}`），不是数字；只在拿不到
 * `owner.seq` 或兼容旧测试时作退路。
 * @param owner - 槽位 owner
 * @returns 数字轮次或 undefined
 */
export function ownerTurnNumber(owner) {
	if (owner === null || typeof owner !== 'object') return undefined
	const turn = owner.turn
	if (typeof turn === 'number') return turn
	if (turn !== null && typeof turn === 'object' && typeof turn.turn === 'number') return turn.turn
	return undefined
}

/**
 * 找到 owner 指向的大纲轮次。优先用 `owner.seq` 对 `closingSeq`（设计稿 §7.1：
 * 只用 `owner.seq`；它是收尾助手消息的 seq），找不到再用数字轮次兜底。
 * @param session - 大纲里的会话记录
 * @param owner - 槽位 owner
 * @returns 轮次条目或 undefined
 */
export function turnOfOwner(session, owner) {
	if (session === null || typeof session !== 'object' || owner === null || typeof owner !== 'object') return undefined
	const turns = Array.isArray(session.turns) ? session.turns : []
	if (typeof owner.seq === 'number') {
		const bySeq = turns.find((entry) => entry !== null && typeof entry === 'object' && entry.closingSeq === owner.seq)
		if (bySeq !== undefined) return bySeq
	}
	const turn = ownerTurnNumber(owner)
	if (turn === undefined) return undefined
	return turns.find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
}

/**
 * 这一轮是不是 `owner` 指向的那个"最后一个已完成轮"。
 *
 * owner 来自宿主 `conversation.chat.turnTail`：`{turn: TurnLocation, seq, openFile}`。
 * 优先用 `owner.seq` 比 `closingSeq`（foldOutline 记的收尾助手消息 seq），
 * 拿不到时退回 `owner.turn?.turn`（或旧测试的直接数字）。
 * @param entry - 大纲里的一轮
 * @param owner - 槽位 owner
 * @returns 命中 true
 */
export function ownsLastTurn(entry, owner) {
	if (entry === null || typeof entry !== 'object' || owner === null || typeof owner !== 'object') return false
	if (typeof owner.seq === 'number' && typeof entry.closingSeq === 'number' && owner.seq === entry.closingSeq) return true
	const turn = ownerTurnNumber(owner)
	if (turn !== undefined) return turn === entry.turn
	return false
}

/**
 * 当前会话在 `owner` 这一轮尾部该显示哪些 pending merge。
 * 三条同时成立才显示：有 target 为当前会话的 pending merge；会话空闲且最后一轮已完成；
 * owner 属于最后一个已完成轮。否则空数组（fail-quiet）。
 * @param outlines - `/outlines` 答复
 * @param sessionId - 当前会话 id
 * @param owner - 槽位 owner
 * @returns 命中的 pending merge 列表
 */
export function pendingRowsFor(outlines, sessionId, owner) {
	if (!outlines || typeof sessionId !== 'string') return []
	const pending = mergesList(outlines).filter((merge) => merge.target === sessionId && (merge.consumedAt === undefined || merge.consumedAt === null))
	if (pending.length === 0) return []
	const sessions = Array.isArray(outlines.sessions) ? outlines.sessions : []
	const session = sessions.find((item) => item && item.id === sessionId)
	if (session === undefined || session.running === true) return []
	if (session.checkout !== undefined) return []
	const turns = Array.isArray(session.turns) ? session.turns : []
	const last = turns[turns.length - 1]
	if (last === undefined || last.done !== true) return []
	if (!ownsLastTurn(last, owner)) return []
	return pending
}

/**
 * 占位行文案。
 * @param merge - pending merge
 * @param outlines - `/outlines` 答复（用来查来源分支摘要）
 * @returns 一行文案
 */
export function pendingText(merge, outlines) {
	const branch = branchesList(outlines).find((item) => item.id === merge.branch)
	const raw = branch && typeof branch.question === 'string' ? branch.question.replace(/\s+/g, ' ').trim() : ''
	const question = raw.length > QUESTION_PREVIEW ? `${raw.slice(0, QUESTION_PREVIEW)}…` : raw || '（无摘要）'
	const nodes = Array.isArray(merge.nodes) ? merge.nodes.length : 0
	return `⏳ 待注入 · 来自分支「${question}」· ${nodes} 个节点`
}

/**
 * 占位行组件。多条 pending 时逐条显示；点一下展开注入文本预览。
 * @param props - `{outlines, merges}`
 */
export function PendingRow(props) {
	const outlines = props.outlines
	const merges = Array.isArray(props.merges) ? props.merges : []
	const [open, setOpen] = react.useState({})
	if (merges.length === 0) return null
	return h('div', {
		'data-dsh-chat-tree-pending': '1',
		style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' },
	}, merges.map((merge) => {
		const id = typeof merge.id === 'string' ? merge.id : 'pending'
		const text = pendingText(merge, outlines)
		const expanded = open[id] === true
		return h('div', {
			key: `pending-${id}`,
			style: {
				borderWidth: '1px', borderStyle: 'dashed', borderColor: C.line, borderRadius: '6px',
				padding: '4px 8px', color: C.muted, fontSize: '11.5px', lineHeight: 1.5,
				background: 'transparent', cursor: 'pointer',
			},
			...TAPPABLE,
			onClick: (event) => {
				if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
				setOpen((previous) => Object.assign({}, previous, { [id]: !expanded }))
			},
		}, [
			h('div', {
				key: 'line',
				style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
			}, [
				h('span', {
					key: 'tag',
					style: {
						flex: '0 0 auto', fontSize: '10px', lineHeight: '14px', padding: '0 4px',
						border: `1px solid ${C.line}`, borderRadius: '3px', color: C.muted,
					},
				}, '插件'),
				h('span', { key: 'text', style: { flex: '1 1 auto', minWidth: 0 } }, text),
				h('span', { key: 'hint', style: { flex: '0 0 auto', fontSize: '10.5px' } }, expanded ? '收起' : '预览'),
			]),
			!expanded ? null : h('div', {
				key: 'preview',
				style: {
					marginTop: '4px', paddingTop: '4px', borderTop: `1px dashed ${C.line}`,
					whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '11px', color: C.text,
				},
			}, typeof merge.text === 'string' && merge.text.length > 0 ? merge.text : '（没有注入文本）'),
		])
	}))
}
