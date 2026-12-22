/**
 * genui 缩略图适配口：adapter 登记/注销、surface 构造、挂载清理。
 *
 * 跑法：node tests/test-genui-host.mjs
 *
 * @module test-genui-host
 */
import { check, loadClient, report } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { GENUI_SURFACE, createGenuiHost, genuiHost, genuiSurface } = pure

console.log('用例 1：导出与全局 host')
{
	check(GENUI_SURFACE === 'dsh-chat-tree/pane', 'surface 来源标记固定')
	check(genuiHost !== undefined && typeof genuiHost.service.registerSidechatSurfaceAdapter === 'function', 'apply 要 provide 的 genuiSidechat 服务有登记口')
	check(genuiHost !== createGenuiHost(), '每个 createGenuiHost 造独立实例')
}

console.log('用例 2：adapter 登记、校验、注销与变更通知')
{
	const host = createGenuiHost()
	let told = 0
	const off = host.subscribe(() => { told += 1 })
	let bad = false
	try { host.service.registerSidechatSurfaceAdapter({ id: '', mount: () => {} }) } catch { bad = true }
	check(bad, '空 id 的 adapter 应被拒')
	bad = false
	try { host.service.registerSidechatSurfaceAdapter({ id: 'x', mount: 'nope' }) } catch { bad = true }
	check(bad, 'mount 不是函数的 adapter 应被拒')
	const disposed = []
	const one = host.service.registerSidechatSurfaceAdapter({ id: 'one', mount: () => () => disposed.push('one') })
	const two = host.service.registerSidechatSurfaceAdapter({ id: 'two', mount: () => () => disposed.push('two') })
	check(host.size() === 2, '登记两个 adapter 后 size 应为 2')
	check(told === 2, `每次登记都应通知订阅者，实际 ${told}`)
	one()
	check(host.size() === 1, '注销一个后 size 应为 1')
	one()
	check(host.size() === 1 && told === 3, '重复注销不应重复通知')
	const cleanup = host.mountAll(genuiSurface({ root: {}, sessionId: 's1', eventSeq: 3, text: 'x', sendPrompt: () => Promise.resolve() }))
	check(disposed.length === 0, '清理应在调用 cleanup 时才跑')
	cleanup()
	check(disposed.join(',') === 'two', `mountAll 的清理应只调到仍登记的 adapter，实际 ${disposed.join(',')}`)
	off()
	two()
}

console.log('用例 3：genuiSurface 字段与合法化')
{
	const fn = () => Promise.resolve()
	const root = {}
	const ok = genuiSurface({ root, sessionId: 'S', eventSeq: 42, text: 'hi', sendPrompt: fn })
	check(ok.root === root && ok.source === GENUI_SURFACE && ok.threadId === 'S' && ok.eventSeq === 42 && ok.contentBlockIndex === 0 && ok.text === 'hi' && ok.sendPrompt === fn, 'surface 字段应与 genui 约定一致')
	const fixed = genuiSurface({ root, sessionId: '', eventSeq: -5, text: 12 })
	check(fixed.eventSeq === 0, '负数 eventSeq 应夹到 0')
	check(fixed.threadId === '' && fixed.text === '', '非字符串 threadId/text 应退成空串')
	check(genuiSurface({ root, sessionId: 'S', eventSeq: NaN }).eventSeq === 0, 'NaN eventSeq 应为 0')
	check(genuiSurface({ root, sessionId: 'S', eventSeq: 12.9 }).eventSeq === 12, 'eventSeq 应取整')
	check(typeof fixed.sendPrompt === 'function' && typeof fixed.sendPrompt().then === 'function', '缺省 sendPrompt 也应是 Promise 函数')
}

console.log('用例 4：mountAll 把同一块 surface 交给所有 adapter，单个抛错不拦别人')
{
	const host = createGenuiHost()
	const seen = []
	host.service.registerSidechatSurfaceAdapter({ id: 'bad', mount: () => { throw new Error('boom') } })
	host.service.registerSidechatSurfaceAdapter({ id: 'good', mount: (surface) => { seen.push(surface.threadId); return () => seen.push('done') } })
	const cleanup = host.mountAll({ threadId: 'T' })
	check(seen.join(',') === 'T', '坏 adapter 不应挡住后面的 adapter')
	cleanup()
	check(seen.join(',') === 'T,done', '清理应调用好 adapter 返回的清理函数')
}

report()
