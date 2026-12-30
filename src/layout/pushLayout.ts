export interface Rect { x1: number; y1: number; x2: number; y2: number }
export interface Displacement { x: number; y: number }

export interface LayoutNode {
    id: string;
    parentId: string | null; /** Id of the surrounding package, or null for a node at the top level. */
    areaBefore: Rect | null; /** Area in the original layout, or null for a node that was added to it. */
    areaAfter: Rect; /** Area after the node has grown. Ignored for a node with children, because its area follows from them. */
}

type Axis = 'x' | 'y';
/** 'isChanged' is true for an added node and for a node that has grown itself, not for a package of which only the content changed. */
interface Box { before: Rect; after: Rect; isChanged: boolean }
/** 'low' stays left of (x) or above (y) 'high', with at least 'gap' in between. Both are indices of boxes. */
interface Constraint { low: number; high: number; gap: number }

const start = (rect: Rect, axis: Axis) => axis === 'x' ? rect.x1 : rect.y1;
const end = (rect: Rect, axis: Axis) => axis === 'x' ? rect.x2 : rect.y2;
const centre = (rect: Rect, axis: Axis) => (start(rect, axis) + end(rect, axis)) / 2;

/**
 * Makes space for nodes that have grown or were added, by pushing the surrounding nodes aside.
 *
 * Nodes keep their relative order: a node that was left of (or above) another node stays there. A pushed node pushes
 * the next one, and nodes that are not in the way stay where they are. This is done per package, from the innermost
 * to the outermost, because a package grows with its content and then has to push its neighbours as well.
 *
 * It only works with rectangles and does not know the graph, so it can be used for any change to a layout.
 */
export class PushLayout {
    private margin: number;

    /** @param margin space between two nodes, unless they were already closer together */
    constructor(margin: number = 20) {
        this.margin = margin;
    }

    /** Returns how far each node without children has to move. */
    resolve(nodes: LayoutNode[]): Map<string, Displacement> {
        const childrenOf = new Map<string | null, LayoutNode[]>();
        for (const node of nodes) {
            childrenOf.set(node.parentId, [...(childrenOf.get(node.parentId) ?? []), node]);
        }
        const displacements = new Map<string, Displacement>();
        this.arrangeChildren(null, childrenOf, displacements);
        return displacements;
    }

    /** Separates the children of a package, and returns the area that they cover afterwards. */
    private arrangeChildren(parent: string | null, childrenOf: Map<string | null, LayoutNode[]>, displacements: Map<string, Displacement>): Rect {
        const children = childrenOf.get(parent) ?? [];
        const boxes = children.map((child) => {
            const after = childrenOf.has(child.id)
                ? this.arrangePackage(child, childrenOf, displacements)
                : child.areaAfter;
            const isChanged = child.areaBefore === null || (!childrenOf.has(child.id) && this.hasOtherSize(child.areaBefore, after));
            return { before: child.areaBefore ?? after, after, isChanged };
        });

        const moves = this.separate(boxes);
        children.forEach((child, index) => this.moveNode(child.id, moves[index], childrenOf, displacements));
        return this.surrounding(boxes.map((box, index) => this.moveRect(box.after, moves[index])));
    }

    /** Arranges the content of a package, and returns its new area with the same border around the content as before. */
    private arrangePackage(node: LayoutNode, childrenOf: Map<string | null, LayoutNode[]>, displacements: Map<string, Displacement>): Rect {
        const content = this.arrangeChildren(node.id, childrenOf, displacements);
        const originalChildren = (childrenOf.get(node.id) ?? []).flatMap((child) => child.areaBefore ?? []);
        if (node.areaBefore === null || originalChildren.length === 0) {
            return content;
        }
        const originalContent = this.surrounding(originalChildren);
        return {
            x1: content.x1 + node.areaBefore.x1 - originalContent.x1,
            y1: content.y1 + node.areaBefore.y1 - originalContent.y1,
            x2: content.x2 + node.areaBefore.x2 - originalContent.x2,
            y2: content.y2 + node.areaBefore.y2 - originalContent.y2,
        };
    }

    /** Moves a node, or everything inside it when it is a package. */
    private moveNode(id: string, move: Displacement, childrenOf: Map<string | null, LayoutNode[]>, displacements: Map<string, Displacement>) {
        const children = childrenOf.get(id);
        if (children) {
            children.forEach((child) => this.moveNode(child.id, move, childrenOf, displacements));
            return;
        }
        const current = displacements.get(id) ?? { x: 0, y: 0 };
        displacements.set(id, { x: current.x + move.x, y: current.y + move.y });
    }

