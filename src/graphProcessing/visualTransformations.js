import { hslString, roleStereotypeColors, whiten } from "../utilities/colors.js";
import { $all } from "../utilities/shorthands.js";
import { addScratch, counterToPercentage, cumulative, nodeHasLabel, nodeHasKind, isPureContainer, repeatMiddle, edgeHasLabel } from "../utilities/utils.js";

export const recolorContainers = function (pCy) {
	const max_pkg_depth = Math.max(...pCy.nodes(isPureContainer).map((n) => n.ancestors().length));

	// Isolate containers
	pCy.nodes(isPureContainer).forEach((n) => {
		const dark = 0.75;
		const light = 0.9;
		const depth = n.ancestors().length;
		const l = light - (light-dark)*(max_pkg_depth-depth)/max_pkg_depth;
		n.style('background-color', hslString({h:0,s:0,l}));
		n.style('text-background-color', hslString({ h: 0, s: 0, l }));
	});
}

export const cacheNodeStyles = function (pCy) {
	pCy.nodes().forEach((n) => {
		const style = n.style();
        let borderColor = "grey"//style['border-color'];
        let backgroundColor = style['background-color']
        if (nodeHasLabel(n, "CD-smell")) {
            borderColor = "red";
        }
        const previewStyle = getPreviewStyle(n);
        if (previewStyle) {
            backgroundColor = previewStyle
        }
		addScratch(n, 'style_default', {
			'color': style['color'],
			'border-color': borderColor,
			'background-color': backgroundColor,
			'background-fill': style['background-fill']
		});
	});
}

const getPreviewStyle = (n) => {
    const colors = {
        'New': ["#e8f5e9", "#81c784", "#66bb6a"],
        'Modified': ["#fff3e0",	"#ffb74d", "#ffa726"],
        'Removed': ["##ffebee",	"#e57373", "#ef5350"],
    }
    const colorIndex = nodeHasLabel(n, "Expanded") ? 0 : 1
    if (nodeHasLabel(n, "New")) {
        return colors['New'][colorIndex]
    }
    if (nodeHasLabel(n, "Modified")) {
        return colors['Modified'][colorIndex]
    }
    if (nodeHasLabel(n, "Removed")) {
        return colors['Removed'][colorIndex]
    }
    return null;
}

const decreaseLiftScratch = (pCy, label) => {
    const scratchData = pCy.scratch('_lift')
    if (scratchData && Object.hasOwn(scratchData, label)) {
        if (scratchData[label] === 0) {
            return;
        }
        scratchData[label] = scratchData[label] - 1
        pCy.scratch('_lift', {...scratchData})
    }
}
const increaseLiftScratch = (pCy, label) => {
    const scratchData = pCy.scratch('_lift')
    if (!scratchData) {
        const d = {};
        d[label] = 1;
        pCy.scratch('_lift', d)
    } else if (scratchData && Object.hasOwn(scratchData, label)) {
        scratchData[label] = scratchData[label] + 1
        pCy.scratch('_lift', {...scratchData})
    } else {
        scratchData[label] = 1;
        pCy.scratch('_lift', {...scratchData})
    }
}

export const liftEdges = function (pCy, label) {
    increaseLiftScratch(pCy, label)
	const edges = pCy
		.edges((e) => edgeHasLabel(e, label))
		.filter((e) => {
			const srcId = e.source().parent().id() ? e.source().parent().id() : e.source().id();
			const tgtId = e.target().parent().id() ? e.target().parent().id() : e.target().id();
			return srcId !== tgtId;
		});
	const newEdges = {};

	edges.forEach((e) => {
		const srcId = e.source().parent().id() ? e.source().parent().id() : e.source().id();
		const tgtId = e.target().parent().id() ? e.target().parent().id() : e.target().id();
		if (!('level' in e.data('properties'))) {
			e.data('properties')['level'] = 0;
		}
		const key = `${srcId}-${e.data('label')}-${tgtId}`;
		if (!newEdges[key]) {
			newEdges[key] = {
				group: "edges", data: {
					source: srcId,
					target: tgtId,
					label: e.data('label'),
					interaction: e.data('label'),
					properties: {
						...e.data('properties'),
						level: e.data('properties.level')+1,
						weight: 0,
						bundle: [],
						metaSrc: "lifting"
					}
				}
			};
		}
		newEdges[key].data.properties["weight"] += e.data('properties.weight');
		newEdges[key].data.properties["bundle"].push(e);
	});
	pCy.add(Object.values(newEdges));
	edges.remove();

	adjustEdgeWidths(pCy);
}

export const lowerEdges = function (pCy, label) {
    decreaseLiftScratch(pCy, label)
	const maxLevel = Math.max(...pCy.edges(`[label="${label}"]`)
		.map((e) => e.data('properties.level'))
		.filter((l) => Number.isFinite(l)));
	pCy.edges(`[label="${label}"]`)
		.filter((e) => e.data('properties.level') === maxLevel)
		.forEach((edge) => {
			// console.log(edge.data('properties')['bundle'])
			if ('bundle' in edge.data('properties')) {
				try {
					edge.data('properties.bundle').forEach((bundledEdge) => {
						bundledEdge.restore();
					});
					edge.remove();
				} finally {
					;
				}
			}
		});
	adjustEdgeWidths(pCy);
};

