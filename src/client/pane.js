/**
 * 右侧缩略面板：显示选中节点所在会话的完整对话（提问 + 最终回答）。
 *
 * 选中的可以是分支会话，也可以是当前会话本身（点主树节点时不直接跳，先在面板里定位轮次）。
 * 面板只在有分支、用户没关掉、带子够宽时出现在树左边（几何由 rail.js 算好传进来）。
 * 面板不参与 tree 的 hover / 鱼眼 / nodeAt，点击它与 tree 互不影响。
 */
import { h, react } from './runtime.js'
import { C } from './const.js'
import { warn } from './net.js'
import { paneStore } from './pane-store.js'
import { useHover } from './pointer.js'
import { RichAnswer, markdownAvailable } from './rich.js'

/** 面板内容缓存：key = `${sessionId}::${revision}`。 */
const cache = new Map()
/** 缓存上限：每个会话只留最新 revision，全会话最多留 20 条（防止长时间挂着的页面无限长）。 */
export const CONVERSATION_CACHE_MAX = 20

function sessionOfKey(key) {
	const at = key.lastIndexOf('::')
	return at < 0 ? key : key.slice(0, at)
}

/** 记一条正文：同会话的旧 revision 立刻淘汰，总条数超上限时淘汰最旧。 */
function remember(key, body) {
	const session = sessionOfKey(key)
	for (const oldKey of [...cache.keys()]) {
		if (oldKey !== key && sessionOfKey(oldKey) === session) cache.delete(oldKey)
	}
	cache.delete(key)
	cache.set(key, body)
	while (cache.size > CONVERSATION_CACHE_MAX) {
		const oldest = cache.keys().next().value
		cache.delete(oldest)
	}
}

/** 测试用：清空面板内容缓存。 */
export function clearConversationCache() {
	cache.clear()
}

/**
 * 把一段正文按搜索词切成高亮 / 非高亮片段（不区分大小写，保留原文大小写）。
 * @param text - 正文
 * @param query - 用户输入；空或只有空白时返回整段原文
 * @returns `{text, hit}[]`
 */
export function highlightParts(text, query) {
	const value = typeof text === 'string' ? text : ''
	const needle = typeof query === 'string' ? query.trim() : ''
	if (needle === '') return [{ text: value, hit: false }]
	const lower = value.toLowerCase()
	const target = needle.toLowerCase()
	const parts = []
	let from = 0
	for (;;) {
		const at = lower.indexOf(target, from)
		if (at === -1) break
		if (at > from) parts.push({ text: value.slice(from, at), hit: false })
		parts.push({ text: value.slice(at, at + needle.length), hit: true })
		from = at + needle.length
	}
	if (from < value.length) parts.push({ text: value.slice(from), hit: false })
	if (parts.length === 0) parts.push({ text: value, hit: false })
	return parts
}

/**
 * 在面板的轮次里搜提问 / 回答：返回命中的轮次和带高亮片段的正文。
 * 空白搜索词视为没在搜，返回全部轮次；不区分大小写。
 * @param turns - `/conversation` 的轮次列表
 * @param query - 用户输入
 * @returns `{query, hits, total, matchedTurns}`；`hits` 每项 `{item, prompt, prompts, answer, matches}`
 */
export function searchTurns(turns, query) {
	const needle = typeof query === 'string' ? query.trim() : ''
	const source = Array.isArray(turns) ? turns : []
	const hits = []
	let total = 0
	for (const item of source) {
		const rawPrompts = Array.isArray(item && item.prompts) && item.prompts.length > 0
			? item.prompts
			: [item && item.prompt]
		const prompts = rawPrompts.map((text) => highlightParts(text, needle))
		const answer = highlightParts(item && item.answer, needle)
		const matches = prompts.reduce((sum, parts) => sum + parts.filter((part) => part.hit).length, 0)
			+ answer.filter((part) => part.hit).length
		if (needle !== '' && matches === 0) continue
		if (needle !== '') total += matches
		hits.push({ item, prompt: prompts[0] || [], prompts, answer, matches })
	}
	return { query: needle, hits, total, matchedTurns: needle === '' ? source.length : hits.length }
}

/**
 * 订阅 paneStore 的 React 钩子（仓库没有依赖 useSyncExternalStore，沿用 useState+useEffect）。
 * @returns 当前 `{sessionId, turn, hidden}`
 */
