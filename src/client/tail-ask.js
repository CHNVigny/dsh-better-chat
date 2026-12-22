/**
 * 回答尾部的「追问」入口 + 并回占位行（同一个 turnTail 槽位条目）。
 *
 * 挂载点：`conversation.chat.turnTail`（宿主给 owner `{turn, seq, openFile}`，
 * inject 给 sessionId / api）。只读 checkoutStore 里最近一次 `/outlines`，不自己发请求；
 * 追问成功后由 api 那层 `checkoutStore.bump()` 触发重拉。
 */
import { h, react } from './runtime.js'
import { C } from './const.js'
import { TAPPABLE } from './pointer.js'
import { branchesList } from './checkout-store.js'
import { useCheckout } from './hooks.js'
import { paneStore } from './pane-store.js'
import { isSubagentFork } from './fork-kind.js'
import { PendingRow, QUESTION_PREVIEW, ownerTurnNumber, pendingRowsFor, turnOfOwner } from './pending-row.js'

/**
 * 错误码 → 给用户看的一句话。
 * @param error - Error 或字符串
 * @returns 文案
 */
export function askErrorText(error) {
	const code = String((error && error.message) || error || '')
	const map = {
		'checkout/parent-is-branch': '继承来的轮次不能再开追问，去原对话里问',
		'checkout/parent-is-subagent': '多智能体分叉不能追问',
		'checkout/turn-not-complete': '这一轮还没正常答完，不能从这儿追问',
		'checkout/turn-rewound': '这一轮已被撤回，不能从这儿追问',
		'checkout/no-answer': '这一轮没有可用的文字回答',
		'checkout/anchor-not-found': '没找到这一轮的结束位置，刷新后再试',
		'checkout/session-not-found': '会话不存在了，刷新页面',
		'checkout/fork-failed': '开分支失败，稍后重试',
		'checkout/bad-request': '追问内容不合要求（太长或为空）',
		'checkout/overlay-write-failed': '分支记录没写进去，稍后重试',
	}
	if (map[code] !== undefined) return map[code]
	return code !== '' ? `追问失败：${code}` : '追问失败'
}

/**
 * 某个父会话某一轮下已经并回的子对话（分支记录里 `nodes[turn] === 'merged'` 的轮次）。
 * 用于把子对话插回主对话的分叉点下面（只读 `/outlines` 里的分支账本）。
 * @param branches - `branchesList(outlines)`
 * @param sessionId - 当前会话 id
 * @param turn - 当前轮次
 * @returns `[{branch, turns:[...]}]`
 */
export function mergedTailItems(branches, sessionId, turn) {
	if (!Array.isArray(branches) || typeof sessionId !== 'string' || !Number.isSafeInteger(turn)) return []
	const items = []
	for (const branch of branches) {
		if (branch === null || typeof branch !== 'object') continue
		if (branch.parent !== sessionId || branch.cutTurn !== turn) continue
		const nodes = branch.nodes
		if (nodes === null || typeof nodes !== 'object') continue
		const turns = Object.keys(nodes)
			.filter((key) => nodes[key] === 'merged' && /^[1-9]\d*$/.test(key))
			.map((key) => Number(key))
			.sort((left, right) => left - right)
		if (turns.length === 0) continue
		items.push({ branch, turns })
	}
	return items
}

/** 分支摘要（header 里用）。 */
function branchPreview(branch) {
	const raw = branch && typeof branch.question === 'string' ? branch.question.replace(/\s+/g, ' ').trim() : ''
	if (raw === '') return '追问'
	return raw.length > QUESTION_PREVIEW ? `${raw.slice(0, QUESTION_PREVIEW)}…` : raw
}

/**
 * 并回子对话的内联块：把选中的子会话轮次按原文插到父会话的岔路点下面。
 * 子会话正文按需读 `/conversation`（只读、不写日志）；拉不到时只显示错误，不影响其它内容。
 * @param props - `{api, items}`，items 来自 `mergedTailItems`
 */
