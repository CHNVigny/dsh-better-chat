/**
 * 右侧缩略面板：追问回答完成（running true→false）时自动重拉；
 * 状态未知时对没答完的轮次周期轮询；状态明确空闲且仍未答完（中止/失败）则不空转。
 *
 * 跑法：node tests/test-pane-live.mjs
 *
 * @module test-pane-live
 */
import { check, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { BranchPane, clearConversationCache, paneStore } = pure
clearConversationCache()
paneStore.reset()

const baseProps = {
	sessionId: 'C-live', turn: 1,
	meta: { badge: '分支' }, title: 't', revision: 1,
	left: 10, top: 10, width: 320, height: 600,
}

console.log('用例 1：running true→false 时重拉，拿到完整回答并去掉「没有答完」')
{
	clearConversationCache()
	const calls = []
	const api = {
		conversation: async (id) => {
			calls.push(id)
			return {
				id, title: 't',
				turns: calls.length === 1
					? [{ turn: 1, seq: 11, prompt: '追问问题', answer: '', done: false, compact: false }]
					: [{ turn: 1, seq: 11, prompt: '追问问题', answer: '完整回答', done: true, compact: false }],
			}
		},
	}
	const card = mount(h(BranchPane, Object.assign({}, baseProps, { api, running: true })))
	try {
		await tick(30)
		check(calls.length === 1, `首次打开拉一次，实际 ${calls.length}`)
		check(card.find((el) => String(el.textContent || '').includes('（这一轮没有答完）')) !== undefined, '未答完时显示提示')
		card.update(h(BranchPane, Object.assign({}, baseProps, { api, running: false })))
		await tick(40)
		check(calls.length === 2, `状态变空闲应重拉一次，实际 ${calls.length}`)
		check(card.find((el) => String(el.textContent || '').includes('完整回答')) !== undefined, '重拉后应显示完整回答')
		check(card.find((el) => String(el.textContent || '').includes('（这一轮没有答完）')) === undefined, '重拉后不再显示未答完')
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

console.log('用例 2：状态明确为空闲且轮次仍未答完（中止/失败）不轮询')
{
	clearConversationCache()
	const calls = []
	const api = {
		conversation: async (id) => {
			calls.push(id)
			return { id, title: 't', turns: [{ turn: 1, seq: 11, prompt: '追问问题', answer: '', done: false, compact: false }] }
		},
	}
	const card = mount(h(BranchPane, Object.assign({}, baseProps, { api, running: false })))
	try {
		await tick(40)
		check(calls.length === 1, `初始拉一次，实际 ${calls.length}`)
		await tick(1700)
		check(calls.length === 1, `running=false 后不该继续轮询，实际 ${calls.length}`)
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

console.log('用例 3：状态未知（running undefined）且轮次未答完时轮询兜底')
{
	clearConversationCache()
	const calls = []
	const api = {
		conversation: async (id) => {
			calls.push(id)
			return {
				id, title: 't',
				turns: calls.length === 1
					? [{ turn: 1, seq: 11, prompt: '追问问题', answer: '', done: false, compact: false }]
					: [{ turn: 1, seq: 11, prompt: '追问问题', answer: '轮询拿到的回答', done: true, compact: false }],
			}
		},
	}
	const card = mount(h(BranchPane, Object.assign({}, baseProps, { api })))
	try {
		await tick(40)
		check(calls.length === 1, `初始拉一次，实际 ${calls.length}`)
		await tick(1700)
		await tick(60)
		check(calls.length >= 2, `状态未知时应轮询，实际 ${calls.length} 次`)
		check(card.find((el) => String(el.textContent || '').includes('轮询拿到的回答')) !== undefined, '轮询后应更新为完整回答')
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

console.log('用例 4：/conversation 里的 running 优先于 api.status 快照的过期 false')
{
	clearConversationCache()
	const calls = []
	const api = {
		conversation: async (id) => {
			calls.push(id)
			return calls.length === 1
				? { id, title: 't', running: true, turns: [{ turn: 1, seq: 11, prompt: '追问问题', answer: '', done: false, compact: false }] }
				: { id, title: 't', running: false, turns: [{ turn: 1, seq: 11, prompt: '追问问题', answer: '宿主状态优先的回答', done: true, compact: false }] }
		},
	}
	// 模拟真实现象：Rail 传来的 api.status 快照对刚 fork 的分支是过期的 running:false。
	const card = mount(h(BranchPane, Object.assign({}, baseProps, { api, running: false })))
	try {
		await tick(40)
		check(calls.length === 1, `初始拉一次，实际 ${calls.length}`)
		await tick(1750)
		await tick(60)
		check(calls.length >= 2, `宿主 running:true 时不能被过期快照 false 停掉轮询，实际 ${calls.length} 次`)
		check(card.find((el) => String(el.textContent || '').includes('宿主状态优先的回答')) !== undefined, '轮询后应显示完整回答')
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

console.log('用例 5：重拉（轮询 / retry）挂起期间保留旧内容，不闪「载入中…」')
{
	clearConversationCache()
	const calls = []
	let resolveSecond = null
	const api = {
		conversation: (id) => {
			calls.push(id)
			if (calls.length === 1) {
				return Promise.resolve({ id, title: 't', turns: [{ turn: 1, seq: 11, prompt: '追问问题', answer: '第一版回答', done: true, compact: false }] })
			}
			return new Promise((resolve) => { resolveSecond = resolve })
		},
	}
	const card = mount(h(BranchPane, Object.assign({}, baseProps, { api, running: false })))
	try {
		await tick(30)
		check(card.find((el) => String(el.textContent || '').includes('第一版回答')) !== undefined, '先显示第一版回答')
		// 状态从空闲变成在跑 → 补拉一次；第二次请求挂起，模拟轮询在途。
		card.update(h(BranchPane, Object.assign({}, baseProps, { api, running: true })))
		await tick(10)
		check(calls.length === 2, `补拉应已发出，实际 ${calls.length} 次`)
		check(card.find((el) => String(el.textContent || '').includes('载入中…')) === undefined, '重拉挂起期间不应显示载入中')
		check(card.find((el) => String(el.textContent || '').includes('第一版回答')) !== undefined, '重拉挂起期间应保留旧内容')
		resolveSecond({ id: 'C-live', title: 't', turns: [{ turn: 1, seq: 11, prompt: '追问问题', answer: '第二版回答', done: true, compact: false }] })
		await tick(20)
		check(card.find((el) => String(el.textContent || '').includes('第二版回答')) !== undefined, '重拉完成后应更新为新内容')
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

report()
