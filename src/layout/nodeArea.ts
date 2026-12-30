import cytoscape from 'cytoscape';
import { Rect } from './pushLayout';

/** The area that a node covers, including its border and label. */
export const areaOf = (nodes: cytoscape.CollectionReturnValue | cytoscape.NodeCollection | cytoscape.NodeSingular): Rect => {
    const { x1, y1, x2, y2 } = nodes.boundingBox({ includeEdges: false, includeOverlays: false });
    return { x1, y1, x2, y2 };
};

/** The area of every package and class. */
export const areaPerNode = (cy: cytoscape.Core): Map<string, Rect> => {
    return new Map(cy.nodes('.Scope, .Type').map((node) => [node.id(), areaOf(node)]));
};