export function usePane() {
	const [state, setState] = react.useState(() => paneStore.getState())
	react.useEffect(() => {
		setState(paneStore.getState())
		return paneStore.subscribe(setState)
	}, [])
	return state
}

/**
 * 拉一条分支的完整对话。
 * @param api - 客户端 API（`api.conversation(id)`）
 * @param sessionId - 分支会话 id，null 表示没有选中
 * @param revision - 大纲 revision；变化即重新拉取
 * @returns `{data, error, loading, retry}`；`retry()` 会丢掉缓存、强制重拉
 */
export function useConversation(api, sessionId, revision) {
	const key = sessionId === null || sessionId === undefined ? null : `${sessionId}::${revision === undefined || revision === null ? '' : revision}`
	const cached = key !== null ? cache.get(key) : undefined
	const [state, setState] = react.useState(() => ({
		key,
		data: cached,
		error: undefined,
		loading: key !== null && cached === undefined,
	}))
	const [nonce, setNonce] = react.useState(0)
	const seq = react.useRef(0)
	// 重拉（轮询 / retry / revision 变化）时保留上一条已显示的数据：否则每 1.5s 轮询都会
	// 把「载入中…」闪出来一下（缩略图回答过程中一闪一闪的根因）。只有同一个会话第一次
	// 还没有任何数据时才显示 loading；换会话则清空。
	const sameSession = (a, b) => a !== null && b !== null && a.slice(0, a.indexOf('::')) === b.slice(0, b.indexOf('::'))
	const keepData = (previous, next) => previous.data !== undefined && (previous.key === next || sameSession(previous.key, next))
	const current = state.key === key
		? state
		: keepData(state, key)
			? { key, data: state.data, error: undefined, loading: false }
			: { key, data: undefined, error: undefined, loading: key !== null }

	react.useEffect(() => {
		if (key === null) {
			setState({ key: null, data: undefined, error: undefined, loading: false })
			return undefined
		}
		const hit = cache.get(key)
		const ticket = seq.current + 1
		seq.current = ticket
		if (hit !== undefined) {
			setState({ key, data: hit, error: undefined, loading: false })
			return undefined
		}
		let alive = true
		setState((previous) => {
			if (keepData(previous, key)) return { key, data: previous.data, error: undefined, loading: false }
			return { key, data: undefined, error: undefined, loading: true }
		})
		const ask = api && typeof api.conversation === 'function'
			? api.conversation(sessionId)
			: Promise.reject(new Error('没有可用的对话接口'))
		Promise.resolve(ask).then((body) => {
			if (!alive || seq.current !== ticket) return
			remember(key, body)
			setState({ key, data: body, error: undefined, loading: false })
		}).catch((error) => {
			if (!alive || seq.current !== ticket) return
			warn('拉取分支对话失败', error)
			setState((previous) => {
				// 刷新失败时保留已经展示的旧内容，只在第一次就没有数据时显示错误页。
				if (keepData(previous, key)) return { key, data: previous.data, error: undefined, loading: false }
				return { key, data: undefined, error: String((error && error.message) || error), loading: false }
			})
		})
		return () => { alive = false }
	}, [key, nonce])

	return {
		data: current.data,
		error: current.error,
		loading: current.loading,
		retry: () => {
			// 不能只加 nonce：effect 里命中缓存会直接 return，永远不再发请求；重试/轮询必须清掉这条缓存。
			if (key !== null) cache.delete(key)
			setNonce((value) => value + 1)
		},
	}
}

function titleOf(record, title, badge) {
	if (record && typeof record.question === 'string' && record.question.trim() !== '') {
		return record.question.replace(/\s+/g, ' ').trim().slice(0, 40)
	}
	if (typeof title === 'string' && title.trim() !== '') return title.trim()
	return badge
}

function statusTextOf(record) {
	if (record === undefined || record === null) return ''
	if (record.status === 'merged') return '已并回'
	if (record.status === 'discarded') return '已丢弃'
	return ''
}

/**
 * 右侧缩略面板。
 * @param props - `{api, sessionId, turn, meta, title, revision, isCurrent, left, top, width, height}`
 */
