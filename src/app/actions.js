import { clearInfo, displayInfo } from '../uiControls/infoPanel.js';
import { displayLegend } from '../uiControls/nodesPanel.js';
import { fillFeatureDropdown } from '../uiControls/edgesPanel.js';
import { clearHighlight, highlight } from '../uiControls/graphPanel.js';
import { relayout } from '../layout/relayout.js';
import { adjustEdgeWidths, liftEdges, lowerEdges, showNeighborhood, cacheNodeStyles, unbundleEdges, getLiftLevel, resetLiftLevel, getSkippedLiftLevel, setSkippedLiftLevel } from '../graphProcessing/visualTransformations.js';
import { ft_colors } from '../utilities/colors.js';
import { arrayIntersection, getScratch, isPureContainer, nodeHasLabel } from '../utilities/utils.js';
import { deriveColorLegendModel, deriveRelationshipLabels } from './pure.js';
import { clone, identity, lens, not, over, pipe, tap } from '../composing.js';
import { PushExpansionLayout } from '../layout/pushExpansionLayout.ts';
import { edgeCategories } from '../graphPreProcessing/graphPreprocessor.js';
import { createCyAdapter } from './cyAdapter.js';
import { featureLogger } from '../feature-logging/featureLogger.ts';

/** Converts a view's element id ('#tab-baseline') to its name ('baseline'). */
const viewName = (elementId) => elementId?.replace('#tab-', '') ?? null;

const hiddenEdgesLens = lens(
	(state) => state.hiddenEdges,
	(value, state) => ({
		...state,
		hiddenEdges: value,
	})
);

const isEmpty = (arr) => arr.length === 0;

