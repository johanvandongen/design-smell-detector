import cytoscape from 'cytoscape';
import { NodeToggler } from '../app/nodeToggler';
import { areaOf, areaPerNode } from './nodeArea';
import { Displacement, LayoutNode, PushLayout } from './pushLayout';

/** Shows or hides the methods and fields of classes, and updates the layout for the change in size. */
export interface ExpansionLayoutStrategy {
    layoutExpandClasses(state: any, nodeToggler: NodeToggler): void;
    reset(state: any, nodeToggler: NodeToggler): void;
    /** The position of each class when the methods and fields are hidden (i.e. the when the classes are collapsed). */
    collapsedPositions(cy: cytoscape.Core): Map<string, cytoscape.Position>;
}

/** Expands classes around their centre, and uses PushLayout to push the surrounding classes and packages aside. */
export class PushExpansionLayout implements ExpansionLayoutStrategy {
    private readonly memberGap = 4;
    private pushLayout = new PushLayout();
    private originalLayout: { positions: Map<string, cytoscape.Position>; zoom: number; pan: cytoscape.Position } | null = null;

    layoutExpandClasses(state: any, nodeToggler: NodeToggler) {
        const cy: cytoscape.Core = state.cy;
        const nodes = cy.nodes('.Scope, .Type');
        this.originalLayout = {
            positions: this.currentPositions(cy),
            zoom: cy.zoom(),
            pan: { ...cy.pan() },
        };
        const areasBefore = areaPerNode(cy);

        const scc = state.stronglyConnectedComponents[state.inspect.index] ?? [];
        const expandedClasses = nodeToggler.restore(scc);
        expandedClasses.forEach((id) => this.stackMembers(cy.getElementById(id), this.originalLayout!.positions.get(id)!));

        const layoutNodes: LayoutNode[] = nodes.map((node) => ({
            id: node.id(),
            parentId: node.parent().first().id() ?? null,
            areaBefore: areasBefore.get(node.id())!,
            areaAfter: areaOf(node),
        }));
        const displacements = this.pushLayout.resolve(layoutNodes);
        this.moveClasses(cy, displacements, this.averageDisplacement(displacements, expandedClasses));
    }

    reset(state: any, nodeToggler: NodeToggler) {
        nodeToggler.toggleNodesOff();
        if (this.originalLayout === null) {
            return;
        }
        const { positions, zoom, pan } = this.originalLayout;
        positions.forEach((position, id) => state.cy.getElementById(id).position(position));
        state.cy.animate({ zoom, pan });
        this.originalLayout = null;
    }

    collapsedPositions(cy: cytoscape.Core): Map<string, cytoscape.Position> {
        return this.originalLayout?.positions ?? this.currentPositions(cy);
    }

    private currentPositions(cy: cytoscape.Core): Map<string, cytoscape.Position> {
        return new Map(cy.nodes('.Type').map((node) => [node.id(), { ...node.position() }]));
    }

    /** Places the methods and fields below each other, centred around the position of the class. */
    private stackMembers(classNode: cytoscape.CollectionReturnValue, classPosition: cytoscape.Position) {
        const members = classNode.children();
        const heights = members.map((member) => member.outerHeight());
        const totalHeight = heights.reduce((total, height) => total + height + this.memberGap, -this.memberGap);
        let top = classPosition.y - totalHeight / 2;
        members.forEach((member, index) => {
            member.position({ x: classPosition.x, y: top + heights[index] / 2 });
            top += heights[index] + this.memberGap;
        });
    }

    /** All classes move relative to the origin, so that the expanded classes on average stay in the same place on the screen. */
    private moveClasses(cy: cytoscape.Core, displacements: Map<string, Displacement>, origin: Displacement) {
        displacements.forEach((displacement, id) => {
            cy.getElementById(id).shift({ x: displacement.x - origin.x, y: displacement.y - origin.y });
        });
    }

    private averageDisplacement(displacements: Map<string, Displacement>, ids: Set<string>): Displacement {
        const average = { x: 0, y: 0 };
        ids.forEach((id) => {
            const displacement = displacements.get(id) ?? { x: 0, y: 0 };
            average.x += displacement.x / ids.size;
            average.y += displacement.y / ids.size;
        });
        return average;
    }
}
