/** Code-unit order, which is stable across platforms and locales. */
export function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

/** Lexicographic comparison of id sequences, with shorter prefixes first. */
export function compareIdSequences(
  left: readonly string[],
  right: readonly string[],
): number {
  const sharedLength = Math.min(left.length, right.length);

  for (let index = 0; index < sharedLength; index += 1) {
    const difference = compareStrings(left[index] ?? "", right[index] ?? "");

    if (difference !== 0) {
      return difference;
    }
  }

  return left.length - right.length;
}

/** A binary min-heap used to keep deterministic ready queues small and ordered. */
export class MinHeap {
  private readonly values: string[] = [];

  constructor(
    private readonly compare: (
      left: string,
      right: string,
    ) => number = compareStrings,
  ) {}

  get size(): number {
    return this.values.length;
  }

  push(value: string): void {
    this.values.push(value);
    let index = this.values.length - 1;

    while (index > 0) {
      const parentIndex = Math.floor((index - 1) / 2);
      const parent = this.values[parentIndex];

      if (parent === undefined || this.compare(parent, value) <= 0) {
        break;
      }

      this.values[index] = parent;
      index = parentIndex;
    }

    this.values[index] = value;
  }

  pop(): string | undefined {
    const root = this.values[0];

    if (root === undefined) {
      return undefined;
    }

    const tail = this.values.pop();

    if (tail === undefined || this.values.length === 0) {
      return root;
    }

    let index = 0;

    while (true) {
      const leftIndex = index * 2 + 1;
      const left = this.values[leftIndex];

      if (left === undefined) {
        break;
      }

      const rightIndex = leftIndex + 1;
      const right = this.values[rightIndex];
      const childIndex =
        right !== undefined && this.compare(right, left) < 0
          ? rightIndex
          : leftIndex;
      const child = this.values[childIndex];

      if (child === undefined || this.compare(tail, child) <= 0) {
        break;
      }

      this.values[index] = child;
      index = childIndex;
    }

    this.values[index] = tail;
    return root;
  }
}