export function createActions({ state, ui }) {
	const mutateState = (transform) => Object.assign(state, transform(state));
    const expansionLayouter = new PushExpansionLayout();

	function colorNodes(event, pCy = state.cy) {
		const ctx = { selectedColorMode: event.target.value, pCy, state };
		return pipe(
			tap(({ pCy: cy, selectedColorMode }) => {
				cy.nodes().forEach((n) => {
					const style = getScratch(n, selectedColorMode) || getScratch(n, 'style_default');
					n.style(style);
				});
			}),
			(ctxIn) => ({
				...ctxIn,
				legend: deriveColorLegendModel(ctxIn.selectedColorMode, ctxIn.state.colorMap, ctxIn.state.colorOrder),
			}),
			tap(({ legend }) => {
				displayLegend('#coloring-legend', legend.colors, legend.order);
			})
		)(ctx);
	}

	function applyInitialColor(pCy = state.cy) {
		const selectedColorMode = ui.$all('[name = "coloring"]').find((e) => e.checked);
		const fallbackMode = state.coloringModes?.[0]?.scratchKey || 'style_default';
		return colorNodes({ target: { value: selectedColorMode ? selectedColorMode.value : fallbackMode } }, pCy);
	}

	function highlightNodes(text) {
		if (!state.cy) return;
		clearHighlightedNodes();
		highlight(state.cy, text);
	}

	function clearHighlightedNodes() {
		if (!state.cy) return;
		clearHighlight(state.cy);
		getHiddenElements().forEach((elements) => elements.removeClass('dimmed highlight'));
	}

	/** Hidden edges, methods and fields are removed from the graph, so a selector on the graph does not find them. */
	function getHiddenElements() {
		const hiddenEdges = Object.values(state.hiddenEdges).filter((edges) => edges);
		return [...hiddenEdges, state.hiddenNodes.getAllNodes(), state.hiddenNodes.getRemovedEdges()];
	}

	/** Shows the dimmed elements transparently, or hides them. */
	function setDimmedVisibility(visible) {
		if (!state.cy) return;
		state.cy.style()
			.selector('.dimmed')
			.style({
				display: visible ? 'element' : 'none',
			})
			.update();
		state.flip = visible;
	}

	function setEdgeVisibilityViaCheckbox(checkbox, pCy=state.cy, trigger='auto') {
        setEdgeVisibility(checkbox.value, checkbox.checked, pCy)
        logEdgeVisibility(checkbox.value, checkbox.checked, trigger)
    }

    /** Checkboxes required so ui elements are in sync with rendered graph */
    function setEdgeVisibilityViaRelation(relation, visibility, pCy=state.cy, checkboxes) {
        setEdgeVisibility(relation, visibility, pCy);
        checkboxes.forEach((checkbox) => {
            if (checkbox.value === relation) {
                checkbox.checked = visibility;
            }
        });
        logEdgeVisibility(relation, visibility, 'auto')
    }

    function logEdgeVisibility(relation, visibility, trigger) {
        const category = edgeCategories[relation] ?? 'other'
        featureLogger.logState('edge-visibility', visibility, { target: relation, category, view: viewName(state.id), trigger })
    }
    
    /** visibiliy: true if you want visible, false otherwise */
    function setEdgeVisibility(relation, visibility, pCy=state.cy) {
        const getChildrenInspectNodes = (nodeIds) => {
            const result = new Set(nodeIds)
            nodeIds.forEach((id) => {
                const node = pCy.getElementById(id)
                node.children().forEach((child) => result.add(child.id()))
            })
            return Array.from(result);
        }

        const liftTimes = (level) => {
            for (let i = 0; i < level; i++) {
                liftEdges(pCy, relation);
            }
            setSkippedLiftLevel(pCy, relation, 0);
        };

        const isInScope = (edge) => {
            const scopes = state.inspect.scopes;
            const sccNodeIds = getChildrenInspectNodes(state.inspect.nodes);
            const sourceInside = sccNodeIds.includes(edge.source().id());
            const targetInside = sccNodeIds.includes(edge.target().id());
            const isInside = sourceInside && targetInside;
            const isOutside = !sourceInside && !targetInside;
            const isBoundary = sourceInside !== targetInside;
            return (scopes.has("Inside") && isInside) || (scopes.has("Outside") && isOutside) || (scopes.has("Boundary") && isBoundary);
        };

        const updateHiddenEdges = (hiddenEdges) => {
            const next = clone(hiddenEdges || {});
            if (!visibility) {
                next[relation] = pCy.edges(`[label = "${relation}"]`).union(next[relation]); // Ugly way (quick fix) to have next[checkbox.value] be always have all the original edges, better to set it once and then never change it
                next[relation].remove();
                return next;
            }
            if (next[relation]) {
                // Scope is decided per unlifted edge: a lifted edge can bundle edges inside the SCC.
                // Leave edges unbundles when inspecting the SCC at inside or boundrary level. When outside is selected, bundle again to remembered lift level to reduce visual clutter.
                const liftLevel = getLiftLevel(pCy, relation) || getSkippedLiftLevel(pCy, relation);
                next[relation].remove();
                const unbundled = unbundleEdges(pCy, next[relation]);
                resetLiftLevel(pCy, relation);
                if (state.inspect) {
                    const hasEndpoints = (edge) => edge.source().id() !== undefined && edge.target().id() !== undefined;
                    const edgesInScope = unbundled.filter((edge) => hasEndpoints(edge) && isInScope(edge));
                    edgesInScope.restore();
                    next[relation] = unbundled;
                    if (state.inspect.scopes.has("Outside")) {
                        liftTimes(liftLevel);
                    } else {
                        setSkippedLiftLevel(pCy, relation, liftLevel);
                    }
                } else {
                    unbundled.restore();
                    next[relation] = null;
                    liftTimes(liftLevel);
                }
            }
            return next;
        };
        mutateState((s) => over(hiddenEdgesLens, updateHiddenEdges, s));
    }

	function setLineBends({ checked, name, value }) {
		if (!state.cy || !checked) return;
		state.cy.edges(`[label = "${name}"]`).style('curve-style', value);
	}

    function getUniqueEdgeLabels() {
        return Array.from((state.hcy ? new Set(deriveRelationshipLabels(state.hcy.json().elements)) : new Set()).union(state.hiddenNodes.getRemovedEdgeLabels()).union(new Set(deriveRelationshipLabels(state.cy.json().elements))))
    }

	function fillRelationshipToggles(pCy = state.cy, elementId = '#reltab') {
		const ctx = { pCy };
        const groupEdgeLabels = (edgeLabels) => {
            const result = {}
            for (const edgeLabel of edgeLabels) {
                let type = "other";
                if ((edgeLabel in edgeCategories)) {type = edgeCategories[edgeLabel]}
                if (!(type in result)) {
                    result[type] = [];
                }
                result[type].push(edgeLabel)
            }
            return result;
        }
		return pipe(
			(ctxIn) => ({ ...ctxIn, edgeLabels: getUniqueEdgeLabels() }),
			tap(({ edgeLabels }) => {
				ui.renderRelationshipToggles(elementId, groupEdgeLabels(edgeLabels), {
					onToggleEdge: (checkbox) => setEdgeVisibilityViaCheckbox(checkbox, pCy, 'user'),
					onLineBend: setLineBends,
					onLift: (label) => liftEdges(state.cy, label),
					onLower: (label) => lowerEdges(state.cy, label),
				});
			}),
			tap(() => {
				ui.$all(`${elementId} input[name="showrels"]`).forEach((checkbox) => setEdgeVisibilityViaCheckbox(checkbox, pCy));
			})
		)(ctx);
	}

    function restoreAllEdges(elementId, pCy = state.cy) {
        const liftedEdges = pCy.scratch('_lift')
        if (!liftedEdges) {
            return;
        }
        for (const label in liftedEdges) {
            const count = liftedEdges[label]
            for (let i=0; i<count; i++) {
                lowerEdges(pCy, label)
            }
        }
        const labels = deriveRelationshipLabels(state.hcy.json().elements)
        state.hiddenNodes.toggleAllOn()
        labels.forEach((label) => {
            setEdgeVisibilityViaRelation(label, true, pCy, ui.$all(`${elementId} input[name="showrels"]`))
        })
    }

	function showTrace(_event, pCy = state.cy) {
		const traceContext = {
			pCy,
			traceNames: ui.$all('[name="showfeatures"]').filter((e) => e.checked).map((e) => e.value),
		};

		const resetStage = tap(({ pCy: cy }) => {
			ui.$all('.featurelabel').forEach((e) => {
				e.style.backgroundColor = '';
			});
			cy.elements().removeClass('dimmed');
			cy.elements().removeClass('feature_shown');
			cy.elements().addClass('feature_reset');
		});

		const applySelectedTraceStage = pipe(
			(ctx) => ({
				...ctx,
				traceColorMap: ctx.traceNames.reduce((acc, trace, i) => {
					const next = { ...acc, [trace]: ft_colors[i] };
					const label = ui.$(`label[for="feature-${trace}"]`);
					if (label) label.style.backgroundColor = ft_colors[i];
					return next;
				}, {}),
			}),
			(ctx) => ({
				...ctx,
				featureNodes: ctx.pCy.nodes().filter((node) => ctx.traceNames.some((trace) => node.data('properties.traces') && node.data('properties.traces').includes(trace))),
			}),
			(ctx) => ({
				...ctx,
				featureEdges: ctx.featureNodes.edgesWith(ctx.featureNodes).union(ctx.featureNodes.ancestors().edgesWith(ctx.featureNodes.ancestors())),
			}),
			tap(({ pCy: cy, featureNodes, featureEdges, traceNames, traceColorMap }) => {
				cy.elements().addClass('dimmed');
				cy.elements('.hidden').removeClass('hidden').addClass('hidden');
				featureNodes.removeClass('dimmed');
				featureEdges.removeClass('dimmed');
				cy.nodes(isPureContainer).removeClass('dimmed');
				featureNodes.forEach((node) => {
					const trc = arrayIntersection(traceNames, node.data('properties.traces'));
					node.style({
						'background-fill': 'linear-gradient',
						'background-gradient-direction': 'to-right',
						'background-gradient-stop-positions': null,
						'background-gradient-stop-colors': trc.map((t) => traceColorMap[t]).join(' '),
					});
				});
			})
		);

		const fallbackStage = tap(({ pCy: cy }) => {
			applyInitialColor(cy);
		});

		const branchStage = (ctx) => (not(isEmpty)(ctx.traceNames) ? applySelectedTraceStage : pipe(identity, fallbackStage))(ctx);

		pipe(
			resetStage,
			branchStage,
			tap(({ pCy: cy }) => {
				cy.edges(`[label = "${state.parentRel}"]`).style('display', 'none');
			})
		)(traceContext);
	}

	function showBug(_event, pCy = state.cy) {
		const bugContext = {
			pCy,
			bugNames: ui.$all('[name="showbugs"]').filter((e) => e.checked).map((e) => e.value),
		};

		const resetLabels = tap(() => {
			ui.$all('.buglabel').forEach((e) => {
				e.style.backgroundColor = '';
			});
		});

		const applySelectedBugs = pipe(
			(ctx) => ({
				...ctx,
				bugColorMap: ctx.bugNames.reduce((acc, bug, i) => {
					const next = { ...acc, [bug]: ft_colors[i] };
					const label = ui.$(`label[for="bug-${bug}"]`);
					if (label) label.style.backgroundColor = ft_colors[i];
					return next;
				}, {}),
			}),
			(ctx) => ({
				...ctx,
				bugNodes: ctx.pCy.nodes().filter((node) => ctx.bugNames.some((bug) => {
					const vulnerabilities = node.data('properties.vulnerabilities');
					return Array.isArray(vulnerabilities) && vulnerabilities.some((entry) => entry.analysis_name === bug);
				})),
			}),
			tap(({ pCy: cy, bugNodes, bugNames, bugColorMap }) => {
				cy.elements().addClass('dimmed');
				cy.elements('.hidden').removeClass('hidden').addClass('hidden');
				bugNodes.removeClass('dimmed');
				cy.nodes('[properties.kind = "file"]').removeClass('dimmed');
				bugNodes.removeClass('bug_reset');
				bugNodes.addClass('bug_shown');
				bugNodes.forEach((node) => {
					const trc = arrayIntersection(bugNames, node.data('properties').vulnerabilities.map((v) => v.analysis_name));
					node.style('background-gradient-stop-colors', trc.map((t) => bugColorMap[t]).join(' '));
				});
			})
		);

		const clearBugs = tap(({ pCy: cy }) => {
			cy.elements().removeClass('dimmed');
			cy.elements().removeClass('bug_shown');
			cy.elements().addClass('bug_reset');
		});

		const branchStage = (ctx) => (not(isEmpty)(ctx.bugNames) ? applySelectedBugs : pipe(identity, clearBugs))(ctx);

		pipe(
			resetLabels,
			branchStage,
			tap(({ pCy: cy }) => {
				cy.edges(`[label = "${state.parentRel}"]`).style('display', 'none');
			})
		)(bugContext);
	}

	function bindGraphPanelControls() {
		ui.on('click', ui.$('#btn-relayout'), () => relayout(state, ui.$('#selectlayout').options[ui.$('#selectlayout').selectedIndex].value));
		const coloringInputs = ui.$all('input[name="coloring"]');
		if (coloringInputs.length > 0) {
			ui.on('change', coloringInputs, (event) => colorNodes(event));
		}
	}

	function bindCyInteractions(pCy = state.cy) {
		const cy = pCy;
		const cyDiv = ui.$('#cy-baseline');

		cy.on('select', 'node', (event) => {
			event.target.addClass('selected');
            console.log("selected node", event.target.data(), event.target.classes())
			displayInfo('#infobody', () => {event.target.unselect()})(event.target);
			if (ui.$('#infobox').style.display !== 'flex') {
				ui.$('#infobox').style.display = 'flex';
				// cyDiv.style.right = '270px';
				// cy.animate({ panBy: { x: -135 } }, { duration: 200 });
			}
		});

		cy.on('unselect', 'node', (event) => {
            event.target.removeClass('selected');
			setTimeout(() => {
				if (cy.$('node:selected').length === 0) {
					event.target.cy().nodes().removeClass('highlight');
					clearInfo('#infobody');
					ui.$('#infobox').style.display = 'none';
					// cyDiv.style.right = '0px';
					// cy.animate({ panBy: { x: 135 } }, { duration: 200 });
				}
			}, 1);
		});

		cy.on('cxttap', 'node,edge', (event) => {
			event.target.addClass('dimmed');
			const edgeLabels = ui.$all('input[name="showrels"]').filter((cb) => cb.checked).map((cb) => cb.value);
			const edges = event.target.descendants().merge(event.target).connectedEdges().filter((e) => edgeLabels.includes(e.data('label')));
			edges.addClass('dimmed');
		});

		cy.on('tap', 'node', (event) => {
			showNeighborhood(event.target);
		});

		cy.on('tap', 'edge', (evt) => {
			evt.target.removeClass('dimmed');
			evt.target.connectedNodes().removeClass('dimmed');
		});

		cy.on('mouseover', 'node', (evt) => {
			if (cy.zoom() < 0.75) showTooltip(evt.target.data('properties.qualifiedName'), evt.originalEvent);
		});
		cy.on('mousemove', 'node', (evt) => {
			if (cy.zoom() < 0.75) moveTooltip(evt.originalEvent);
			else hideTooltip();
		});
		cy.on('mouseout', 'node', () => hideTooltip());
	}

	function bindWindowShortcuts() {
		ui.on('keydown', window, (e) => {
			if (e.key === 'Control' && state.cy) {
				state.cy.boxSelectionEnabled(false);
				state.cy.nodes().panify();
			}
		});

		ui.on('keyup', window, (e) => {
			if (e.key === 'Control' && state.cy) {
				state.cy.nodes().unpanify();
				state.cy.boxSelectionEnabled(true);
			}
		});

		ui.on('blur', window, () => {
			if (state.cy) {
				state.cy.nodes().unpanify();
				state.cy.boxSelectionEnabled(true);
			}
		});

		ui.on('visibilitychange', document, () => {
			if (document.visibilityState !== 'visible' && state.cy) {
				state.cy.nodes().unpanify();
				state.cy.boxSelectionEnabled(true);
			}
		});
	}

	/** @param layoutGraph positions the nodes, by default with the selected layout algorithm */
	function initializePostRender(statecy, elementId, layoutGraph = relayoutUnlessTooLarge) {
		ui.renderColoringModes(state.coloringModes || []);
        fillInspectionControls(statecy, elementId)
		applyInitialColor(statecy);
		fillRelationshipToggles(statecy, elementId);
		fillFeatureDropdown(statecy, showTrace);
		bindGraphPanelControls();
		bindCyInteractions(statecy);
        toggleNodes(elementId, false)
		// state.zoom.value = statecy.zoom();
		layoutGraph();
	}

	function relayoutUnlessTooLarge() {
		if (state.cy.edges().length < 5000) {
			relayout(state, ui.$('#selectlayout').options[ui.$('#selectlayout').selectedIndex].value);
		}
	}

	/** The position of each class, not counting the space made for methods and fields that are shown. */
	function getCollapsedPositions() {
		return expansionLayouter.collapsedPositions(state.cy);
	}

	function setClassVisibilityTap(gesture) {
		if (!state.cy) return;
		state.cy.nodes((n) => nodeHasLabel(n, 'Type')).emit(gesture);
	}

	function showTooltip(text, event) {
		const tooltip = ui.$('#tooltip');
		moveTooltip(event);
		tooltip.textContent = text;
		tooltip.style.display = 'block';
	}

	function moveTooltip(event) {
		const tooltip = ui.$('#tooltip');
		const tooltipRect = tooltip.getBoundingClientRect();
		const targetRect = event.target.getBoundingClientRect();
		let tooltipX = event.clientX;
		let tooltipY = event.clientY - tooltipRect.height;

		if (tooltipX + tooltipRect.width > targetRect.right) {
			tooltipX = targetRect.right - tooltipRect.width - 5;
		}
		if (tooltipY < targetRect.top) {
			tooltipY = targetRect.top + 5;
		}

		tooltip.style.left = `${tooltipX}px`;
		tooltip.style.top = `${tooltipY}px`;
	}

	function hideTooltip() {
		ui.$('#tooltip').style.display = 'none';
	}

	function saveAsSvg(filename) {
		if (!state.cy) return;
		const svgContent = state.cy.svg({ scale: 1, full: true, bg: 'beige' });
		const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
		saveAs(blob, filename);
	}

	function getSvgUrl() {
		if (!state.cy) return '';
		const svgContent = state.cy.svg({ scale: 1, full: true, bg: 'beige' });
		const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
		return URL.createObjectURL(blob);
	}

	function normalizeAfterEdgeMutation() {
		if (!state.cy) return;
		adjustEdgeWidths(state.cy);
	}

    function toggleNodes(elementId, expand, trigger = 'auto') {
        featureLogger.logState('methods-fields', expand, { view: viewName(elementId), trigger })
        if (expand) {
            expansionLayouter.layoutExpandClasses(state, state.hiddenNodes)
            // TODO hide edges
            setEdgeVisibilityPreset(elementId, state.cy, 'class')
            // fillRelationshipToggles(state.cy, elementId)
        } else {
            expansionLayouter.reset(state, state.hiddenNodes)
        }
        cacheNodeStyles(state.cy)
        applyInitialColor(state.cy)
    }

    function fillInspectionControls(statecy, elementId) {
        if (state.inspect === null) {
            ui.removeScopes()
        } else {
            const scopes = ["Inside", "Boundary", "Outside"]
            // The controls are rendered with these defaults
            featureLogger.logState('methods-fields', false, { view: viewName(elementId), trigger: 'auto' })
            scopes.forEach((scope) => logScope(scope, state.inspect.scopes.has(scope), 'auto'))
            ui.listScopes(elementId, scopes, state.inspect.scopes, {
                selectScope: selectScope, 
                toggleNodes: (value) => toggleNodes(elementId, value, 'user'),
                zoom: () => statecy.animate({fit: {eles: state.inspect.fitElements, padding: 100}})
            })
        }
    }

    /** Shows the graph as it was before a cycle was inspected: all classes collapsed, with the default edges in every scope. */
    function exitInspection(elementId) {
        state.inspect.scopes.forEach((scope) => logScope(scope, false, 'auto'))
        state.inspect = null
        toggleNodes(elementId, false)
        ui.removeScopes(elementId)
        setEdgeVisibilityPreset(elementId, state.cy, 'calls')
    }

    const selectScope = (target) => {
        const scope = target.value
        if (target.checked) {
            state.inspect.scopes.add(scope)
        } else {
            state.inspect.scopes.delete(scope)
        }
        logScope(scope, target.checked, 'user')
        refreshVisibleEdgesToScope()
    }

    function logScope(scope, selected, trigger) {
        featureLogger.logState('scope', selected, { target: scope, view: viewName(state.id), trigger })
    }

    /** Re-applies the scope filter to every ticked dependency type. */
    function refreshVisibleEdgesToScope() {
        const checkboxes = ui.$all(`${state.id} .reltab input[name="showrels"]`)
        const tickedRelations = checkboxes.filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.value)
        tickedRelations.forEach((relation) => {
            setEdgeVisibility(relation, false, state.cy) // Hide first: showing only filters by scope when the edges of the type are stored as hidden
            setEdgeVisibility(relation, true, state.cy)
        })
    }

    function setEdgeVisibilityPreset(elementId, statecy, preset="method") {
        const allLabels = getUniqueEdgeLabels()
        let defaultInspectEdges = {};
        allLabels.forEach((label) => defaultInspectEdges[label] = false)
        if (preset === "method") {
            ["returns", "parameterizes", "typed", "invokes", "instantiates"].forEach((label) => defaultInspectEdges[label] = true)
        } else if (preset === "class") {
            ["calls", 'produces', 'accepts', 'holds', 'constructs', 'specializes'].forEach((label) => defaultInspectEdges[label] = true)
        } else if (preset === "calls") {
            defaultInspectEdges["calls"] = true
        }
        for (const [key, value] of Object.entries(defaultInspectEdges)) {
            if (value) {
                setEdgeVisibility(key, false, statecy) // Hide first: showing only filters by scope when the edges of the type are stored as hidden
            }
            setEdgeVisibilityViaRelation(key, value, statecy, ui.$all(`${elementId} .reltab input[name="showrels"]`))
        }
    }

	return {
		applyInitialColor,
		colorNodes,
        toggleNodes,
		setDimmedVisibility,
		highlightNodes,
		clearHighlightedNodes,
		setEdgeVisibility,
        setEdgeVisibilityViaRelation,
		setLineBends,
		fillRelationshipToggles,
		showTrace,
		showBug,
		bindWindowShortcuts,
		initializePostRender,
		getCollapsedPositions,
		setClassVisibilityTap,
		saveAsSvg,
		getSvgUrl,
		normalizeAfterEdgeMutation,
        fillInspectionControls,
        exitInspection,
        setEdgeVisibilityPreset,
        restoreAllEdges,
	};
}