export function MergedTail(props) {
	const api = props.api || {}
	const items = Array.isArray(props.items) ? props.items : []
	const [fetchedTurns, setFetchedTurns] = react.useState({})
	const signature = items.map((item) => `${item.branch.id}#${item.turns.join(',')}`).join('|')

	react.useEffect(() => {
		let alive = true
		for (const item of items) {
			const id = item.branch.id
			if (typeof api.conversation !== 'function') {
				setFetchedTurns((previous) => Object.assign({}, previous, { [id]: { error: '会话内容接口不可用' } }))
				continue
			}
			Promise.resolve()
				.then(() => api.conversation(id))
				.then((result) => {
					if (!alive) return
					setFetchedTurns((previous) => Object.assign({}, previous, {
						[id]: { turns: Array.isArray(result && result.turns) ? result.turns : [] },
					}))
				})
				.catch((error) => {
					if (!alive) return
					setFetchedTurns((previous) => Object.assign({}, previous, {
						[id]: { error: String((error && error.message) || error || '读取失败') },
					}))
				})
		}
		return () => { alive = false }
	}, [signature])

	if (items.length === 0) return null
	return h('div', {
		'data-dsh-chat-tree-merged-tail': '1',
		style: { display: 'flex', flexDirection: 'column', gap: '6px', width: '100%', marginTop: '4px' },
	}, items.map((item) => {
		const id = item.branch.id
		const record = fetchedTurns[id]
		const turns = record && Array.isArray(record.turns) ? record.turns : []
		const body = []
		if (record === undefined) {
			body.push(h('div', { key: 'loading', style: { fontSize: '11.5px', color: C.muted } }, '正在读取已并回的对话…'))
		} else if (typeof record.error === 'string') {
			body.push(h('div', { key: 'error', style: { fontSize: '11.5px', color: C.muted } }, `已并回的子对话读不出来：${record.error}`))
		} else {
			for (const turn of item.turns) {
				const data = turns.find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
				if (data === undefined) continue
				const prompt = typeof data.prompt === 'string' ? data.prompt : ''
				const answer = typeof data.answer === 'string' ? data.answer : ''
				body.push(h('div', {
					key: `turn-${turn}`,
					'data-dsh-chat-tree-merged-turn': String(turn),
					style: {
						border: `1px solid ${C.line}`, borderRadius: '6px', padding: '5px 8px',
						background: C.card, display: 'flex', flexDirection: 'column', gap: '3px',
					},
				}, [
					h('div', {
						key: 'label',
						style: { fontSize: '11.5px', fontWeight: 600, color: C.accent },
					}, `第 ${turn} 轮`),
					prompt === '' ? null : h('div', {
						key: 'q',
						style: { fontSize: '12.5px', lineHeight: 1.6, color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
					}, `问：${prompt}`),
					h('div', {
						key: 'a',
						style: { fontSize: '12.5px', lineHeight: 1.6, color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
					}, `答：${answer === '' ? '（无回答）' : answer}`),
				]))
			}
			if (body.length === 0) {
				body.push(h('div', { key: 'empty', style: { fontSize: '11.5px', color: C.muted } }, '已并回的轮次在子对话里找不到了'))
			}
		}
		return h('div', {
			key: `merged-${id}`,
			'data-dsh-chat-tree-merged': '1',
			'data-dsh-chat-tree-merged-branch': id,
			style: {
				borderLeft: `3px solid ${C.accent}`, padding: '2px 0 2px 9px',
				display: 'flex', flexDirection: 'column', gap: '4px',
			},
		}, [
			h('div', {
				key: 'head',
				style: { fontSize: '11px', color: C.muted },
			}, `已并回 · 来自追问「${branchPreview(item.branch)}」· ${item.turns.length} 轮`),
			...body,
		])
	}))
}

/** 生成一次请求的幂等 id。 */
function newRequestId() {
	try {
		if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
	} catch {
		// 没有就退回时间戳
	}
	return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** 这条分支的会话现在算「运行中」还是「已回答」。 */
function branchState(outlines, branch) {
	if (branch === null || typeof branch !== 'object') return '已回答'
	if (branch.status !== undefined && branch.status !== 'open') return '已关闭'
	const sessions = (outlines && outlines.sessions) || []
	const session = sessions.find((item) => item && item.id === branch.id)
	if (session === undefined) return '运行中'
	if (session.running === true) return '运行中'
	const turns = Array.isArray(session.turns) ? session.turns : []
	const last = turns[turns.length - 1]
	return last !== undefined && last.done === true ? '已回答' : '运行中'
}

/**
 * 尾部条目组件（占位行 + 追问入口）。
 * @param props - `{sessionId, api, turn, seq, openFile}`
 */
export function AskTail(props) {
	const snapshot = useCheckout()
	const [open, setOpen] = react.useState(false)
	const [draft, setDraft] = react.useState('')
	const [busy, setBusy] = react.useState(false)
	const [error, setError] = react.useState(null)
	const [requestId, setRequestId] = react.useState(null)
	const [failedBranchId, setFailedBranchId] = react.useState(null)
	const [listOpen, setListOpen] = react.useState(false)

	const outlines = snapshot.outlines
	const sessionId = props.sessionId
	const sessions = (outlines && outlines.sessions) || []
	const session = sessions.find((item) => item && item.id === sessionId)
	const branchList = branchesList(outlines)
	const hidden = !outlines || session === undefined || isSubagentFork(session)
	const pending = hidden ? [] : pendingRowsFor(outlines, sessionId, props)
	// 宿主 turnTail 槽位的 owner.seq 是收尾助手消息 seq；真实 owner.turn 是
	// TurnLocation 对象而不是数字。按设计稿用 owner.seq 找轮次，必要时才读 owner.turn?.turn。
	const ownerEntry = hidden ? undefined : turnOfOwner(session, props)
	const turn = ownerEntry !== undefined ? ownerEntry.turn : ownerTurnNumber(props)
	const knownTurn = hidden || turn === undefined
		? undefined
		: (Array.isArray(session.turns) ? session.turns : []).find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
	const canAsk = knownTurn !== undefined && knownTurn.done === true && knownTurn.inherited !== true
	const merged = hidden || turn === undefined ? [] : mergedTailItems(branchList, sessionId, turn)
	const related = !canAsk
		? []
		: branchList.filter((branch) => branch.parent === sessionId && branch.cutTurn === turn)

	// 输入框收起 / 换到别的轮次时，把错误和未用的 requestId 清掉
	react.useEffect(() => {
		setOpen(false)
		setError(null)
		setRequestId(null)
		setFailedBranchId(null)
		setBusy(false)
		setListOpen(false)
	}, [props.seq, sessionId])

	if (hidden && pending.length === 0 && merged.length === 0) return null

	const promptFailed = (result) =>
		result?.warning === 'checkout/prompt-failed' || result?.branch?.questionSent === false

	const submit = async () => {
		const question = draft.trim()
		if (question === '' || busy) return
		const rid = requestId || newRequestId()
		setRequestId(rid)
		setFailedBranchId(null)
		setBusy(true)
		setError(null)
		const api = props.api || {}
		if (typeof api.checkout !== 'function') {
			setBusy(false)
			setError('追问接口不可用')
			return
		}
		try {
			const result = await api.checkout({ sessionId, anchorSeq: props.seq, question, requestId: rid })
			setBusy(false)
			if (promptFailed(result)) {
				// 分支已经建好了，只是追问没发出去：留着输入和同一个 requestId，
				// 给一个「重发」按钮，别再走一次 checkout（那只会幂等命中旧分支）
				setFailedBranchId(typeof result?.branch?.id === 'string' ? result.branch.id : null)
				if (typeof result?.branch?.id === 'string') paneStore.select(result.branch.id, null)
				setError('分支已建，追问未发出')
				return
			}
			if (typeof result?.branch?.id === 'string') paneStore.select(result.branch.id, null)
			setDraft('')
			setOpen(false)
			setRequestId(null)
			setFailedBranchId(null)
		} catch (failure) {
			// 失败保留输入和 requestId：点「重试」用的是同一个 id，宿主那边幂等
			await Promise.resolve()
			setBusy(false)
			setError(askErrorText(failure))
		}
	}

	const resend = async () => {
		if (failedBranchId === null || requestId === null || busy) return
		const api = props.api || {}
		if (typeof api.resend !== 'function') {
			setError('重发接口不可用')
			return
		}
		setBusy(true)
		setError(null)
		try {
			const result = await api.resend({ branchId: failedBranchId, requestId })
			setBusy(false)
			if (promptFailed(result)) {
				setError('分支已建，追问未发出')
				return
			}
			paneStore.select(failedBranchId, null)
			setDraft('')
			setOpen(false)
			setRequestId(null)
			setFailedBranchId(null)
		} catch (failure) {
			await Promise.resolve()
			setBusy(false)
			setError(askErrorText(failure))
		}
	}

	const cancel = () => {
		setOpen(false)
		setError(null)
		setRequestId(null)
		setFailedBranchId(null)
		setDraft('')
	}

	const askPart = !canAsk
		? null
		: h('div', {
			key: 'ask',
			'data-dsh-chat-tree-ask': '1',
			style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%', marginTop: '4px' },
		}, [
			h('div', {
				key: 'row',
				style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
			}, [
				related.length === 0
					? null
					: h('span', {
						key: 'badges',
						role: 'button',
						'data-dsh-chat-tree-ask-badges': '1',
						style: Object.assign({
							flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', lineHeight: '18px',
							padding: '0 7px', borderRadius: '4px', border: `1px solid ${C.line}`, color: C.accent,
						}, TAPPABLE),
						onClick: (event) => {
							event.stopPropagation()
							if (related.length === 1) {
								paneStore.select(related[0].id, null)
								return
							}
							setListOpen(!listOpen)
						},
					}, related.length === 1
						? `分支 · ${branchState(outlines, related[0])}`
						: `${related.length} 条追问`),
				open
					? null
					: h('span', {
						key: 'askbtn',
						role: 'button',
						'data-dsh-chat-tree-ask-start': '1',
						style: Object.assign({
							flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', lineHeight: '18px',
							padding: '0 7px', borderRadius: '4px', border: `1px solid ${C.line}`, color: C.muted,
						}, TAPPABLE),
						onClick: (event) => { event.stopPropagation(); setOpen(true) },
					}, related.length === 0 ? '追问' : '再追问'),
				open
					? h('span', {
						key: 'cancel',
						role: 'button',
						style: Object.assign({ flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', color: C.muted }, TAPPABLE),
						onClick: (event) => { event.stopPropagation(); cancel() },
					}, '取消')
					: null,
				open ? null : h('span', {
					key: 'hint',
					style: { flex: '0 0 auto', fontSize: '10.5px', color: C.muted },
				}, '从这条回答另开一条分支继续问，不动当前对话'),
			]),
			open
				? h('div', {
					key: 'editor',
					style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' },
				}, [
					h('textarea', {
						key: 'input',
						'data-dsh-chat-tree-ask-input': '1',
						value: draft,
						rows: 2,
						placeholder: '想问的追问…（Enter 提交，Shift+Enter 换行，Esc 取消）',
						style: {
							width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: '38px',
							fontSize: '12px', lineHeight: 1.5, padding: '4px 6px', borderRadius: '5px',
							border: `1px solid ${C.line}`, background: C.card, color: C.text,
							fontFamily: 'inherit',
						},
						onChange: (event) => {
							setDraft(String((event && event.target && event.target.value) || ''))
							setRequestId(null)
							setFailedBranchId(null)
						},
						onKeyDown: (event) => {
							if (event === null || event === undefined) return
							if (event.isComposing === true || event.keyCode === 229) return
							if (event.key === 'Escape') {
								if (typeof event.preventDefault === 'function') event.preventDefault()
								cancel()
								return
							}
							if (event.key === 'Enter' && event.shiftKey !== true) {
								if (typeof event.preventDefault === 'function') event.preventDefault()
								if (failedBranchId !== null) resend()
								else submit()
							}
						},
					}),
					h('div', {
						key: 'actions',
						style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
					}, [
						h('span', {
							key: 'send',
							role: 'button',
							style: Object.assign({
								flex: '0 0 auto', cursor: busy ? 'default' : 'pointer', fontSize: '11.5px', lineHeight: '20px',
								padding: '0 9px', borderRadius: '4px', border: `1px solid ${C.accent}`,
								color: busy ? C.muted : C.accent, opacity: busy ? 0.5 : 1,
							}, TAPPABLE),
							onClick: (event) => {
								event.stopPropagation()
								if (busy) return
								if (failedBranchId !== null) resend()
								else submit()
							},
						}, failedBranchId !== null ? (busy ? '重发中…' : '重发') : (busy ? '追问中…' : (requestId ? '重试' : '发送追问'))),
						error === null
							? null
							: h('span', {
								key: 'err',
								style: { flex: '1 1 auto', minWidth: 0, fontSize: '11px', color: C.muted },
							}, error),
					]),
				])
				: error === null
					? null
					: h('span', {
						key: 'err-closed',
						style: { flex: '1 1 auto', fontSize: '11px', color: C.muted },
					}, error),
			related.length <= 1 || !listOpen
				? null
				: h('div', {
					key: 'list',
					style: {
						display: 'flex', flexDirection: 'column', gap: '2px', padding: '4px 6px',
						border: `1px dashed ${C.line}`, borderRadius: '5px',
					},
				}, related.map((branch) => h('div', {
					key: `branch-${branch.id}`,
					role: 'button',
					style: Object.assign({
						cursor: 'pointer', fontSize: '11px', color: C.muted, padding: '1px 0',
						overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
					}, TAPPABLE),
					onClick: (event) => {
						event.stopPropagation()
						paneStore.select(branch.id, null)
					},
				}, `「${typeof branch.question === 'string' ? branch.question.slice(0, 20) : '追问'}」· ${branchState(outlines, branch)}`))),
		])

	const body = []
	if (merged.length > 0) body.push(h(MergedTail, { key: 'merged', api: props.api, items: merged }))
	if (pending.length > 0) body.push(h(PendingRow, { key: 'pending', outlines, merges: pending }))
	if (askPart !== null) body.push(askPart)
	if (body.length === 0) return null
	return h('div', {
		'data-dsh-chat-tree-tail': '1',
		style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%', marginTop: '4px' },
	}, body)
}
