/**
 * 追问分支的共享刷新信号 + 最近一次 `/outlines` 快照。
 *
 * 【为什么是模块级 store】尾部条目（`conversation.chat.turnTail`）挂在聊天区里，
 * 和 Rail 不在同一棵 React 子树。并回 / 丢弃 / 重新打开都**不改变会话列表**，
 * `listStamp` 不变 → `useOutlines` 不会重拉 → 占位行永远不出现。所以写操作成功后
 * 必须 `bump()` 一次，让 `useOutlines` 重新拉 `/outlines`；拉回来的结果 `publish`
 * 到这里，尾部条目只读这里，不自己发请求。
 */

const state = {
	outlines: undefined,
	cwd: undefined,
	error: undefined,
	version: 0,
	nonce: 0,
}

/** 订阅者集合（Rail 的 useOutlines、尾部组件等）。 */
const listeners = new Set()

/** 通知所有订阅者。单个回调抛错不拦别的（一个组件坏了不能拖死整条刷新链）。 */
function notify() {
	state.version += 1
	for (const listener of [...listeners]) {
		try {
			listener()
		} catch {
			// 单个订阅者出错不打断其余刷新；浏览器半不许 console.*（lint 规矩）
		}
	}
}

/** 顶层 `branches` 可能是数组（`/outlines` 现在的形状）也可能是对象（账本原样），统一成数组。 */
export function branchesList(outlines) {
	const branches = outlines && outlines.branches
	if (Array.isArray(branches)) return branches.filter((branch) => branch !== null && typeof branch === 'object')
	if (branches !== null && typeof branches === 'object') {
		return Object.entries(branches).map(([id, branch]) => Object.assign({ id }, branch)).filter((branch) => typeof branch.id === 'string')
	}
	return []
}

/** 顶层 `merges`（只该带 pending 的）统一成数组。 */
export function mergesList(outlines) {
	const merges = outlines && outlines.merges
	if (Array.isArray(merges)) return merges.filter((merge) => merge !== null && typeof merge === 'object')
	if (merges !== null && typeof merges === 'object') {
		return Object.entries(merges).map(([id, merge]) => Object.assign({ id }, merge)).filter((merge) => typeof merge.id === 'string')
	}
	return []
}

export const checkoutStore = {
	/** 共享刷新信号：nonce +1，通知所有订阅者（useOutlines 会重拉）。 */
	bump() {
		state.nonce += 1
		notify()
	},
	/** 当前 nonce（测试 / 调试用）。 */
	getNonce() {
		return state.nonce
	},
	/** 订阅刷新；返回退订函数。 */
	subscribe(listener) {
		if (typeof listener !== 'function') return () => {}
		listeners.add(listener)
		return () => listeners.delete(listener)
	},
	/** 最新快照（新对象，React 靠它判断要重画）。 */
	getSnapshot() {
		return { outlines: state.outlines, cwd: state.cwd, error: state.error, nonce: state.nonce, version: state.version }
	},
	/** useOutlines 每次成功拉取后调用：记下最新大纲。 */
	publish(outlines, cwd) {
		state.outlines = outlines
		state.cwd = cwd
		state.error = undefined
		notify()
	},
	/** useOutlines 拉取失败时调用：记下错误，但保留上一次的大纲。 */
	setError(error) {
		state.error = error
		notify()
	},
	/** 测试用：清空 store。 */
	reset() {
		state.outlines = undefined
		state.cwd = undefined
		state.error = undefined
		state.nonce = 0
		notify()
	},
}
