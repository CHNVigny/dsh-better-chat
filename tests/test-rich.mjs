/**
 * 缩略图富回答：从宿主 primitives 里认 MarkdownText。
 *
 * 宿主 0.2 的 MarkdownText 是 React.memo 包出来的对象（typeof === 'object'），
 * 以前按 typeof function 认，导致真宿主里永远退回纯文本。这里钉住判定。
 *
 * 跑法：node tests/test-rich.mjs
 *
 * @module test-rich
 */
import { check, loadClientPure, report } from './test-kit.mjs'

const pure = await loadClientPure()
const { markdownComponentOf } = pure

console.log('用例 1：memo 组件对象也要认')
{
	const memo = { $$typeof: Symbol.for('react.memo'), type: () => null }
	check(markdownComponentOf({ MarkdownText: memo }) === memo, 'React.memo 对象应被当作 MarkdownText')
	check(markdownComponentOf({ MarkdownText: { $$typeof: Symbol.for('react.forward_ref') } }) !== undefined, 'forwardRef 对象也应被认')
	const fn = () => null
	check(markdownComponentOf({ MarkdownText: fn }) === fn, '普通函数组件照常认')
}

console.log('用例 2：缺失时安全退回')
{
	check(markdownComponentOf(undefined) === undefined, 'primitives 缺失应返回 undefined')
	check(markdownComponentOf(null) === undefined, 'primitives 为 null 应返回 undefined')
	check(markdownComponentOf({}) === undefined, '没有 MarkdownText 应返回 undefined')
	check(markdownComponentOf({ MarkdownText: null }) === undefined, 'null 不算组件')
	check(markdownComponentOf({ MarkdownText: undefined }) === undefined, 'undefined 不算组件')
	check(markdownComponentOf('nope') === undefined, '非对象模块应返回 undefined')
}

report()
