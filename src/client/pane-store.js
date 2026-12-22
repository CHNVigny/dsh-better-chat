/**
 * 右侧分支面板的选中状态（纯 JS，无 React）。
 *
 * 结构是固定的：`{sessionId, turn, hidden}`。只有这三项真的变了才通知订阅者，
 * 避免同一次点击/同一条广播让面板白重画一轮。
 */

const paneInitial = () => ({ sessionId: null, turn: null, hidden: false })

let paneState = paneInitial()
const paneListeners = new Set()

function paneSame(a, b) {
	return a.sessionId === b.sessionId && a.turn === b.turn && a.hidden === b.hidden
}

function paneNotify() {
	for (const listener of [...paneListeners]) {
		try {
			listener(paneState)
		} catch {
			// 单个订阅者出错不打断其余订阅者
		}
	}
}

export const paneStore = {
	/** 当前状态。 */
	getState() {
		return paneState
	},
	/**
	 * 订阅状态变化。
	 * @param fn - 回调 `(state) => void`
	 * @returns 退订函数
	 */
	subscribe(fn) {
		if (typeof fn !== 'function') return () => {}
		paneListeners.add(fn)
		return () => paneListeners.delete(fn)
	},
	/**
	 * 选中一条分支（或其中某一轮）。
	 * @param sessionId - 分支会话 id
	 * @param turn - 要定位的轮次；可为 null
	 */
	select(sessionId, turn) {
		const next = { sessionId: sessionId ?? null, turn: turn ?? null, hidden: false }
		if (paneSame(paneState, next)) return
		paneState = next
		paneNotify()
	},
	/** 关闭面板：记住隐藏意愿，保留选中的会话。 */
	dismiss() {
		if (paneState.hidden) return
		paneState = { sessionId: paneState.sessionId, turn: paneState.turn, hidden: true }
		paneNotify()
	},
	/** 回到初始状态（切换当前会话时用）。 */
	reset() {
		const next = paneInitial()
		if (paneSame(paneState, next)) return
		paneState = next
		paneNotify()
	},
}