    private separate(boxes: Box[]): Displacement[] {
        const constraints: { [axis in Axis]: Constraint[] } = { x: [], y: [] };
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const axis = this.separatingAxis(boxes[i], boxes[j]);
                constraints[axis].push(this.createConstraint(boxes, i, j, axis));
            }
        }
        const movesX = this.push(boxes, constraints.x, 'x');
        const movesY = this.push(boxes, constraints.y, 'y');
        return boxes.map((_, index) => ({ x: movesX[index], y: movesY[index] }));
    }

    /** The axis on which two boxes were apart. If that holds for both axes or none, the one that needs the least pushing. */
    private separatingAxis(a: Box, b: Box): Axis {
        const wasApartX = this.originalGap(a, b, 'x') >= 0;
        const wasApartY = this.originalGap(a, b, 'y') >= 0;
        if (wasApartX !== wasApartY) {
            return wasApartX ? 'x' : 'y';
        }
        return this.currentGap(a, b, 'x') >= this.currentGap(a, b, 'y') ? 'x' : 'y';
    }

    private createConstraint(boxes: Box[], i: number, j: number, axis: Axis): Constraint {
        const originalGap = this.originalGap(boxes[i], boxes[j], axis);
        const keepsOverlap = originalGap <= 0 && !boxes[i].isChanged && !boxes[j].isChanged; // For example because the user dragged a node onto another
        const gap = originalGap > 0 || keepsOverlap ? Math.min(originalGap, this.margin) : this.margin;
        return this.isBefore(boxes[i], boxes[j], axis) ? { low: i, high: j, gap } : { low: j, high: i, gap };
    }

    private isBefore(a: Box, b: Box, axis: Axis): boolean {
        return centre(a.before, axis) <= centre(b.before, axis);
    }

    /** Negative if the boxes overlapped on this axis. */
    private originalGap(a: Box, b: Box, axis: Axis): number {
        const [low, high] = this.isBefore(a, b, axis) ? [a, b] : [b, a];
        return start(high.before, axis) - end(low.before, axis);
    }

    private currentGap(a: Box, b: Box, axis: Axis): number {
        const [low, high] = this.isBefore(a, b, axis) ? [a, b] : [b, a];
        return start(high.after, axis) - end(low.after, axis);
    }

    /**
     * Pushes everything only forward (right/down), and separately only backward (left/up). Both results satisfy all
     * constraints, and therefore their average does too. The average spreads the movement over both sides.
     */
    private push(boxes: Box[], constraints: Constraint[], axis: Axis): number[] {
        const rank = this.rankByPosition(boxes, axis);
        const shortage = ({ low, high, gap }: Constraint) => end(boxes[low].after, axis) + gap - start(boxes[high].after, axis);

        const forward = boxes.map(() => 0);
        const fromFirst = [...constraints].sort((a, b) => rank[a.low] - rank[b.low]);
        for (const constraint of fromFirst) {
            forward[constraint.high] = Math.max(forward[constraint.high], forward[constraint.low] + shortage(constraint));
        }

        const backward = boxes.map(() => 0);
        const fromLast = [...constraints].sort((a, b) => rank[b.high] - rank[a.high]);
        for (const constraint of fromLast) {
            backward[constraint.low] = Math.min(backward[constraint.low], backward[constraint.high] - shortage(constraint));
        }

        return boxes.map((_, index) => (forward[index] + backward[index]) / 2);
    }

    /** The position of each box in the original order. Boxes with the same centre keep the order of the input. */
    private rankByPosition(boxes: Box[], axis: Axis): number[] {
        const order = boxes.map((_, index) => index)
            .sort((a, b) => centre(boxes[a].before, axis) - centre(boxes[b].before, axis) || a - b);
        const rank: number[] = [];
        order.forEach((boxIndex, position) => rank[boxIndex] = position);
        return rank;
    }

    private hasOtherSize(a: Rect, b: Rect): boolean {
        const widthDifference = (a.x2 - a.x1) - (b.x2 - b.x1);
        const heightDifference = (a.y2 - a.y1) - (b.y2 - b.y1);
        return Math.abs(widthDifference) > 0.01 || Math.abs(heightDifference) > 0.01;
    }

    private moveRect(rect: Rect, move: Displacement): Rect {
        return { x1: rect.x1 + move.x, y1: rect.y1 + move.y, x2: rect.x2 + move.x, y2: rect.y2 + move.y };
    }

    private surrounding(rects: Rect[]): Rect {
        return {
            x1: Math.min(...rects.map((r) => r.x1)),
            y1: Math.min(...rects.map((r) => r.y1)),
            x2: Math.max(...rects.map((r) => r.x2)),
            y2: Math.max(...rects.map((r) => r.y2)),
        };
    }
}
