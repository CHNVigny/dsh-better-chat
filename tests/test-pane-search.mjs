/**
 * 右侧缩略面板：轮次标题更明显 + 在面板内搜索当前会话的提问 / 回答。
 *
 * 跑法：node tests/test-pane-search.mjs
 *
 * @module test-pane-search
 */
import { check, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { BranchPane, clearConversationCache, highlightParts, searchTurns, paneStore } = pure
clearConversationCache()
paneStore.reset()

const turns = [
	{ turn: 1, seq: 11, endSeq: 15, prompt: 'alpha beta', answer: 'GAMMA delta', done: true, compact: false },
	{ turn: 2, seq: 22, endSeq: 26, prompt: 'beta only', answer: 'nothing', done: true, compact: false },
	{ turn: 3, seq: 33, endSeq: 38, prompt: 'delta', answer: 'nothing else', done: true, compact: true },
]

console.log('用例 1：highlightParts 保留大小写、切出命中片段')
{
	check(JSON.stringify(highlightParts('Alpha beta ALPHA', 'alpha')) === JSON.stringify([
		{ text: 'Alpha', hit: true },
		{ text: ' beta ', hit: false },
		{ text: 'ALPHA', hit: true },
	]), '应切出两处命中并保留原文大小写')
	check(JSON.stringify(highlightParts('abc', '')) === JSON.stringify([{ text: 'abc', hit: false }]), '空搜索词返回整段原文')
	check(JSON.stringify(highlightParts('abc', '   ')) === JSON.stringify([{ text: 'abc', hit: false }]), '纯空白搜索词也等于没搜')
	check(JSON.stringify(highlightParts('', 'x')) === JSON.stringify([{ text: '', hit: false }]), '空正文也应可渲染')
}

console.log('用例 2：searchTurns 只留命中轮次，计数处数')
{
	const all = searchTurns(turns, '')
	check(all.matchedTurns === 3 && all.hits.length === 3 && all.total === 0, '空搜索返回全部轮次且不计数')
	const gamma = searchTurns(turns, 'gamma')
	check(gamma.matchedTurns === 1 && gamma.total === 1 && gamma.hits[0].item.turn === 1, 'gamma 只命中第 1 轮回答（不区分大小写）')
	check(gamma.hits[0].matches === 1 && gamma.hits[0].answer.some((part) => part.hit && part.text === 'GAMMA'), '命中片段保留原文 GAMMA')
	check(gamma.hits[0].prompt.every((part) => !part.hit), '没命中的提问不该有 hit')
	const beta = searchTurns(turns, 'beta')
	check(beta.matchedTurns === 2 && beta.total === 2 && beta.hits.map((hit) => hit.item.turn).join(',') === '1,2', 'beta 命中第 1、2 轮')
	const delta = searchTurns(turns, 'delta')
	check(delta.matchedTurns === 2 && delta.total === 2, 'delta 命中第 1 轮回答与第 3 轮提问')
	const repeated = searchTurns([{ turn: 1, prompt: 'x delta delta', answer: 'delta' }], 'delta')
	check(repeated.total === 3 && repeated.hits[0].matches === 3, '同一轮多处命中要全算')
	const none = searchTurns(turns, 'zzz')
	check(none.matchedTurns === 0 && none.hits.length === 0 && none.total === 0, '无命中应返回空')
}

console.log('用例 3：BranchPane 标题加粗放大 + 搜索过滤 / 高亮 / 空态 / 清空 / 跳转')
{
	const jumped = []
	const opened = []
	const api = {
		jump: (...args) => jumped.push(args),
		open: (id) => opened.push(id),
		conversation: async (id) => ({ id, title: 't', turns }),
	}
	const card = mount(h(BranchPane, {
		api, sessionId: 'C', turn: 1,
		meta: { badge: '分支' }, title: 't', revision: 1,
		left: 10, top: 10, width: 320, height: 600,
	}))
	try {
		await tick(30)
		const input = () => card.find((el) => el.tag === 'input' && el.props['data-dsh-chat-tree-search-input'] === '1')
		const turnBlocks = () => card.findAll((el) => typeof el.props['data-dsh-chat-tree-turn'] === 'string')
		const hits = () => card.findAll((el) => el.props['data-dsh-chat-tree-hit'] === '1')
		const count = () => card.find((el) => el.props['data-dsh-chat-tree-search-count'] === '1')

		check(input() !== undefined, '载入成功后应出现搜索框')
		check(input().props.placeholder === '搜索对话内容…', '搜索框要有占位提示')
		check(turnBlocks().length === 3, '默认显示全部 3 轮')
		const title = card.byText('第 1 轮')
		check(title !== undefined, '应找到第 1 轮标题')
		check(title.style.fontSize === '14px' && title.style.fontWeight === 700 && title.style.color === pure.C.text,
			`轮次标题应 14px / 700 / 正文色，实际 ${JSON.stringify({ fontSize: title.style.fontSize, fontWeight: title.style.fontWeight, color: title.style.color })}`)
		const titleWrap = title.parent
		check(titleWrap !== undefined && titleWrap.style.display === 'inline-flex' && titleWrap.style.justifyContent === 'center' && titleWrap.style.alignItems === 'center',
			'标题包裹层应水平居中')
		const turnRow = card.byTitle('跳到第 1 轮').parent
		check(turnRow !== undefined && turnRow.style.display === 'grid' && turnRow.style.gridTemplateColumns === '1fr auto 1fr' && turnRow.style.marginBottom === '12px',
			`轮次标题行应为三列 grid 居中且下方留 12px，实际 ${JSON.stringify(turnRow && turnRow.style)}`)
		check(turnBlocks()[0].style.padding === '10px 8px 12px' && turnBlocks()[0].style.marginBottom === '14px',
			`轮次卡片底部内边距 12px、轮末外边距 14px，实际 ${JSON.stringify(turnBlocks()[0].style)}`)

		card.fire(input(), 'onChange', { target: { value: 'gamma' } })
		await tick(20)
		check(input().props.value === 'gamma', '搜索框应反映当前输入')
		check(turnBlocks().length === 1 && turnBlocks()[0].props['data-dsh-chat-tree-turn'] === '1', '搜 gamma 只留第 1 轮')
		check(hits().length === 1 && hits()[0].textContent === 'GAMMA', '搜 gamma 应高亮原文 GAMMA')
		check(count() !== undefined && count().textContent === '命中 1 轮 / 1 处', `命中计数应显示 1 轮 / 1 处，实际 ${count() && count().textContent}`)
		check(card.find((el) => typeof el.props['data-dsh-chat-tree-turn'] === 'string' && el.props['data-dsh-chat-tree-turn'] === '2') === undefined, '没命中的第 2 轮应隐藏')

		card.fire(input(), 'onChange', { target: { value: 'beta' } })
		await tick(20)
		check(turnBlocks().length === 2, '搜 beta 显示第 1、2 轮')
		check(hits().length === 2 && count().textContent === '命中 2 轮 / 2 处', '两轮各命中 1 处')
		check(card.find((el) => String(el.textContent || '') === '命中 1 处') !== undefined, '每个命中轮应显示处数徽标')

		// 命中轮里「跳到这轮」仍可用
		const beforeJump = jumped.length
		card.fire(card.byTitle('跳到第 1 轮'), 'onClick')
		check(jumped.length === beforeJump + 1 && JSON.stringify(jumped[jumped.length - 1]) === JSON.stringify(['C', 1, 11]), '命中轮点跳到这轮应调 api.jump(C,1,11)')

		card.fire(input(), 'onChange', { target: { value: 'zzz' } })
		await tick(20)
		check(turnBlocks().length === 0 && hits().length === 0, '无命中时不显示轮次')
		const empty = card.find((el) => el.props['data-dsh-chat-tree-search-empty'] === '1')
		check(empty !== undefined && String(empty.textContent || '') === '没有找到匹配「zzz」的对话内容', '无命中应给明确空态')
		check(count().textContent === '命中 0 轮 / 0 处', '无命中计数为 0')

		card.fire(card.byTitle('清空搜索'), 'onClick')
		await tick(20)
		check(input().props.value === '' && turnBlocks().length === 3 && hits().length === 0 && count() === undefined, '清空后恢复全部轮次且计数消失')

		// Esc 也能清空
		card.fire(input(), 'onChange', { target: { value: 'delta' } })
		await tick(20)
		check(turnBlocks().length === 2, '搜 delta 显示第 1、3 轮')
		card.fire(input(), 'onKeyDown', { key: 'Escape' })
		await tick(20)
		check(input().props.value === '' && turnBlocks().length === 3, 'Esc 清空搜索')
		check(opened.length === 0, '搜索与跳转不该误调 api.open')
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

console.log('用例 4：BranchPane 显示同一轮里的插话并可搜索插话正文')
{
	clearConversationCache()
	const interject = [
		{ turn: 1, seq: 11, prompt: '第一问', prompts: ['第一问'], answer: '最终回答', done: true, compact: false },
		{ turn: 2, seq: 22, prompt: '第二问', prompts: ['第二问', '这是插话补充'], answer: '第二答', done: true, compact: false },
	]
	const api = {
		jump: () => {},
		open: () => {},
		conversation: async (id) => ({ id, title: 't', turns: interject }),
	}
	const card = mount(h(BranchPane, {
		api, sessionId: 'C-interject', turn: 2,
		meta: { badge: '分支' }, title: 't', revision: 1,
		left: 10, top: 10, width: 320, height: 600,
	}))
	try {
		await tick(30)
		check(card.byText('你 · 插话') !== undefined, '插话应显示「你 · 插话」标签')
		check(card.byText('这是插话补充') !== undefined, '插话正文应显示在缩略图里')
		const input = card.find((el) => el.tag === 'input' && el.props['data-dsh-chat-tree-search-input'] === '1')
		card.fire(input, 'onChange', { target: { value: '插话补充' } })
		await tick(20)
		const blocks = card.findAll((el) => typeof el.props['data-dsh-chat-tree-turn'] === 'string')
		check(blocks.length === 1 && blocks[0].props['data-dsh-chat-tree-turn'] === '2', '搜插话正文只留含插话的那一轮')
		check(card.findAll((el) => el.props['data-dsh-chat-tree-hit'] === '1').length === 1, '插话正文命中也高亮')
	} finally {
		card.unmount()
		clearConversationCache()
	}
}

report()
