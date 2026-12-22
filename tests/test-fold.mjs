/**
 * 左栏：只隐藏 checkout 追问分支的会话行，别的什么都不做。
 *
 * 跑法：node tests/test-fold.mjs
 *
 * @module test-fold
 */
import { check, loadClient, mount, h, tick, report } from './test-kit.mjs'
import { createDom, Element } from './kit/dom-lite.mjs'

const { __pure: pure } = await loadClient()
const { applyFold, branchIdsOf, clearFold, foldReport, sessionIdOf, unitOf, useSidebarHide } = pure
const { checkoutStore } = pure

/** 造一段宿主侧栏：标题行 + 主会话 + 三条分支 + "还有 n 条"。 */
function makeSidebar() {
	const { document: doc, body } = createDom()
	doc.querySelectorAll = (selector) => body.querySelectorAll(selector)
	const tree = new Element('div')
	tree.setAttribute('role', 'tree')
	body.appendChild(tree)
	const rows = {}
	const add = (key, props, attrs) => {
		const unit = new Element('span')
		const row = new Element('div')
		row.setAttribute('role', 'treeitem')
		row['__reactFiber$test'] = { memoizedProps: props }
		if (attrs) for (const [name, value] of Object.entries(attrs)) row.setAttribute(name, value)
		unit.appendChild(row)
		tree.appendChild(unit)
		rows[key] = { unit, row }
	}
	add('title', { group: { id: 'ws' }, currentId: 'main' })
	add('main', { node: { id: 'main' }, currentId: 'main' })
	add('open', { node: { id: 'b-open' }, currentId: 'main' })
	add('merged', { node: { id: 'b-merged' }, currentId: 'main' })
	add('discarded', { node: { id: 'b-discarded' }, currentId: 'main' })
	const more = new Element('button')
	more.textContent = '还有 3 条'
	tree.appendChild(more)
	rows.more = { unit: more, row: more }
	rows.tree = { unit: tree, row: tree }
	return { doc, tree, rows }
}

function attrsOf(el) {
	const out = {}
	for (const name of ['data-dsht-role', 'data-dsht-open', 'data-dsht-count', 'data-dsht-slot', 'data-dsht-dot', 'data-dsht-holds', 'data-dsht-busy', 'data-dsht-last', 'data-dsht-fold', 'data-dsht-hidden']) {
		const value = el.getAttribute(name)
		if (value !== null) out[name] = value
	}
	return out
}

function withDocument(doc, fn) {
	const prev = globalThis.document
	globalThis.document = doc
	try {
		return fn()
	} finally {
		globalThis.document = prev
	}
}

const branches = { branches: [
	{ id: 'b-open', status: 'open' },
	{ id: 'b-merged', status: 'merged' },
	{ id: 'b-discarded', status: 'discarded' },
] }

console.log('用例 1：分支行座位隐藏，主会话 / 标题 / Show more 行保持宿主原样，不写旧折叠记号')
{
	const { doc, rows } = makeSidebar()
	withDocument(doc, () => {
		const hidden = applyFold(branches)
		check(hidden === 3, `藏三条分支行，实际 ${hidden}`)
		for (const key of ['open', 'merged', 'discarded']) {
			check(rows[key].unit.getAttribute('data-dsht-hidden') === '1', `${key} 的座位应隐藏`)
			check(rows[key].row.getAttribute('data-dsht-hidden') === null, `${key} 的 hidden 应贴在座位而不是行上`)
		}
		for (const key of ['main', 'title', 'more']) {
			check(rows[key].unit.getAttribute('data-dsht-hidden') === null, `${key} 不应被藏`)
			check(Object.keys(attrsOf(rows[key].unit)).length === 0, `${key} 座位不应被贴 data-dsht-*：${JSON.stringify(attrsOf(rows[key].unit))}`)
			check(Object.keys(attrsOf(rows[key].row)).length === 0, `${key} 行不应被贴 data-dsht-*：${JSON.stringify(attrsOf(rows[key].row))}`)
			check((rows[key].unit.style.order || '') === '' && (rows[key].row.style.order || '') === '', `${key} 不应有 order`)
		}
		for (const key of ['open', 'merged', 'discarded']) {
			check(Object.keys(attrsOf(rows[key].row)).length === 0, `${key} 行上不应有 role/order 之类的记号：${JSON.stringify(attrsOf(rows[key].row))}`)
			check(rows[key].row.querySelector('.dsht-fold') === null, `${key} 不应有箭头`)
			check((rows[key].unit.style.order || '') === '' && (rows[key].row.style.order || '') === '', `${key} 不应有 order`)
		}
		check(sessionIdOf(rows.main.row) === 'main', 'fiber 认得主会话 id')
		check(sessionIdOf(rows.title.row) === undefined, '标题行认不出会话 id')
		check(unitOf(rows.open.row) === rows.open.unit, 'unitOf 找到 HoverCard 包装')
	})
}