// '_lift' counts the lifts applied to the edges of a label. '_liftSkipped' remembers the level to return to
// while the edges of a label are shown unlifted (see setEdgeVisibility in actions.js).
const setLiftScratch = (pCy, key, label, level) => pCy.scratch(key, { ...(pCy.scratch(key) || {}), [label]: level });

export const getLiftLevel = (pCy, label) => pCy.scratch('_lift')?.[label] ?? 0;
export const resetLiftLevel = (pCy, label) => setLiftScratch(pCy, '_lift', label, 0);
export const getSkippedLiftLevel = (pCy, label) => pCy.scratch('_liftSkipped')?.[label] ?? 0;
export const setSkippedLiftLevel = (pCy, label, level) => setLiftScratch(pCy, '_liftSkipped', label, level);

/** Returns the edges with every lifted edge replaced by the edges it bundles, recursively. Restores nothing. */
export const unbundleEdges = function (pCy, edges) {
	const unbundled = new Set();
	const collect = (edge) => {
		const bundle = edge.data('properties.bundle');
		if (bundle) {
			bundle.forEach(collect);
		} else {
			unbundled.add(edge);
		}
	};
	edges.forEach(collect);
	return pCy.collection([...unbundled]);
};

export const removeContainmentEdges = function (pCy) {
	pCy.edges('[label="encloses"]').remove();
}

export const adjustEdgeWidths = function (pCy) {
	pCy.edges().forEach((e) => {
		e.style('width', `${Math.pow(e.data('properties.weight'), 0.7) * 2}px`)
	});
}

export const removeExtraNodes = function (pCy) {
	const extras = pCy.nodes(n => 
		!nodeHasLabel(n, "Scope") && 
		!nodeHasLabel(n, "Type") && 
        !nodeHasLabel(n, "Operation") &&
        !nodeHasKind(n, "field") &&
		!nodeHasLabel(n, "Primitive"));
	extras.remove();
};

export const showNeighborhood = function (nodes) {

	const to_check = nodes.children().union(nodes);
	to_check.union(nodes.ancestors()).removeClass("dimmed");

	// currently visible relationship types
	const edge_labels = $all('input[name="showrels"]')
		.filter(cb => cb.checked)
		.map(cb => cb.value);

	const edges = to_check.connectedEdges((e) => edge_labels.includes(e.data("label")));
	edges
		.union(edges.targets())
		.union(edges.targets().ancestors())
		.union(edges.sources())
		.union(edges.sources().ancestors())
		.removeClass("dimmed");
};

export const applyRefactoringChangeSet = (graphToUpdate, changeSet, stateOriginal) => {
        const cynew = graphToUpdate

        changeSet.addedNodes.forEach((n) => {
            const node = cynew.add({
                group: 'nodes',
                data: n,
            })
            node.addClass(n.labels)
        })
        changeSet.addedNodes.forEach((n) => {
            if (n.parent) {
                cynew.getElementById(n.id).move({parent: n.parent});
            }
        })

        const copyNodeFromHcy = (node) => {
            const nodeFromHcy = stateOriginal.hcy.getElementById(node);
            if (nodeFromHcy.empty()) {
                console.log("Could not add edge with node ", node)
                return;
            }

            const nodeData = nodeFromHcy.data();
            const newNode = cynew.add({
                group: 'nodes',
                data: {...nodeData, labels: [...nodeData.labels, "Modified"]}
            });
            newNode.addClass(nodeData.labels)
        }

        const setParentModified = (node) => {
            if (nodeHasLabel(node, "Type")) {
                node.data("labels").push("Modified")
                node.addClass("Modified")
                return;
            }

            if (node.data("properties.kind") === undefined || !["method", "field", "constructor"].includes(node.data("properties.kind"))) {
                return;
            }
            const parent = node.parent()
            if (parent.data("labels")) {
                parent.data("labels").push("Modified")
                parent.addClass("Modified")
            }
        }
        
        changeSet.addedEdges.forEach((n) => {
            if (cynew.getElementById(n.source).empty()) {copyNodeFromHcy(n.source)}
            if (cynew.getElementById(n.target).empty()) {copyNodeFromHcy(n.target)}
            
            const edgeExists = cynew.getElementById(n.id).nonempty()
            if (edgeExists) { return }
            if (cynew.edges().filter((e) => e.source().id() === n.source && e.target().id() === n.target && e.data("interaction") === n.interaction).length > 0) {
                console.log("Did not allow duplicate edge: ", n);
                return;
            }

            setParentModified(cynew.getElementById(n.source))
            // setParentModified(cynew.getElementById(n.target))
            cynew.add({
                group: 'edges',
                data: n,
            })
        })

        changeSet.updatedNodes.forEach((n) => {
            let node = cynew.getElementById(n.id)
            if (node.empty()) { return; }
            const labels = node.data("labels");
            if (labels && !labels.includes(n.newLabel)) {
                node.data("labels", [...labels, n.newLabel]);
            }
        })

        changeSet.removeEdgeIds.forEach((e) => {
            cynew.getElementById(e).remove();
        })
        changeSet.removeEdges.forEach((e) => {
            cynew.getElementById(e.id).remove();
        })
        changeSet.removeNodeIds.forEach((e) => {
            cynew.getElementById(e).remove();
        })
        
        cynew.$().forEach((ele) => {
            if (ele.data("labels")) {
                ele.data("labels").forEach((label) => {
                    if (!ele.classes().includes(label) && label === "Type" || label === "New" || label === "Modified") {
                        ele.addClass(label)
                    }
                })
            }
        })
    }
