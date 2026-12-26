/**
 * Lets a text binding that is empty on the server show a later value.
 *
 * The server writes nothing between the two markers of `${''}`, `${null}` or
 * `${undefined}`. `@lit-labs/ssr-client` then records the binding as text. So
 * lit-html expects a text node after the first marker, finds the closing
 * marker, and writes the next value into that comment (lit/lit issue 4937).
 *
 * A render in the browser records `nothing` for such a value. This records the
 * same after hydration. An empty text node would also work, but it counts as
 * slotted content and hides the default content of a `<slot>`.
 */
import { nothing, type LitElement, type ReactiveElement } from 'lit';
import { getCommittedValue, setCommittedValue } from 'lit/directive-helpers.js';
import type { ChildPart } from 'lit/directive.js';

/** lit-html keeps the root part here, and does not minify this name. */
const ROOT_PART = '_$litPart$';
const PATCHED = Symbol.for('litro.hydrateEmptyText');

function markEmptyText(part: ChildPart): void {
  const value = getCommittedValue(part);
  if (value === '' || value == null) {
    // The browser can have a value other than the server's. Text that is there stays.
    if (part.startNode && part.startNode.nextSibling === part.endNode) {
      setCommittedValue(part, nothing);
    }
    return;
  }
  if (typeof value !== 'object') return;
  // An array holds one part per item. A template instance holds its parts in
  // its only array, under a name that lit-html minifies.
  const parts = Array.isArray(value) ? value : Object.values(value).find(Array.isArray);
  for (const child of parts ?? []) {
    // Attribute parts have another class, and any object can be a value.
    if (child?.constructor === part.constructor) markEmptyText(child);
  }
}

type RenderRoot = Node & { [ROOT_PART]?: ChildPart };

export function fixEmptyTextHydration(litElement: typeof LitElement): void {
  const proto = litElement.prototype as unknown as {
    update(this: ReactiveElement, changed: Map<PropertyKey, unknown>): void;
    [PATCHED]?: true;
  };
  if (proto[PATCHED]) return;
  proto[PATCHED] = true;

  const update = proto.update;
  proto.update = function (changed) {
    const root = this.renderRoot as RenderRoot;
    const hasServerContent = root[ROOT_PART] === undefined && root.firstChild !== null;
    update.call(this, changed);
    if (hasServerContent && root[ROOT_PART]) markEmptyText(root[ROOT_PART]);
  };
}
