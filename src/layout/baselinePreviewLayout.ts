import cytoscape from 'cytoscape';
import { EdgeData } from '../graphPreProcessing/graphPreprocessor';
import { areaOf, areaPerNode } from './nodeArea';
import { Displacement, LayoutNode, PushLayout, Rect } from './pushLayout';

interface Placement {
    position: cytoscape.Position;
    displacements: Map<string, Displacement>;
    totalMovement: number; /** How far all classes together have to move to make space. */
}

/**
 * Gives the preview the same layout as the baseline, so that the two are easy to compare.
 *
 * Classes that the refactoring adds are placed next to the class they are related to, for example an extracted
 * interface next to the class that implements it. Other classes only move when they are in the way.
 */
export class BaselinePreviewLayout {
    private readonly gap = 32; // Same as the spacing of the klay layout
    private pushLayout = new PushLayout();
    private cy: cytoscape.Core;
    private baselinePositions: Map<string, cytoscape.Position>;
    private addedEdges: EdgeData[];

    constructor(preview: cytoscape.Core, baselinePositions: Map<string, cytoscape.Position>, addedEdges: EdgeData[]) {
        this.cy = preview;
        this.baselinePositions = baselinePositions;
        this.addedEdges = addedEdges;
    }

    /** The methods and fields must be hidden, as the baseline positions are those of collapsed classes. */
    apply() {
        const newClasses = this.cy.nodes('.Type').filter((node) => !this.baselinePositions.has(node.id())).nodes();
        const newElements = newClasses.remove(); // Their packages should first get the same size as in the baseline
        this.cy.nodes('.Type').forEach((node) => {
            node.position({ ...this.baselinePositions.get(node.id())! });
        });

        newClasses.forEach((newClass) => {
            const areas = areaPerNode(this.cy);
            newClass.restore();
            this.placeNewClass(newClass, areas);
        });
        newElements.restore(); // The edges of the new classes
    }

    /** Tries each side of the related class, and uses the one for which the other classes move the least. */
    private placeNewClass(newClass: cytoscape.NodeSingular, areas: Map<string, Rect>) {
        const placements = this.candidatePositions(newClass, areas).map((position) => this.tryPosition(newClass, position, areas));
        const best = placements.reduce((best, placement) => placement.totalMovement < best.totalMovement - 1 ? placement : best);

        newClass.position(best.position);
        best.displacements.forEach((displacement, id) => {
            this.cy.getElementById(id).shift({ x: displacement.x, y: displacement.y });
        });
    }

    private tryPosition(newClass: cytoscape.NodeSingular, position: cytoscape.Position, areas: Map<string, Rect>): Placement {
        const { width, height } = this.sizeOf(areaOf(newClass));
        const newArea = {
            x1: position.x - width / 2, y1: position.y - height / 2,
            x2: position.x + width / 2, y2: position.y + height / 2,
        };
        const layoutNodes: LayoutNode[] = this.cy.nodes('.Scope, .Type').map((node) => ({
            id: node.id(),
            parentId: node.parent().first().id() ?? null,
            areaBefore: areas.get(node.id()) ?? null,
            areaAfter: areas.get(node.id()) ?? newArea,
        }));
        const displacements = this.pushLayout.resolve(layoutNodes);
        const distances = Array.from(displacements.values()).map(({ x, y }) => Math.hypot(x, y));
        const totalMovement = distances.reduce((total, distance) => total + distance, 0);
        return { position, displacements, totalMovement };
    }

    /** The positions next to the related class, starting with the preferred one. */
    private candidatePositions(newClass: cytoscape.NodeSingular, areas: Map<string, Rect>): cytoscape.Position[] {
        const { width, height } = this.sizeOf(areaOf(newClass));
        const relatedClass = this.relatedClass(newClass, areas);
        if (relatedClass === null) {
            const siblings = this.siblingsOf(newClass);
            const area = areaOf(siblings.nonempty() ? siblings : this.cy.nodes().not(newClass));
            return [{ x: (area.x1 + area.x2) / 2, y: area.y2 + this.gap + height / 2 }];
        }

        const area = areas.get(relatedClass)!;
        const centre = { x: (area.x1 + area.x2) / 2, y: (area.y1 + area.y2) / 2 };
        const above = { x: centre.x, y: area.y1 - this.gap - height / 2 };
        const below = { x: centre.x, y: area.y2 + this.gap + height / 2 };
        const right = { x: area.x2 + this.gap + width / 2, y: centre.y };
        const left = { x: area.x1 - this.gap - width / 2, y: centre.y };
        return [above, below, right, left];
    }

    /** Find a class related to the new node (for example a class (in the same package) that implements or extends the new class, or else one with another dependency) */
    private relatedClass(newClass: cytoscape.NodeSingular, areas: Map<string, Rect>): string | null {
        const siblingIds = new Set(this.siblingsOf(newClass).map((node) => node.id()));
        const isPlacedSibling = (id: string) => siblingIds.has(id) && areas.has(id);

        const subclasses = this.addedEdges
            .filter((edge) => edge.label === 'specializes' && edge.target === newClass.id())
            .map((edge) => edge.source)
            .filter(isPlacedSibling);
        const originalSubclass = subclasses.find((id) => this.baselinePositions.has(id));
        if (originalSubclass) {
            return originalSubclass;
        }

        const neighbours = this.addedEdges
            .filter((edge) => edge.source === newClass.id() || edge.target === newClass.id())
            .map((edge) => edge.source === newClass.id() ? edge.target : edge.source)
            .filter(isPlacedSibling);
        return subclasses[0] ?? neighbours[0] ?? null;
    }

    private siblingsOf(node: cytoscape.NodeSingular): cytoscape.NodeCollection {
        const parentId = node.parent().first().id();
        return this.cy.nodes('.Type').filter((other) => other.id() !== node.id() && other.parent().first().id() === parentId).nodes();
    }

    private sizeOf(area: Rect): { width: number; height: number } {
        return { width: area.x2 - area.x1, height: area.y2 - area.y1 };
    }
}