console.log('用例 2：账本还没到先不隐藏，到了以后补藏；并回 / 丢弃的分支只要还在账本里就仍隐藏')
{
	const { doc, rows } = makeSidebar()
	withDocument(doc, () => {
		checkoutStore.reset()
		check(applyFold() === 0, '账本未到不藏')
		check(Object.keys(attrsOf(rows.open.unit)).length === 0, '账本未到分支也不贴 hidden')
		check(foldReport().includes('未到') || foldReport().includes('暂不'), `诊断说明账本未到：${foldReport()}`)
		check(branchIdsOf(undefined) === null, '没有大纲时分支 id 是 null')
		check(branchIdsOf({ sessions: [] }) === null, '没有 branches 字段时分支 id 是 null')
		check(branchIdsOf({ branches: [] }).size === 0, '空分支账本是空集合而不是 null')
		const all = branchIdsOf({ branches: [{ id: 'here' }], branchIds: ['here', 'other-workspace'] })
		check(all.size === 2 && all.has('here') && all.has('other-workspace'), `branchIds 里的跨工作区分支也要隐藏：${JSON.stringify([...all])}`)

		checkoutStore.publish(branches)
		check(applyFold() === 3, '账本到了补藏三条')
		for (const key of ['open', 'merged', 'discarded']) check(rows[key].unit.getAttribute('data-dsht-hidden') === '1', `${key} 在账本里就隐藏`)
		check(rows.main.unit.getAttribute('data-dsht-hidden') === null, '主会话始终不藏')

		checkoutStore.publish({ branches: [{ id: 'b-open', status: 'open' }] })
		check(applyFold() === 1, '只留 b-open 时只藏一条')
		check(rows.merged.unit.getAttribute('data-dsht-hidden') === null, '不在账本里的旧 hidden 被摘掉')
		checkoutStore.reset()
	})
}

console.log('用例 3：旧版本留下的折叠记号 / 内联 order / 箭头样式会被清掉')
{
	const { doc, rows } = makeSidebar()
	withDocument(doc, () => {
		rows.tree.unit.setAttribute('data-dsht-fold', 'group')
		rows.open.row.setAttribute('data-dsht-role', 'branch')
		rows.open.row.setAttribute('data-dsht-open', '1')
		rows.open.row.setAttribute('data-dsht-last', '1')
		rows.main.row.setAttribute('data-dsht-role', 'head')
		rows.main.row.setAttribute('data-dsht-count', '3')
		rows.main.unit.style.order = '1'
		rows.open.unit.style.order = '4'
		const arrow = new Element('button')
		arrow.setAttribute('class', 'dsht-fold')
		rows.main.row.appendChild(arrow)
		const oldStyle = doc.createElement('style')
		oldStyle.setAttribute('data-dsh-tree', 'sidebar-fold')
		oldStyle.textContent = '/* 旧版样式 */'
		doc.head.appendChild(oldStyle)
		applyFold(branches)
		check(rows.tree.unit.getAttribute('data-dsht-fold') === null, '旧容器记号清掉')
		check(Object.keys(attrsOf(rows.open.row)).length === 0, `旧分支行记号清掉：${JSON.stringify(attrsOf(rows.open.row))}`)
		check(Object.keys(attrsOf(rows.main.row)).length === 0, `旧树头记号清掉：${JSON.stringify(attrsOf(rows.main.row))}`)
		check(rows.main.unit.style.order === '' && rows.open.unit.style.order === '', '旧内联 order 清掉')
		check(rows.main.row.querySelector('.dsht-fold') === null, '旧箭头移除')
		check(rows.open.unit.getAttribute('data-dsht-hidden') === '1', '清完后分支照常隐藏')
		check(doc.head.querySelector('style[data-dsh-tree="sidebar-fold"]') !== null, 'applyFold 不该移除正在用的样式表')
		rows.more.unit.style.order = '6'
		clearFold()
		check(rows.open.unit.getAttribute('data-dsht-hidden') === null, 'clearFold 摘掉 hidden')
		check(rows.more.unit.style.order === '', 'clearFold 清掉无 dsht 属性容器子项的内联 order')
		check(doc.head.querySelector('style[data-dsh-tree="sidebar-fold"]') === null, 'clearFold 移除旧 sidebar-fold 样式表')
	})
}

