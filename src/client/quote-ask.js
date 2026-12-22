/**
 * 选中助手回复文字后的「引用文本追问」：向原生选区浮层注入第二个动作，
 * 弹出小编辑框写追问，后端按「同一条回复 = 同一个子会话」开/复用分支。
 *
 * 原生 `dsh-message-quotes` 的 `uiConversation.interactions` 是按首个认领者
 * 渲染单动作浮层（只渲染 active.id），没有多动作 API，所以只能挂在
 * `[data-text-interaction-surface]` 的 DOM 上，和原生「引用文本」并排。
 *
 * 只有助手正文（`data-chat-flow-kind="assistant-step"`、排除含 reasoning 的
 * anchorKey）可触发；目标范围会带上 `[data-chat-turn]` 与
 * `[data-conversation-session]`。纯函数 `quoteTargetOf` / `quoteAskErrorText`
 * 从 `pure.js` 暴露给离线测试。
 */
import { checkoutStore } from './checkout-store.js'
import { paneStore } from './pane-store.js'

const BUTTON_ATTR = 'data-dsh-quote-ask-button'
const EDITOR_MARK = 'data-dsh-quote-ask-editor'
const STYLE_MARK = 'data-dsh-quote-ask-style'

/**
 * 给一段选中的文字算它属于哪条会话的哪一轮；不是助手正文就返回 null。
 * @param info - `{flowKind, turn, anchorKey, sessionId, inherited}`
 * @returns `{sessionId, turn}` 或 null
 */
export function quoteTargetOf(info) {
	if (info === null || typeof info !== 'object') return null
	if (info.flowKind !== 'assistant-step') return null
	if (typeof info.anchorKey === 'string' && info.anchorKey.includes('reasoning')) return null
	if (!Number.isSafeInteger(info.turn) || info.turn < 1) return null
	if (typeof info.sessionId !== 'string' || info.sessionId === '') return null
	if (info.inherited === true) return null
	return { sessionId: info.sessionId, turn: info.turn }
}

/** 引用追问的错误码 → 给用户看的一句话。 */
export function quoteAskErrorText(error) {
	const code = String((error && error.message) || error || '')
	const map = {
		'checkout/parent-busy': '父会话正在跑，等它答完再追问',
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
		'checkout/branch-closed': '这条追问分支已合并或丢弃，先在分支面板重新打开',
		'checkout/prompt-failed': '追问没发出去，点发送再试一次',
	}
	if (map[code] !== undefined) return map[code]
	return code !== '' ? `追问失败：${code}` : '追问失败'
}

