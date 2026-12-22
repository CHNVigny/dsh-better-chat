/**
 * 并回后的子对话内联展示：把子会话里被并回的轮次按原文插到父会话岔路点下。
 *
 * @module test-merged-tail
 */
import { check, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { AskTail, MergedTail, mergedTailItems, checkoutStore, paneStore } = pure

const turnOf = (n, extra) => Object.assign({
	turn: n, seq: n * 10, endSeq: n * 10 + 5, closingSeq: n * 10 + 5, time: n,
	prompt: `第${n}问`, answer: `第${n}答`, compact: false, inherited: false, done: true,
}, extra || {})

let card
try {
	// 1. mergedTailItems：只看当前会话、当前轮；只取 nodes 里标 merged 的轮次，升序。
	const branches = [
		{ id: 'B1', parent: 'P', cutTurn: 1, status: 'merged', nodes: { 3: 'merged', 2: 'merged', 4: 'discarded', 5: 'merged' } },
		{ id: 'B2', parent: 'P', cutTurn: 2, status: 'merged', nodes: { 6: 'merged' } },
		{ id: 'B3', parent: 'Q', cutTurn: 1, status: 'merged', nodes: { 7: 'merged' } },
		{ id: 'B4', parent: 'P', cutTurn: 1, status: 'open', nodes: { 8: 'merged' } },
		{ id: 'B5', parent: 'P', cutTurn: 1, status: 'merged', nodes: { 9: 'merged', 10: 'merged' } },
	]
	const items = mergedTailItems(branches, 'P', 1)
	check(items.length === 3, `当前会话当前轮有 3 条带 merged 轮次的分支（实际 ${items.length}）`)
	check(items[0].branch.id === 'B1' && items[0].turns.join(',') === '2,3,5', `B1 只取 merged 的轮次并升序（实际 ${items[0]?.turns.join(',')}）`)
	check(items[2].branch.id === 'B5' && items[2].turns.join(',') === '9,10', 'B5 的 merged 轮次同样带出')
	check(items[1].branch.id === 'B4', '重新打开过的分支里已并回的轮次仍显示')
	check(mergedTailItems(branches, 'P', 3).length === 0, '没有并回分支的轮次返回空')
	check(mergedTailItems(undefined, 'P', 1).length === 0 && mergedTailItems(branches, 'P', '1').length === 0, '非法参数返回空')
	check(mergedTailItems([{ id: 'B6', parent: 'P', cutTurn: 1, nodes: { 2: 'open' } }], 'P', 1).length === 0, 'nodes 不是 merged 的轮次不算')

	// 2. MergedTail：按需拉 /conversation，把子对话轮次原文显示出来。
	{
		const api = {
			conversation: async () => ({ turns: [turnOf(2, { prompt: '子问题', answer: '子回答' }), turnOf(3, { prompt: '没并回的', answer: '不该出现' })] }),
		}
		card = mount(h(MergedTail, { api, items: [{ branch: { id: 'B1', parent: 'P', cutTurn: 1, status: 'merged', question: '为什么？', nodes: {} }, turns: [2] }] }))
		await tick(30)
		check(card.byProp('data-dsh-chat-tree-merged-tail', '1') !== undefined, '渲染并回块')
		check(card.byProp('data-dsh-chat-tree-merged-branch', 'B1') !== undefined, '按分支 id 标出并回块')
		check(card.byProp('data-dsh-chat-tree-merged-turn', '2') !== undefined, '并回的 turn 2 被显示')
		check(card.byProp('data-dsh-chat-tree-merged-turn', '3') === undefined, '未并回的 turn 3 不显示')
		const text = card.all().map((el) => (typeof el.textContent === 'string' ? el.textContent : '')).join(' | ')
		check(text.includes('已并回') && text.includes('子问题') && text.includes('子回答'), '显示已并回标题与子对话原文')
		card.unmount()
		card = undefined
	}

	// 3. AskTail：父会话那一轮下挂了多条并回分支时，内联显示在追问入口旁边。
	{
		const outlines = {
			cwd: '/x',
			sessions: [
				{ id: 'P', cwd: '/x', title: '父', createdAt: 1, turns: [turnOf(1)] },
				{ id: 'B1', cwd: '/x', title: '分支1', parentId: 'P', forkTurn: 1, createdAt: 2, turns: [turnOf(2)] },
			],
			branches: [{ id: 'B1', parent: 'P', status: 'merged', question: '第一个追问', anchorTurn: 1, cutTurn: 1, nodes: { 2: 'merged' } }],
			merges: [],
		}
		checkoutStore.publish(outlines, '/x')
		paneStore.reset()
		const api = {
			conversation: async () => ({ turns: [turnOf(2)] }),
			checkout: async () => ({}),
		}
		card = mount(h(AskTail, { sessionId: 'P', seq: 15, turn: { turn: 1 }, api }))
		await tick(30)
		check(card.byProp('data-dsh-chat-tree-merged-tail', '1') !== undefined, 'turnTail 里出现并回子对话块')
		check(card.byProp('data-dsh-chat-tree-merged-turn', '2') !== undefined, '并回的 turn 2 显示在父会话该轮下')
		check(card.find((el) => typeof el.textContent === 'string' && el.textContent.includes('第2答')) !== undefined, '子对话回答正文可见')
		card.unmount()
		card = undefined
	}

	// 4. 追问分支里自己的轮次也能继续追问（不再隐藏入口）；继承轮次仍禁止。
	{
		const outlines = {
			cwd: '/x',
			sessions: [
				{ id: 'P', cwd: '/x', title: '父', createdAt: 1, turns: [turnOf(1)] },
				{ id: 'B1', cwd: '/x', title: '分支1', parentId: 'P', forkTurn: 1, createdAt: 2, turns: [turnOf(2, { inherited: true }), turnOf(3, { inherited: false })] },
			],
			branches: [{ id: 'B1', parent: 'P', status: 'open', question: '追问', anchorTurn: 1, cutTurn: 1 }],
			merges: [],
		}
		checkoutStore.publish(outlines, '/x')
		paneStore.reset()
		card = mount(h(AskTail, { sessionId: 'B1', turn: { turn: 3 }, seq: 35, api: { checkout: async () => ({}) } }))
		await tick(5)
		check(card.find((el) => el.props['data-dsh-chat-tree-ask'] === '1') !== undefined, '追问分支自有轮次显示追问入口')
		card.unmount()
		card = undefined

		card = mount(h(AskTail, { sessionId: 'B1', turn: { turn: 2 }, seq: 25, api: { checkout: async () => ({}) } }))
		await tick(5)
		check(card.find((el) => el.props['data-dsh-chat-tree-ask'] === '1') === undefined, '继承来的轮次不显示追问入口')
		card.unmount()
		card = undefined
	}

	console.log('✓ test-merged-tail.mjs：并回子对话内联展示与嵌套追问入口符合预期')
} finally {
	if (card !== undefined) card.unmount()
}
report()
