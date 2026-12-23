// ui/patch-html: put a re-rendered HTML string into a container by changing only what differs. An ETA tick re-renders a sheet whose
// cards or rows are the same and only their times moved; setting innerHTML again rebuilt every element, and the next layout read then
// laid all of them out from scratch (a 50-250 ms task on a phone at a big stop or a long route). When the new markup has the same shape
// as what is on screen (the same elements in the same order, with the same ids and focus keys), only the changed text and attributes are
// written, so the DOM ends up as the new markup would build it while the elements, their focus and their scroll stay. Any other change
// of shape is left to innerHTML, as before.

export interface PatchOptions {
  /** Live elements other code adds after each render (and re-adds or updates after the next): left in place and not compared. */
  skip?: string;
  /** Classes other code adds after a render (a layout decision, a ride's marks): kept on the element when its class is written. */
  keepClasses?: readonly string[];
  /** Attributes the person changes (a disclosure's `open`): kept as they are on the element when the markup differs. */
  keepAttrs?: readonly string[];
  /** Elements other code fills after a render (a timetable, fare rows): compared by tag and identity only; their attributes and
   *  children, on screen and in the new markup alike, are neither compared nor written. */
  opaque?: string;
  /** Another shape is patched too, not rebuilt: only what came or went is added or removed, and an element that is still there (the same
   *  tag, id, focus key and first class) stays, with a screen reader's place on it. */
  morph?: boolean;
}

/** Attributes that say which element this is: a different value is a different element, so the shape changed. */
const IDENTITY = ['id', 'data-focus-key'];

let parser: HTMLTemplateElement | null = null;

const children = (n: Node, skip: string | undefined): Node[] => {
  const out: Node[] = [];
  for (let c = n.firstChild; c; c = c.nextSibling) if (!skip || !(c instanceof Element) || !c.matches(skip)) out.push(c);
  return out;
};

/** Whether `next` is the element `live` again, whatever is inside it now. */
function sameNode(live: Node, next: Node, o: PatchOptions): boolean {
  if (live.nodeName !== next.nodeName) return false;
  if (live.nodeType !== Node.ELEMENT_NODE) return true;
  const a = live as Element,
    b = next as Element;
  return (
    IDENTITY.every(k => a.getAttribute(k) === b.getAttribute(k)) &&
    (!o.opaque || a.matches(o.opaque) === b.matches(o.opaque)) &&
    (!o.morph || a.classList[0] === b.classList[0])
  );
}

/** Write `next` onto the same node on screen. False once the shape differs (without `morph`, at the first difference). */
function apply(live: Node, next: Node, o: PatchOptions): boolean {
  if (live.nodeType !== Node.ELEMENT_NODE) {
    if (live.nodeValue !== next.nodeValue) live.nodeValue = next.nodeValue;
    return true;
  }
  const a = live as Element,
    b = next as Element;
  if (o.opaque && a.matches(o.opaque)) return true;
  for (const name of a.getAttributeNames())
    if (!b.hasAttribute(name) && !o.keepAttrs?.includes(name) && name !== 'class') a.removeAttribute(name);
  for (const name of b.getAttributeNames()) {
    if (name === 'class' || o.keepAttrs?.includes(name)) continue;
    const v = b.getAttribute(name)!;
    if (a.getAttribute(name) !== v) a.setAttribute(name, v);
  }
  let cls = b.getAttribute('class');
  const kept = o.keepClasses?.filter(c => a.classList.contains(c) && !b.classList.contains(c));
  if (kept?.length) cls = [cls ?? '', ...kept].join(' ').trim();
  if (cls === null) a.removeAttribute('class');
  else if (a.getAttribute('class') !== cls) a.setAttribute('class', cls);
  return applyChildren(live, next, o);
}
function applyChildren(live: Node, next: Node, o: PatchOptions): boolean {
  const x = children(live, o.skip);
  let i = 0,
    same = true;
  for (const n of children(next, undefined)) {
    const k = x.findIndex((c, j) => j >= i && sameNode(c, n, o));
    if (k !== i) same = false;
    if (!same && !o.morph) return false;
    if (k < 0) live.insertBefore(n, x[i] ?? null);
    else {
      while (i < k) (x[i++] as ChildNode).remove();
      same = apply(x[i++]!, n, o) && same;
    }
  }
  if (i < x.length) same = false;
  while (o.morph && i < x.length) (x[i++] as ChildNode).remove();
  return same;
}

/**
 * Show `html` in `el`. Returns true when it was patched in place (the same shape as on screen), false when it was rebuilt with
 * innerHTML (or, with `morph`, changed where it differs). Either way `el` then shows `html`, save the kept classes and attributes and the skipped elements.
 */
export function patchHtml(el: Element, html: string, o: PatchOptions = {}): boolean {
  parser ??= document.createElement('template');
  parser.innerHTML = html;
  const next = parser.content;
  const same = applyChildren(el, next, o);
  parser.innerHTML = '';
  if (!same && !o.morph) el.innerHTML = html;
  return same;
}
