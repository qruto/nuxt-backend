import { cloneVNode, Comment, Fragment, isVNode, Text, type FunctionalComponent, type VNode, type VNodeChild } from 'vue'

/**
 * Render nodes made elsewhere, such as a parent's slot called with a row's
 * props, where a template cannot call it: `<VNodes :nodes="slot(row)" />`.
 * A functional component, so it adds nothing to the page around them.
 *
 * @internal
 */
export const VNodes: FunctionalComponent<{ nodes: VNodeChild }> = props => props.nodes as never
VNodes.props = ['nodes']

/**
 * The nodes a person sees in `nodes`, fragments opened: no comments, no empty
 * text. Each with a key made of the fragments' it was in: that is where Vue
 * keeps which slot a node came from.
 */
function shown(nodes: readonly VNode[], within = ''): Array<{ node: VNode, key: string }> {
  return nodes.flatMap((node, at) => {
    if (node.type === Comment) return []
    const key = `${within}:${String(node.key ?? at)}`
    if (node.type === Fragment) return Array.isArray(node.children) ? shown(node.children as VNode[], key) : []
    if (node.type === Text && typeof node.children === 'string' && !node.children.trim()) return []
    return [{ node, key }]
  })
}

/**
 * Its default slot's one node as its own root: a component whose template
 * renders one of several slots (`<Gate>`) wraps them in this, so what the
 * slot rendered is the component's root element, the one an attribute on
 * the component falls through to, rather than a fragment around it.
 * Several nodes stay as the slot gave them; none renders nothing.
 *
 * The node takes its slot's key along. Without it Vue would update one
 * slot's button into the next one's, where they are the same tag, and leave
 * it the attributes and the click handler of the first.
 *
 * @internal
 */
export const SingleRoot: FunctionalComponent = (_props, { slots }) => {
  const nodes = slots.default?.() ?? []
  const [first, ...others] = shown(nodes)
  if (!first) return null
  return others.length || !isVNode(first.node) ? nodes : cloneVNode(first.node, { key: first.key })
}
