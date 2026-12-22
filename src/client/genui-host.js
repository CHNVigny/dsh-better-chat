/**
 * 接住 genui 的「通用 sidechat surface」适配器（纯逻辑，不碰 react）。
 *
 * genui 插件（`@changfenhuang/dsh-genui`）对任何提供了 `genuiSidechat` 服务的插件都会
 * 调 `registerSidechatSurfaceAdapter({ id, mount })`。本插件的浏览器半在 apply 里
 * provide 这个服务；缩略面板则把每一轮「已完成」的回答做成一块 surface 交给这些
 * adapter 挂载 —— 复用 genui 对 `dsh-ui` 代码块的渲染与动作回传，不去碰它内部实现。
 *
 * 为什么只能走这个口：主聊天的 genui 是按 `[data-chat-flow-kind="assistant-step"]`
 * 行找会话节点的，形状与右侧面板无关；伪造聊天行会把动作发到错误的会话。
 *
 * 这里的服务对象在没装 genui 时也安全：adapter 集合为空，`mountAll` 什么都不做。
 */
import { warn } from './net.js'

/** 本插件交给 genui 的 surface 来源标记；必须与 root 上的 `data-genui-surface` 一致。 */
export const GENUI_SURFACE = 'dsh-chat-tree/pane'

/**
 * 造一份 genui host：管理 adapter 登记 + 给每块 surface 调 mount。
 * @returns host 对象；`service` 是 provide 给 genui 的形状
 */
export function createGenuiHost() {
	const adapters = new Set()
	const fans = new Set()
	const tell = () => {
		for (const fn of [...fans]) {
			try {
				fn()
			} catch (error) {
				warn('genui adapter 变更通知失败', error)
			}
		}
	}
	return {
		service: {
			/**
			 * genui 的 installSidechatAdapter 会调这个。返回注销函数（Cordis effect 清理用）。
			 * @param adapter - `{ id: string, mount(surface): (() => void) | void }`
			 */
			registerSidechatSurfaceAdapter(adapter) {
				if (!adapter || typeof adapter !== 'object' || typeof adapter.id !== 'string' || adapter.id.trim() === ''
					|| typeof adapter.mount !== 'function') {
					throw new Error('registerSidechatSurfaceAdapter 需要 { id, mount }')
				}
				adapters.add(adapter)
				tell()
				return () => {
					if (adapters.delete(adapter)) tell()
				}
			},
		},
		/** 订阅 adapter 数量变化（组件在 genui 晚加载时重新挂）。 */
		subscribe(fn) {
			if (typeof fn !== 'function') return () => {}
			fans.add(fn)
			return () => fans.delete(fn)
		},
		/** 已登记的 adapter 数量。 */
		size() {
			return adapters.size
		},
		/**
		 * 把一块 surface 交给所有 adapter；返回统一清理函数。
		 * @param surface - genui 的 SidechatSurface（见 genuiSurface）
		 */
		mountAll(surface) {
			const cleanups = []
			for (const adapter of [...adapters]) {
				try {
					const cleanup = adapter.mount(surface)
					if (typeof cleanup === 'function') cleanups.push(cleanup)
				} catch (error) {
					warn('genui 缩略图挂载失败', error)
				}
			}
			return () => {
				for (const cleanup of cleanups) {
					try {
						cleanup()
					} catch (error) {
						warn('genui 缩略图卸载失败', error)
					}
				}
			}
		},
	}
}

/** 本插件的全局 genui host（apply 把它 service provide 出去，面板拿同一个对象挂 adapter）。 */
export const genuiHost = createGenuiHost()

/**
 * 给一块缩略图回答造 genui surface。
 * @param options - `{ root, sessionId, eventSeq, text, sendPrompt }`
 * @returns SidechatSurface；eventSeq 保证是非负安全整数
 */
export function genuiSurface(options) {
	const { root, sessionId, eventSeq, text, sendPrompt } = options || {}
	const seq = Number.isFinite(eventSeq) ? Math.max(0, Math.trunc(eventSeq)) : 0
	return {
		root,
		source: GENUI_SURFACE,
		threadId: typeof sessionId === 'string' ? sessionId : '',
		eventSeq: seq,
		contentBlockIndex: 0,
		text: typeof text === 'string' ? text : '',
		sendPrompt: typeof sendPrompt === 'function' ? sendPrompt : () => Promise.resolve(),
	}
}
