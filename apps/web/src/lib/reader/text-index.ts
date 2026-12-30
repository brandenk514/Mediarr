/**
 * Places in a chapter as a number of characters from its start (#440). They
 * stay the same whatever the size of the text, the font or the screen.
 */
export interface TextIndex {
  length: number;
  /** Where the character is drawn, or the next one that is; null after the last. */
  rectAt(offset: number): DOMRect | null;
  /** The first place that `isReached` is true for, as it then is for all after it. */
  firstWhere(isReached: (rect: DOMRect) => boolean): number;
  /** Where the text of an element starts, or what follows it when it has none. */
  offsetOf(element: Element): number;
}

export function indexText(root: Element): TextIndex {
  const page = root.ownerDocument;
  const walker = page.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let length = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    nodes.push(node);
    starts.push(length);
    length += node.data.length;
  }
  const range = page.createRange();

  /** The last node that starts at or before the offset. */
  function nodeAt(offset: number): number {
    let low = 0;
    let high = nodes.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (starts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  function rectAt(offset: number): DOMRect | null {
    let from = offset;
    for (let i = nodeAt(offset); i < nodes.length; i += 1) {
      const node = nodes.at(i)!;
      const start = starts.at(i)!;
      // Spaces between lines are drawn nowhere.
      const at = node.data.slice(Math.max(0, from - start)).search(/\S/);
      if (at >= 0) {
        const index = Math.max(0, from - start) + at;
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getClientRects()[0];
        if (rect !== undefined) return rect;
      }
      // Hidden, or nothing but spaces.
      from = start + node.data.length;
    }
    return null;
  }

  return {
    length,
    rectAt,
    firstWhere(isReached) {
      let low = 0;
      let high = length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const rect = rectAt(middle);
        if (rect === null || isReached(rect)) high = middle;
        else low = middle + 1;
      }
      return low;
    },
    offsetOf(element) {
      const index = nodes.findIndex(
        (node) =>
          element.contains(node) ||
          (element.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      );
      return index < 0 ? length : starts.at(index)!;
    },
  };
}