export function BranchPane(props) {
	const { api, sessionId, turn, meta, title, revision, running, isCurrent = false, left, top, width, height } = props
	const canHover = useHover()
	const conv = useConversation(api, sessionId, revision)
	const [query, setQuery] = react.useState('')
	const listRef = react.useRef(null)
	const record = meta && meta.record
	const badge = (meta && meta.badge) || '分支'
	const heading = titleOf(record, title, badge)
	const statusText = statusTextOf(record)
	const turns = conv.data && Array.isArray(conv.data.turns) ? conv.data.turns : []
	// 追问分支刚创建时 /conversation 里的这一轮还是 done:false；宿主 agent 从 running 变 idle 时重拉一次
	// （拿到完整回答）；状态还不知道（undefined）或仍在跑时，只要还有没答完的轮就 1.5s 轮询兜底。
	// 状态明确为 false 且轮次仍未答完（中止/失败的那轮）不再轮询。
	// 优先级：/conversation 响应里宿主实时查的 `running` > Rail 从 api.status 快照传来的 `running`
	// （api.status 对刚 fork 的分支可能是过期 false，会导致轮询被误停——真浏览器里踩过）。
	const liveRunning = conv.data && typeof conv.data.running === 'boolean' ? conv.data.running : running
	const incomplete = turns.some((item) => item !== null && item !== undefined && item.done === false)
	const seenRunning = react.useRef(undefined)
	react.useEffect(() => {
		seenRunning.current = undefined
	}, [sessionId])
	react.useEffect(() => {
		const previous = seenRunning.current
		seenRunning.current = liveRunning
		if (incomplete && liveRunning === false && previous !== false) conv.retry()
		// 面板显示的是旧数据（比如缩略图里的 genui 动作刚发了一轮，轮次还没拉进来）时，
		// 状态从「没在跑」变成「在跑」也补拉一次。已经看到未答完的轮次时不补：那会
		// 多打一次同样的请求，抢在「先显示未答完」的第一次渲染前把测试期望冲掉。
		if (turns.length > 0 && !incomplete && liveRunning === true && previous !== true) conv.retry()
	}, [liveRunning, incomplete, sessionId])
	const unknownPolls = react.useRef(0)
	react.useEffect(() => {
		if (!incomplete) {
			unknownPolls.current = 0
			return undefined
		}
		if (liveRunning === false) return undefined
		if (liveRunning === undefined) {
			unknownPolls.current += 1
			if (unknownPolls.current > 40) return undefined
		}
		const timer = setTimeout(() => conv.retry(), 1500)
		return () => clearTimeout(timer)
	}, [incomplete, liveRunning, sessionId, conv.data, conv.error])
	const searched = searchTurns(turns, query)
	const shown = searched.hits
	const searching = searched.query !== ''
	const activeRef = react.useRef(null)
	// 头部按钮跳到当前选中轮；选中轮不在自己的会话列表里（例如继承轮/图外分支）时只打开会话。
	const selectedTurn = Number.isInteger(turn) ? turns.find((item) => item !== null && item !== undefined && item.turn === turn) : undefined
	const selectedSeq = selectedTurn !== undefined && Number.isFinite(selectedTurn.seq) ? selectedTurn.seq : undefined
	const jumpOrOpen = (targetTurn, targetSeq) => {
		if (api && typeof api.jump === 'function' && Number.isInteger(targetTurn) && Number.isFinite(targetSeq)) {
			api.jump(sessionId, targetTurn, targetSeq)
			return
		}
		if (api && typeof api.open === 'function') api.open(sessionId)
	}

	react.useEffect(() => {
		const node = activeRef.current
		if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' })
	}, [turn, selectedSeq, query])

	// 换搜索词时结果回到列表顶部，避免停在上一轮的滚动位置。
	react.useEffect(() => {
		if (listRef.current && typeof listRef.current === 'object' && 'scrollTop' in listRef.current) listRef.current.scrollTop = 0
	}, [query])

	const pill = {
		fontSize: '10px', lineHeight: '16px', padding: '0 6px', borderRadius: '8px',
		background: 'var(--dsw-alias-bg-layer-3)', color: C.muted, flexShrink: 0,
	}
	const button = {
		background: 'transparent', border: '1px solid transparent', borderRadius: '6px',
		fontSize: '11px', lineHeight: '18px', padding: '2px 6px', cursor: 'pointer',
		fontFamily: 'inherit', flexShrink: 0,
	}
	const label = { fontSize: '10px', color: C.muted, marginTop: '6px' }
	const body = { fontSize: '12px', lineHeight: '1.6', color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }
	const turnTitle = { fontSize: '14px', fontWeight: 700, color: C.text, lineHeight: '20px' }
	const mark = { background: 'rgba(255,196,0,.35)', color: 'inherit', borderRadius: '2px', padding: '0 1px' }
	// genui 动作的回传口：发进当前分支会话，并立刻重拉一次面板（发完可能马上又出新轮）。
	const sendAnswer = (text) => {
		if (!api || typeof api.sendTo !== 'function') return Promise.reject(new Error('当前宿主没有会话发送接口'))
		return Promise.resolve(api.sendTo(sessionId, text)).then(() => {
			conv.retry()
			return undefined
		})
	}
	const renderParts = (parts, prefix) => parts.map((part, index) => h('span', {
		key: `${prefix}${index}`,
		'data-dsh-chat-tree-hit': part.hit ? '1' : undefined,
		style: part.hit ? mark : undefined,
	}, part.text))

	const header = h('div', {
		style: {
			display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px',
			padding: '10px 12px', borderBottom: `1px solid ${C.line}`, flexShrink: 0,
		},
	},
	h('div', { style: { minWidth: 0, flex: 1 } },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
			h('span', { style: pill }, badge),
			h('span', {
				style: { fontSize: '12px', fontWeight: 600, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
				title: heading,
			}, heading),
			statusText === '' ? null : h('span', { style: { fontSize: '10px', color: C.muted, flexShrink: 0 } }, statusText),
		),
		h('div', { style: { fontSize: '10px', color: C.muted, marginTop: '4px' } }, `共 ${turns.length} 轮 · ${isCurrent ? '当前会话' : '仅这条分支自己的对话'}`),
	),
	h('div', { style: { display: 'flex', alignItems: 'center', gap: '2px', flexShrink: 0 } },
		h('button', {
			title: selectedSeq === undefined ? '打开这条分支的会话' : '在对话中打开并跳到选中的这一轮',
			style: Object.assign({}, button, { color: C.accent }),
			onClick: () => jumpOrOpen(selectedSeq === undefined ? undefined : turn, selectedSeq),
		}, selectedSeq === undefined ? '打开会话' : '跳到对话'),
		h('button', {
			title: '关闭面板',
			style: Object.assign({}, button, { color: C.muted, fontSize: '14px' }),
			onClick: () => paneStore.dismiss(),
		}, '×'),
	))

	let contentState = 'ready'
	let content
	if (conv.loading) {
		contentState = 'loading'
		content = h('div', { style: { fontSize: '12px', color: C.muted } }, '载入中…')
	} else if (conv.error !== undefined) {
		contentState = 'error'
		content = h('div', null,
			h('div', { style: { fontSize: '12px', color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, conv.error),
			h('button', {
				style: Object.assign({}, button, { color: C.accent, marginTop: '6px', padding: '2px 0' }),
				onClick: () => conv.retry(),
			}, '重试'),
		)
	} else if (turns.length === 0) {
		contentState = 'empty'
		content = h('div', { style: { fontSize: '12px', color: C.muted } }, isCurrent ? '当前会话还没有对话内容' : '这条分支还没有对话内容')
	} else if (searching && shown.length === 0) {
		contentState = 'empty'
		content = h('div', { 'data-dsh-chat-tree-search-empty': '1', style: { fontSize: '12px', color: C.muted, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, `没有找到匹配「${query.trim()}」的对话内容`)
	} else {
		content = shown.map((match) => {
			const item = match.item || {}
			const active = turn !== null && turn !== undefined && item.turn === turn
			return h('div', {
				key: `turn${item.turn}`,
				ref: active ? activeRef : null,
				'data-dsh-chat-tree-turn': String(item.turn),
				'data-dsh-chat-tree-turn-active': active ? 'true' : undefined,
				style: {
					padding: '10px 8px 12px', marginBottom: '14px', borderRadius: '8px',
					background: active ? 'var(--dsw-alias-bg-layer-3)' : 'transparent',
				},
			},
			h('div', { style: { display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: '6px', fontSize: '10px', color: C.muted, marginBottom: '12px' } },
				h('span', null),
				h('span', { style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px', minWidth: 0 } },
					h('span', { style: turnTitle }, `第 ${item.turn} 轮${item.compact === true ? ' · 已压缩' : ''}`),
					searching ? h('span', { style: pill }, `命中 ${match.matches} 处`) : null),
				Number.isFinite(item.seq) && api && typeof api.jump === 'function' ? h('button', {
					title: `跳到第 ${item.turn} 轮`,
					style: Object.assign({}, button, { color: C.accent, fontSize: '10px', lineHeight: '16px', padding: '0 4px', justifySelf: 'end' }),
					onClick: () => api.jump(sessionId, item.turn, item.seq),
				}, '跳到这轮') : h('span', null)),
			...(match.prompts || [match.prompt]).flatMap((parts, index) => [
				h('div', {
					key: `pl${item.turn}-${index}`,
					style: index === 0 ? label : Object.assign({}, label, { marginTop: '10px' }),
				}, index === 0 ? '你' : '你 · 插话'),
				h('div', {
					key: `p${item.turn}-${index}`,
					style: body,
				}, renderParts(parts || [{ text: '', hit: false }], `p${item.turn}-${index}-`)),
			]),
			h('div', { style: label }, '回答'),
			!searching && item.done !== false && markdownAvailable
				? h(RichAnswer, {
					key: `rich${item.turn}`,
					text: typeof item.answer === 'string' ? item.answer : '',
					sessionId,
					eventSeq: Number.isFinite(item.seq) ? item.seq : Number.isFinite(item.endSeq) ? item.endSeq : item.turn,
					send: sendAnswer,
					style: { marginTop: '2px' },
				})
				: h('div', { style: body }, renderParts(match.answer || [{ text: typeof item.answer === 'string' ? item.answer : '', hit: false }], `a${item.turn}-`)),
			item.done === false ? h('div', { style: { fontSize: '10px', color: C.muted, marginTop: '4px' } }, '（这一轮没有答完）') : null)
		})
	}

	return h('div', {
		'data-dsh-chat-tree-pane': '1',
		style: {
			position: 'fixed', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
			zIndex: 39, pointerEvents: 'auto', display: 'flex', flexDirection: 'column', overflow: 'hidden',
			boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)',
			border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '10px',
			boxShadow: '0 4px 16px rgba(0,0,0,.08)',
			font: '12px/1.5 -apple-system,"Segoe UI","PingFang SC",sans-serif', color: C.text,
		},
	},
	header,
	conv.error !== undefined || conv.loading || turns.length === 0 ? null : h('div', {
		'data-dsh-chat-tree-search': '1',
		style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderBottom: `1px solid ${C.line}`, flexShrink: 0 },
	},
	h('input', {
		type: 'search', value: query, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
		placeholder: '搜索对话内容…', 'aria-label': '搜索对话内容',
		'data-dsh-chat-tree-search-input': '1',
		style: {
			flex: 1, minWidth: 0, boxSizing: 'border-box', background: C.input, color: C.text,
			border: `1px solid ${C.line}`, borderRadius: '6px', outline: 'none',
			font: 'inherit', fontSize: canHover ? '12px' : '16px', padding: '5px 8px',
		},
		onClick: (event) => event.stopPropagation(),
		onKeyDown: (event) => {
			event.stopPropagation()
			if (event.key === 'Escape' && query !== '') {
				event.preventDefault()
				setQuery('')
			}
		},
		onChange: (event) => setQuery(String((event.target && event.target.value) || '')),
	}),
	searching ? h('span', {
		'data-dsh-chat-tree-search-count': '1',
		style: { fontSize: '10px', color: C.muted, flexShrink: 0, whiteSpace: 'nowrap' },
	}, `命中 ${searched.matchedTurns} 轮 / ${searched.total} 处`) : null,
	searching ? h('button', {
		title: '清空搜索', 'aria-label': '清空搜索',
		style: Object.assign({}, button, { color: C.muted, fontSize: '12px', padding: '0 4px' }),
		onClick: () => setQuery(''),
	}, '×') : null),
	h('div', {
		ref: listRef,
		'data-dsh-chat-tree-pane-state': contentState,
		style: { flex: 1, overflowY: 'auto', padding: '8px 12px' },
	}, content))
}
