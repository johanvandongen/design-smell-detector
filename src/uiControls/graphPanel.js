import { PARENT_REL } from '../app/constants.js';
import { showNeighborhood } from '../graphProcessing/visualTransformations.js';

const FIT_PADDING = 100;

const parseNames = (text) => text.split(/[,\s]+/).filter((name) => name !== '');

/** Shows all nodes again, without changing the zoom. */
export const clearHighlight = (pCy) => {
	pCy.elements().removeClass('dimmed');
	pCy.elements().removeClass('highlight');
};

/** Highlights the nodes whose name contains one of the names in the text, and hides what is not connected to them. An empty text resets the graph. */
export const highlight = function (pCy, text) {
	const names = parseNames(text);
	const classes = pCy.nodes(node => names.some(name => node.data('name')?.includes(name)));

	if (names.length === 0) {
		clearHighlight(pCy);
		pCy.fit();
	} else if (classes.empty()) {
		clearHighlight(pCy); // For example a new interface, which is only in the preview. Dimming would leave an empty graph
	} else {
		pCy.elements().addClass("dimmed");
		pCy.elements(".hidden").removeClass("hidden").addClass("hidden");
		pCy.elements().removeClass("highlight");

		const edges = classes.edgesWith(classes);
		classes.removeClass("dimmed");
		edges.removeClass("dimmed");
		// pCy.nodes(isPureContainer).removeClass("dimmed");

		classes.addClass('highlight');

		showNeighborhood(classes);

		pCy.fit(classes, FIT_PADDING); // Only centering can leave all matches off screen when zoomed in on an SCC
	}
	pCy.edges(`[label = "${PARENT_REL}"]`).style("display", "none");
};
