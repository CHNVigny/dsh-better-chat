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
import { isSubagentFork } from './fork-kind.js'
import { PendingRow, ownerTurnNumber, pendingRowsFor, turnOfOwner } from './pending-row.js'

/**
 * 错误码 → 给用户看的一句话。
 * @param error - Error 或字符串
 * @returns 文案
 */
export function askErrorText(error) {
	const code = String((error && error.message) || error || '')
	const map = {
		'checkout/parent-busy': '父会话正在跑，等它答完再追问',
		'checkout/parent-is-branch': '追问分支里不能再开追问',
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
	const isBranch = (session !== undefined && session.checkout !== undefined) || branchList.some((branch) => branch.id === sessionId)
	const hidden = !outlines || session === undefined || isBranch || isSubagentFork(session)
	const pending = hidden ? [] : pendingRowsFor(outlines, sessionId, props)
	// 宿主 turnTail 槽位的 owner.seq 是收尾助手消息 seq；真实 owner.turn 是
	// TurnLocation 对象而不是数字。按设计稿用 owner.seq 找轮次，必要时才读 owner.turn?.turn。
	const ownerEntry = hidden ? undefined : turnOfOwner(session, props)
	const turn = ownerEntry !== undefined ? ownerEntry.turn : ownerTurnNumber(props)
	const knownTurn = hidden || turn === undefined
		? undefined
		: (Array.isArray(session.turns) ? session.turns : []).find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
	const canAsk = knownTurn !== undefined && knownTurn.done === true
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

	if (hidden && pending.length === 0) return null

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
				setError('分支已建，追问未发出')
				return
			}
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
					? (open
						? null
						: h('span', {
							key: 'askbtn',
							role: 'button',
							style: Object.assign({
								flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', lineHeight: '18px',
								padding: '0 7px', borderRadius: '4px', border: `1px solid ${C.line}`, color: C.muted,
							}, TAPPABLE),
							onClick: (event) => { event.stopPropagation(); setOpen(true) },
						}, '追问'))
					: h('span', {
						key: 'badges',
						role: 'button',
						style: Object.assign({
							flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', lineHeight: '18px',
							padding: '0 7px', borderRadius: '4px', border: `1px solid ${C.line}`, color: C.accent,
						}, TAPPABLE),
						onClick: (event) => {
							event.stopPropagation()
							if (related.length === 1) {
								const api = props.api || {}
								if (typeof api.open === 'function') api.open(related[0].id)
								return
							}
							setListOpen(!listOpen)
						},
					}, related.length === 1
						? `分支 · ${branchState(outlines, related[0])}`
						: `${related.length} 条追问`),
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
						const api = props.api || {}
						if (typeof api.open === 'function') api.open(branch.id)
					},
				}, `「${typeof branch.question === 'string' ? branch.question.slice(0, 20) : '追问'}」· ${branchState(outlines, branch)}`))),
		])

	const body = []
	if (pending.length > 0) body.push(h(PendingRow, { key: 'pending', outlines, merges: pending }))
	if (askPart !== null) body.push(askPart)
	if (body.length === 0) return null
	return h('div', {
		'data-dsh-chat-tree-tail': '1',
		style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%', marginTop: '4px' },
	}, body)
}
