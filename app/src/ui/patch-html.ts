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
}

/** Attributes that say which element this is: a different value is a different element, so the shape changed. */
const IDENTITY = ['id', 'data-focus-key'];

let parser: HTMLTemplateElement | null = null;

const children = (n: Node, skip: string | undefined): Node[] => {
  const out: Node[] = [];
  for (let c = n.firstChild; c; c = c.nextSibling) if (!skip || !(c instanceof Element) || !c.matches(skip)) out.push(c);
  return out;
};

/** Whether `live` and `next` are the same tree of elements (text may differ). */
function sameShape(live: Node, next: Node, o: PatchOptions): boolean {
  if (live.nodeType !== next.nodeType) return false;
  if (live.nodeType === Node.ELEMENT_NODE) {
    const a = live as Element,
      b = next as Element;
    if (a.tagName !== b.tagName) return false;
    for (const k of IDENTITY) if (a.getAttribute(k) !== b.getAttribute(k)) return false;
    if (o.opaque && a.matches(o.opaque)) return b.matches(o.opaque);
  } else if (live.nodeType !== Node.TEXT_NODE && live.nodeType !== Node.COMMENT_NODE) return false;
  return sameChildren(live, next, o);
}
function sameChildren(live: Node, next: Node, o: PatchOptions): boolean {
  const x = children(live, o.skip),
    y = children(next, undefined);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (!sameShape(x[i]!, y[i]!, o)) return false;
  return true;
}

function apply(live: Node, next: Node, o: PatchOptions): void {
  if (live.nodeType !== Node.ELEMENT_NODE) {
    if (live.nodeValue !== next.nodeValue) live.nodeValue = next.nodeValue;
    return;
  }
  const a = live as Element,
    b = next as Element;
  if (o.opaque && a.matches(o.opaque)) return;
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
  const x = children(live, o.skip),
    y = children(next, undefined);
  for (let i = 0; i < x.length; i++) apply(x[i]!, y[i]!, o);
}

/**
 * Show `html` in `el`. Returns true when it was patched in place (the same shape as on screen), false when it was rebuilt with
 * innerHTML. Either way `el` then shows `html`, save the kept classes and attributes and the skipped elements.
 */
export function patchHtml(el: Element, html: string, o: PatchOptions = {}): boolean {
  parser ??= document.createElement('template');
  parser.innerHTML = html;
  const next = parser.content;
  if (!el.firstChild || !sameChildren(el, next, o)) {
    parser.innerHTML = '';
    el.innerHTML = html;
    return false;
  }
  const x = children(el, o.skip),
    y = children(next, undefined);
  for (let i = 0; i < x.length; i++) apply(x[i]!, y[i]!, o);
  parser.innerHTML = '';
  return true;
}
