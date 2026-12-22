/**
 * 分支面板全文缓存的有界性：每会话只留最新 revision；总条数上限 20，淘汰最旧。
 *
 * 跑法：node tests/test-pane-cache.mjs
 *
 * @module test-pane-cache
 */
import { check, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { useConversation, clearConversationCache, CONVERSATION_CACHE_MAX } = pure

let seen = null
const Probe = (props) => {
	seen = useConversation(props.api, props.sessionId, props.revision)
	return null
}

console.log('用例 1：同一会话只保留最新 revision，切回旧 revision 要重新请求')
{
	clearConversationCache()
	const calls = []
	const api = {
		conversation: async (id) => {
			calls.push(id)
			return { id, title: 't', turns: [] }
		},
	}
	const card = mount(h(Probe, { api, sessionId: 's1', revision: 1 }))
	try {
		await tick(20)
		check(calls.length === 1 && seen.data && seen.data.id === 's1', '首次拉 s1 revision 1')
		card.update(h(Probe, { api, sessionId: 's1', revision: 2 }))
		await tick(20)
		check(calls.length === 2, `新 revision 应重新拉，实际请求 ${calls.length} 次`)
		card.update(h(Probe, { api, sessionId: 's1', revision: 1 }))
		await tick(20)
		check(calls.length === 3, `同会话旧 revision 应已被淘汰、需要重拉，实际请求 ${calls.length} 次`)
	} finally {
		card.unmount()
	}
}

console.log('用例 1b：retry() 必须绕过缓存强制重拉（缓存命中时只加 nonce 不会重新请求）')
{
	clearConversationCache()
	const calls = []
	const api = {
		conversation: async (id) => {
			calls.push(id)
			return { id, title: 't', turns: [] }
		},
	}
	const card = mount(h(Probe, { api, sessionId: 's-retry', revision: 1 }))
	try {
		await tick(20)
		check(calls.length === 1, `首次拉取一次，实际 ${calls.length}`)
		seen.retry()
		await tick(30)
		check(calls.length === 2, `retry() 应绕过缓存重新请求，实际 ${calls.length}`)
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

console.log('用例 2：总条数上限 20，第 21 个会话进来后最旧的被淘汰')
{
	clearConversationCache()
	const calls = []
	const api = {
		conversation: async (id) => {
			calls.push(id)
			return { id, title: 't', turns: [] }
		},
	}
	let card = mount(h(Probe, { api, sessionId: 's0', revision: 1 }))
	try {
		await tick(20)
		for (let i = 1; i < 21; i += 1) {
			card.update(h(Probe, { api, sessionId: `s${i}`, revision: 1 }))
			await tick(10)
		}
		check(calls.length === 21, `21 个会话各拉一次，实际 ${calls.length}`)
		check(CONVERSATION_CACHE_MAX === 20, `缓存上限应为 20，实际 ${CONVERSATION_CACHE_MAX}`)
		card.update(h(Probe, { api, sessionId: 's0', revision: 1 }))
		await tick(20)
		check(calls.length === 22, `最旧的 s0 应被淘汰、重新拉取，实际请求 ${calls.length} 次`)
		card.update(h(Probe, { api, sessionId: 's20', revision: 1 }))
		await tick(20)
		check(calls.length === 22, `最新的 s20 仍在缓存里，不该再请求，实际 ${calls.length} 次`)
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

report()