function newRequestId() {
	try {
		if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
	} catch {
		// 没有就退回时间戳
	}
	return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** 在文档里注入一次样式（引用追问按钮 + 浮层）。 */
function ensureStyle() {
	if (typeof document === 'undefined') return null
	if (document.querySelector(`style[${STYLE_MARK}]`) !== null) return null
	const style = document.createElement('style')
	style.setAttribute(STYLE_MARK, '1')
	style.textContent = `
.${BUTTON_ATTR.replace(/^data-/, '')}, [${BUTTON_ATTR}] { padding:5px 10px; border:none; border-radius:999px; background:var(--dsw-alias-button-floating-fill, rgba(127,127,127,.18)); box-shadow:var(--dsw-elevation-panel, 0 2px 8px rgba(0,0,0,.18)); color:var(--dsw-alias-label-primary, inherit); font:var(--dsw-font-xs-13, 13px/1.4 system-ui, sans-serif); cursor:pointer; margin-left:6px; white-space:nowrap; }
[${BUTTON_ATTR}]:hover { background:var(--dsw-alias-button-floating-hover, rgba(127,127,127,.28)); }
[${EDITOR_MARK}] { position:fixed; z-index:80; width:360px; max-width:calc(100vw - 16px); box-sizing:border-box; padding:12px; border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35)); border-radius:12px; background:var(--dsw-alias-bg-elevated, #1f1f24); color:var(--dsw-alias-label-primary, #f2f2f2); box-shadow:var(--dsw-elevation-panel, 0 8px 28px rgba(0,0,0,.35)); font:var(--dsw-font-s-13, 13px/1.5 system-ui, sans-serif); }
[${EDITOR_MARK}] .dsht-qa-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; font-weight:600; }
[${EDITOR_MARK}] .dsht-qa-close { border:none; background:transparent; color:inherit; cursor:pointer; font-size:16px; line-height:1; padding:2px 5px; opacity:.7; }
[${EDITOR_MARK}] .dsht-qa-close:hover { opacity:1; }
[${EDITOR_MARK}] .dsht-qa-quote { margin:0 0 8px; padding:6px 9px; border-left:3px solid var(--dsw-alias-border-l2, rgba(127,127,127,.45)); background:rgba(127,127,127,.10); border-radius:4px; white-space:pre-wrap; max-height:92px; overflow:auto; font:inherit; opacity:.9; }
[${EDITOR_MARK}] textarea { width:100%; box-sizing:border-box; min-height:72px; max-height:180px; resize:vertical; border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35)); border-radius:8px; padding:8px 9px; background:transparent; color:inherit; font:inherit; outline:none; }
[${EDITOR_MARK}] textarea:focus { border-color:var(--dsw-alias-border-focus, #6aa6ff); }
[${EDITOR_MARK}] .dsht-qa-error { min-height:18px; margin-top:6px; color:var(--dsw-alias-label-danger, #ff7a7a); font-size:12px; }
[${EDITOR_MARK}] .dsht-qa-foot { display:flex; align-items:center; justify-content:flex-end; gap:8px; margin-top:8px; }
[${EDITOR_MARK}] .dsht-qa-foot button { border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35)); border-radius:8px; padding:5px 12px; background:transparent; color:inherit; cursor:pointer; font:inherit; }
[${EDITOR_MARK}] .dsht-qa-foot button.dsht-qa-send { background:var(--dsw-alias-button-primary-fill, #4d7cff); border-color:transparent; color:var(--dsw-alias-label-primary-foreground, #fff); }
[${EDITOR_MARK}] .dsht-qa-foot button:disabled { opacity:.5; cursor:default; }
`
	;(document.head || document.documentElement).appendChild(style)
	return style
}

/** 从当前选区读出一段合法目标（或 null）。 */
function selectionInfo() {
	if (typeof window === 'undefined' || typeof document === 'undefined') return null
	const selection = window.getSelection ? window.getSelection() : null
	if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null
	const range = selection.getRangeAt(0)
	const quote = String(range.toString() || '').trim()
	if (quote === '') return null
	const node = range.commonAncestorContainer
	const element = node !== null && node.nodeType === 1 ? node : node?.parentElement
	const source = element?.closest?.('[data-text-interaction-source]')
	if (!source) return null
	if (!source.contains(range.startContainer) || !source.contains(range.endContainer)) return null
	const flowBox = source.closest('[data-chat-flow-kind]')
	const flowKind = flowBox ? flowBox.getAttribute('data-chat-flow-kind') : null
	const turnBox = source.closest('[data-chat-turn]')
	const turn = turnBox ? Number(turnBox.getAttribute('data-chat-turn')) : Number.NaN
	const sessionBox = source.closest('[data-conversation-session]')
	const sessionId = sessionBox ? sessionBox.getAttribute('data-conversation-session') : null
	const anchorBox = source.closest('[data-chat-anchor-key]')
	const anchorKey = anchorBox ? anchorBox.getAttribute('data-chat-anchor-key') : ''
	const outlines = checkoutStore.getSnapshot().outlines
	const session = (outlines && Array.isArray(outlines.sessions) ? outlines.sessions : []).find((item) => item && item.id === sessionId)
	const entry = session && Array.isArray(session.turns) ? session.turns.find((item) => item && item.turn === turn) : undefined
	const target = quoteTargetOf({ flowKind, turn, anchorKey, sessionId, inherited: entry !== undefined && entry.inherited === true })
	if (target === null) return null
	let rect
	try {
		rect = range.getBoundingClientRect()
	} catch {
		rect = null
	}
	return { quote, target, rect }
}

/** 挂载：注入样式、观察选区浮层、管理按钮与编辑框。返回清理函数。 */
export function installQuoteAsk(api) {
	if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}
	let style = ensureStyle()
	let observer = null
	let frame = null
	let button = null
	let lastInfo = null
	let state = null
	let disposed = false

	const schedule = () => {
		if (disposed || frame !== null) return
		const run = () => {
			frame = null
			sync()
		}
		if (typeof window.requestAnimationFrame === 'function') {
			frame = window.requestAnimationFrame(run)
		} else {
			frame = setTimeout(run, 0)
		}
	}

	const removeButton = () => {
		if (button !== null && button.parentElement) button.parentElement.removeChild(button)
		button = null
	}

	const onButtonDown = (event) => {
		event.preventDefault()
		event.stopPropagation()
	}
	const onButtonClick = (event) => {
		event.preventDefault()
		event.stopPropagation()
		const info = selectionInfo() ?? lastInfo
		if (info === null) return
		openEditor(info)
	}
	const createButton = () => {
		const el = document.createElement('button')
		el.type = 'button'
		el.setAttribute(BUTTON_ATTR, '1')
		el.textContent = '引用文本追问'
		el.title = '把选中的文字作为引用，追问这条回复（同一回复的多次追问在同一个子会话）'
		el.addEventListener('pointerdown', onButtonDown)
		el.addEventListener('click', onButtonClick)
		return el
	}

	const sync = () => {
		if (disposed) return
		const surfaces = [...document.querySelectorAll('[data-text-interaction-surface]')]
		const activeSurface = surfaces.find((el) => el.getAttribute('aria-hidden') !== 'true')
		const info = activeSurface ? selectionInfo() : null
		if (activeSurface === undefined || info === null) {
			removeButton()
			return
		}
		lastInfo = info
		if (button === null || button.parentElement !== activeSurface) {
			removeButton()
			button = createButton()
			activeSurface.appendChild(button)
		}
	}

	const onOutside = (event) => {
		if (state === null) return
		if (state.editor.contains(event.target)) return
		closeEditor()
	}
	const onKey = (event) => {
		if (state === null) return
		if (event.key === 'Escape') {
			event.preventDefault()
			closeEditor()
			return
		}
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
			event.preventDefault()
			sendDraft()
		}
	}

	const showError = (message) => {
		if (state === null) return
		state.error.textContent = message || ''
	}
	const refreshButtons = () => {
		if (state === null) return
		state.send.disabled = state.busy
		state.cancel.disabled = state.busy
		state.close.disabled = state.busy
		state.textarea.disabled = state.busy
		state.send.textContent = state.busy ? '发送中…' : '发送'
	}
	const closeEditor = () => {
		if (state === null) return
		document.removeEventListener('pointerdown', onOutside, true)
		document.removeEventListener('keydown', onKey, true)
		if (state.editor.parentElement) state.editor.parentElement.removeChild(state.editor)
		state = null
	}
	const placeEditor = (editor, rect) => {
		const vw = window.innerWidth || 1200
		const vh = window.innerHeight || 800
		const margin = 8
		const height = editor.offsetHeight || 240
		let left = rect && Number.isFinite(rect.left) ? rect.left : vw / 2 - 180
		left = Math.min(Math.max(margin, left), Math.max(margin, vw - 360 - margin))
		let top = rect && Number.isFinite(rect.bottom) ? rect.bottom + 8 : vh / 2 - height / 2
		if (rect && top + height > vh - margin) top = Math.max(margin, rect.top - height - 8)
		top = Math.min(Math.max(margin, top), Math.max(margin, vh - height - margin))
		editor.style.left = `${Math.round(left)}px`
		editor.style.top = `${Math.round(top)}px`
	}

	const openEditor = (info) => {
		closeEditor()
		const editor = document.createElement('div')
		editor.setAttribute(EDITOR_MARK, '1')
		editor.setAttribute('role', 'dialog')
		editor.setAttribute('aria-label', '引用文本追问')

		const head = document.createElement('div')
		head.className = 'dsht-qa-head'
		const title = document.createElement('span')
		title.textContent = '引用文本追问'
		head.appendChild(title)
		const close = document.createElement('button')
		close.type = 'button'
		close.className = 'dsht-qa-close'
		close.textContent = '×'
		close.setAttribute('aria-label', '关闭')
		head.appendChild(close)

		const quoteBox = document.createElement('blockquote')
		quoteBox.className = 'dsht-qa-quote'
		quoteBox.textContent = info.quote

		const textarea = document.createElement('textarea')
		textarea.rows = 3
		textarea.placeholder = '针对这段文字追问…'
		textarea.setAttribute('aria-label', '追问内容')

		const error = document.createElement('div')
		error.className = 'dsht-qa-error'

		const foot = document.createElement('div')
		foot.className = 'dsht-qa-foot'
		const cancel = document.createElement('button')
		cancel.type = 'button'
		cancel.textContent = '取消'
		const send = document.createElement('button')
		send.type = 'button'
		send.className = 'dsht-qa-send'
		send.textContent = '发送'
		foot.appendChild(cancel)
		foot.appendChild(send)

		editor.appendChild(head)
		editor.appendChild(quoteBox)
		editor.appendChild(textarea)
		editor.appendChild(error)
		editor.appendChild(foot)

		state = {
			editor,
			quote: info.quote,
			target: info.target,
			requestId: null,
			attemptedText: null,
			busy: false,
			error,
			textarea,
			send,
			cancel,
			close,
		}
		document.body.appendChild(editor)
		placeEditor(editor, info.rect)
		document.addEventListener('pointerdown', onOutside, true)
		document.addEventListener('keydown', onKey, true)
		close.addEventListener('click', closeEditor)
		cancel.addEventListener('click', closeEditor)
		send.addEventListener('click', sendDraft)
		textarea.addEventListener('input', () => {
			showError('')
			if (state !== null && state.attemptedText !== null && textarea.value.trim() !== state.attemptedText) state.requestId = null
		})
		textarea.focus()
		try {
			const selection = window.getSelection ? window.getSelection() : null
			selection?.removeAllRanges?.()
		} catch {
			// 清不掉选区也不耽误写追问
		}
	}

	function sendDraft() {
		if (state === null || state.busy) return
		const text = state.textarea.value.trim()
		if (text === '') {
			showError('先写一句追问')
			state.textarea.focus()
			return
		}
		if (state.requestId === null) state.requestId = newRequestId()
		state.attemptedText = text
		state.busy = true
		showError('')
		refreshButtons()
		const current = state
		api.quoteAsk({
			sessionId: current.target.sessionId,
			turn: current.target.turn,
			quote: current.quote,
			question: text,
			requestId: current.requestId,
		}).then((reply) => {
			if (state !== current) return
			if (reply !== null && typeof reply === 'object' && reply.warning === 'checkout/prompt-failed') {
				const failedId = reply.branch && typeof reply.branch.id === 'string' ? reply.branch.id : null
				if (failedId !== null) paneStore.select(failedId, null)
				current.busy = false
				refreshButtons()
				showError(quoteAskErrorText('checkout/prompt-failed'))
				return
			}
			const branchId = reply && reply.branch && typeof reply.branch.id === 'string' ? reply.branch.id : null
			if (branchId === null) {
				current.busy = false
				refreshButtons()
				showError(quoteAskErrorText(''))
				return
			}
			closeEditor()
			paneStore.select(branchId, null)
		}).catch((error) => {
			if (state !== current) return
			current.busy = false
			refreshButtons()
			showError(quoteAskErrorText(error))
		})
	}

	if (typeof MutationObserver === 'function') {
		observer = new MutationObserver(schedule)
		observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-hidden'] })
	}
	document.addEventListener('selectionchange', schedule)
	window.addEventListener('resize', schedule)
	schedule()

	return () => {
		disposed = true
		if (frame !== null) {
			if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
			else clearTimeout(frame)
			frame = null
		}
		if (observer !== null) observer.disconnect()
		document.removeEventListener('selectionchange', schedule)
		window.removeEventListener('resize', schedule)
		closeEditor()
		removeButton()
		if (style !== null && style.parentElement) style.parentElement.removeChild(style)
		style = null
		lastInfo = null
	}
}
