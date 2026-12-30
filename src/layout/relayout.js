import { SCCLayoutEdges } from './sccLayoutEdges.ts';

/** Runs a layout algorithm on the whole graph. 'klay-SCC' is klay with only the edges within SCCs. */
export const relayout = function (state, layout) {
	const pCy = state.cy;

	let edges = pCy.edges();
    if (layout === 'klay-SCC') {
        edges = new SCCLayoutEdges(state).select();
        layout = 'klay';
    }

	pCy.nodes().union(edges).layout({
		name: layout,
		animate: true,
		nodeDimensionsIncludeLabels: true,
		klay: {
			direction: "DOWN",
			edgeRouting: "ORTHOGONAL",
			routeSelfLoopInside: true,
			thoroughness: 4,
			spacing: 32,
		},
	}).run();
	// Re set the expandCollapse options
	// cy.expandCollapse(generateExpColOptions(layout));
};