console.log('用例 4：useSidebarHide 监听 checkoutStore，账本晚到一帧后补藏（异步）')
{
	const { doc, rows } = makeSidebar()
	checkoutStore.reset()
	const prev = globalThis.document
	globalThis.document = doc
	const Probe = () => {
		useSidebarHide()
		return null
	}
	const card = mount(h(Probe))
	try {
		check(rows.open.unit.getAttribute('data-dsht-hidden') === null, '挂载时账本未到不藏')
		check(doc.head.querySelector('style[data-dsh-tree="sidebar-fold"]') !== null, '样式表只装一份')
		checkoutStore.publish(branches)
		await tick(60)
		check(rows.open.unit.getAttribute('data-dsht-hidden') === '1', '账本到了以后补藏')
		check(rows.main.unit.getAttribute('data-dsht-hidden') === null, '主会话不藏')
		card.unmount()
		check(rows.open.unit.getAttribute('data-dsht-hidden') === null, '卸载后 hidden 清掉')
		check(doc.head.querySelector('style[data-dsh-tree="sidebar-fold"]') === null, '卸载后样式表移除')
	} finally {
		globalThis.document = prev
		checkoutStore.reset()
	}
}

console.log('用例 5：宿主行 data-row-key 兜底（不依赖 fiber）、搜索结果行（SearchResultItem.result.id）、认不出不永久缓存')
{
	const { document: doc, body } = createDom()
	doc.querySelectorAll = (selector) => body.querySelectorAll(selector)
	const tree = new Element('div')
	tree.setAttribute('role', 'tree')
	body.appendChild(tree)
	const add = (props, attrs) => {
		const unit = new Element('span')
		const row = new Element('div')
		row.setAttribute('role', 'treeitem')
		if (attrs) for (const [name, value] of Object.entries(attrs)) row.setAttribute(name, value)
		if (props) row['__reactFiber$test'] = { memoizedProps: props }
		unit.appendChild(row)
		tree.appendChild(unit)
		return { unit, row }
	}
	// 没有 fiber，只有 data-row-key
	const keyed = add(null, { 'data-row-key': 'session:b-keyed' })
	// 搜索结果行：props 是 { result, currentId }，没有 node
	const searched = add({ result: { id: 'b-search' }, currentId: 'main' })
	// 主会话：无 data-row-key，fiber 有 node
	const main = add({ node: { id: 'main' }, currentId: 'main' })
	// 认不出的行：第一次认不出，后来挂了 fiber 应能认出（不永久缓存 undefined）
	const late = add(null)
	withDocument(doc, () => {
		check(sessionIdOf(keyed.row) === 'b-keyed', 'data-row-key="session:<id>" 可直接认出会话 id')
		check(sessionIdOf(searched.row) === 'b-search', '搜索结果行从 props.result.id 认出')
		check(sessionIdOf(main.row) === 'main', '普通行仍走 fiber node.id')
		check(sessionIdOf(late.row) === undefined, '认不出的行返回 undefined')
		late.row['__reactFiber$test'] = { memoizedProps: { node: { id: 'late' }, currentId: 'main' } }
		check(sessionIdOf(late.row) === 'late', '认不出的行不永久缓存，补上 fiber 后能认出')
		const hidden = applyFold({ branches: [{ id: 'b-keyed', status: 'open' }, { id: 'b-search', status: 'open' }, { id: 'b-merged', status: 'merged' }] })
		check(hidden === 2, `data-row-key 行与搜索行都隐藏，实际 ${hidden}`)
		check(keyed.unit.getAttribute('data-dsht-hidden') === '1', 'data-row-key 认出的分支行被隐藏')
		check(searched.unit.getAttribute('data-dsht-hidden') === '1', '搜索模式分支行被隐藏')
		check(main.unit.getAttribute('data-dsht-hidden') === null, '主会话不藏')
	})
}

report()
