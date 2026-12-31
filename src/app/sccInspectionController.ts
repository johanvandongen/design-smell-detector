//@ts-ignore
import { applyRefactoringChangeSet } from '../graphProcessing/visualTransformations.js'
import { GraphService, GraphServiceNumeric } from '../smell-detection/graphService';
//@ts-ignore
import { createActions } from './actions.js';
//@ts-ignore
import { createHeadlessPipeline, createVisualPipeline, createRefactoringPipeline, stageRunVisualPipeline } from './graphPipeline.js';
//@ts-ignore
import { createAppState } from './state.js';
import { ExtractInterfaceStrategy } from '../refactoring/extractInterfaceStrategy';
import { DependencyInjectionStrategy } from '../refactoring/dependencyInjectionStrategy'
import { MoveMethodStrategy } from '../refactoring/moveMethodStrategy'
//@ts-ignore
import { relayout } from '../layout/relayout.js';
//@ts-ignore
import { RefactorEngine, RefactorSuggestion } from '../refactoring/refactorEngine';
import { BaselinePreviewLayout } from '../layout/baselinePreviewLayout';
import { RefactoringAnalyser } from './RefactoringAnalyser'
import { RefactorRanker } from './RefactorRanker'
import cytoscape from 'cytoscape';
import { EdgeData } from '../graphPreProcessing/graphPreprocessor.js';
import { CycleAnalyser } from './cycleAnalyser.js';
import { RefactoringChangeSet } from '../refactoring/IRefactoringStrategy.js';

interface Context {
    state: any;
    ui: any;
    actions: any;
    cyAdapter: any;
    style: any
}

/** 
 * Class responsible for managing smells (SCCs). It detects and lists smells and provides functionality for  
 * generating refactorings and previewing and accepting them.
 * */
export class SCCInspectionController {
    previewActions: any = null;
    private previewGraph: cytoscape.Core | null = null;
    private infoClassId: string | null = null; // The class shown in the info panel, or the class of the method or field shown there.

    getPreviewActions = () => {
        return this.previewActions;
    }

    detectCyclicDependencies = (ctx: Context) => {
        const SCCs = GraphService.getStronglyConnectedComponents(ctx.state.hcy)
        ctx.ui.listCyclicDependencies(SCCs, this.getInspectHandlers(ctx));
        ctx.state.stronglyConnectedComponents = SCCs;
    };

    private getInspectHandlers = (ctx: Context) => ({
        inspect: (idx: number) => this.inspectCD(ctx, idx),
        stopInspecting: () => this.stopInspecting(ctx),
    })

    /** Selecting a node that is in a cycle adds a button to the info panel to inspect that cycle. */
    bindCycleOfSelectedNode = (ctx: Context) => {
        ctx.state.cy.on('select', 'node', (event: cytoscape.EventObject) => {
            const node = event.target
            const isMember = node.data("labels").includes("Operation") || node.data("labels").includes("Variable")
            this.infoClassId = isMember ? node.parent().first().id() : node.id()
            this.showCycleInNodePanel(ctx)
        })
    }

    private showCycleInNodePanel = (ctx: Context) => {
        const SCCs: string[][] = ctx.state.stronglyConnectedComponents
        const cycleIndex = SCCs.findIndex((scc) => scc.includes(this.infoClassId!))
        if (cycleIndex === -1) {
            ctx.ui.removeCycleInNodePanel()
            return
        }
        const isInspected = ctx.state.inspect?.index === cycleIndex
        ctx.ui.renderCycleInNodePanel({ cycleIndex, cycleSize: SCCs[cycleIndex].length, isInspected }, this.getInspectHandlers(ctx))
    }

    /** Updates the button (inspect vs stop inspecting) in the info panel after another cycle, or none, is inspected. */
    private refreshCycleInNodePanel = (ctx: Context) => {
        if (ctx.ui.isCycleInNodePanelShown()) {
            this.showCycleInNodePanel(ctx)
        }
    }

    stopInspecting = (ctx: Context) => {
        if (ctx.state.inspect === null) {
            return
        }
        const viewport = ctx.state.inspect.viewportBefore
        ctx.actions.clearHighlightedNodes()
        this.unmarkRemovedPreviewEdges(ctx)
        ctx.actions.exitInspection("#tab-baseline")
        this.closePreview(ctx)
        this.listRefactorings(ctx)
        ctx.ui.r('#cycle-description', [])
        ctx.ui.markInspectedCycle(null)
        this.refreshCycleInNodePanel(ctx)
        ctx.state.cy.stop(true) // Skips the zoom to the cycle if it is still running
        ctx.state.cy.animate(viewport)
    }

    private closePreview = (ctx: Context) => {
        this.previewGraph?.destroy()
        this.previewGraph = null
        this.previewActions = null
        ctx.ui.removeScopes("#tab-preview")
        ctx.ui.r('#tab-preview .reltab', [])
        ctx.ui.r('#refactoring-description', [])
    }

    inspectCD = (ctx: Context, idx: number) => {
        ctx.actions.clearHighlightedNodes() // Highlighting hides the other nodes, which can include the nodes of this cycle
        this.previewActions?.clearHighlightedNodes()

        if (ctx.state.inspect && ctx.state.inspect.index === idx) {
            this.zoomToCycle(ctx)
            return
        }
        const scc = ctx.state.stronglyConnectedComponents[idx]
        const inspect = this.inspectNodes(scc, ctx.state.cy)

        ctx.state.inspect = {
            index: idx,
            hiddenEdges: {},
            scopes: new Set(["Inside"]),
            nodes: inspect.nodes,
            fitElements: inspect.fitElements,
            viewportBefore: ctx.state.inspect?.viewportBefore ?? { zoom: ctx.state.cy.zoom(), pan: { ...ctx.state.cy.pan() } }
        }
        
        ctx.ui.markInspectedCycle(idx)
        this.refreshCycleInNodePanel(ctx)
        this.listRefactorings(ctx)
        this.unmarkRemovedPreviewEdges(ctx)
        ctx.actions.toggleNodes("#tab-baseline", false) // Also restores the layout when the previous cycle was expanded
        ctx.actions.fillInspectionControls(ctx.state.cy, "#tab-baseline")
        ctx.actions.setEdgeVisibilityPreset("#tab-baseline", ctx.state.cy, "class")
        const cycleAnalyser = new CycleAnalyser()
        
        const description = cycleAnalyser.getInspectDescription(ctx.state.cy, scc)
        ctx.ui.renderCycleDescription(description);
        this.zoomToCycle(ctx)
    }

    private zoomToCycle = (ctx: Context) => {
        ctx.state.cy.animate({fit: {eles: ctx.state.inspect.fitElements, padding: 100}})
    }

    /** Returns null if another cycle, or none, is inspected before the ranking is done. */
    rankRefactorings = async (ctx: Context, refactorings: RefactorSuggestion[]) => {
            if (ctx.state.inspect === null) {
                throw Error("Inspect was empty, please select a cycle")
            }
            const inspect = ctx.state.inspect
            const rankedRefactorings = []
            for (const refactoring of refactorings) {
                const scc = ctx.state.stronglyConnectedComponents[ctx.state.inspect.index]
                const sccNodeIds = this.inspectNodes(scc, ctx.state.cy).nodes
                const insideEdges = (edge: EdgeData) => sccNodeIds.includes(edge.data.source) && sccNodeIds.includes(edge.data.target);
                const boundaryEdges = (edge: EdgeData) => sccNodeIds.includes(edge.data.source) != sccNodeIds.includes(edge.data.target);
    
    
                const prev = ctx.state.hcy.edges().jsons()
                const news = prev.filter((edge: EdgeData) => edge.data.source !== undefined && edge.data.target !== undefined && (insideEdges(edge) || boundaryEdges(edge)))
                const elements = {
                    nodes: ctx.state.hcy.nodes().jsons(),
                    edges: news
                };
                const statePreview = createAppState("#tab-preview")
    
                // console.log("edges length refac graph all vs scoped", prev.length, news.length, elements.nodes.length)
                const cynew = await ctx.cyAdapter.createHeadless(elements) //.createVisual(ctx.ui.$('#cy-preview'), elements, ctx.style, numEdges > 5000);
                if (ctx.state.inspect !== inspect) {
                    return null
                }
                const changeSet = this.getChangeSetForRefactoring(ctx.state.hcy, refactoring)
                statePreview.cy = cynew;
                statePreview.hcy = ctx.state.hcy
                applyRefactoringChangeSet(statePreview.cy, changeSet, ctx.state)
    
                const SCCs = GraphService.getStronglyConnectedComponents(cynew)
                const refactorRanker = new RefactorRanker()
                const score = refactorRanker.rank(ctx.state.hcy, cynew, scc, SCCs, refactoring, changeSet)
                rankedRefactorings.push({suggestion: refactoring, score: score})
                console.log(`Ranked ${refactoring.description} with score: ${score}`)
            }
    
            rankedRefactorings.sort((a, b) => b.score - a.score)
            this.removeModificationLabels(ctx.state.cy)
            return rankedRefactorings
    }

    searchRefactoringOpportunities = (state: any) => {
        if (state.stronglyConnectedComponents.length === 0 || state.inspect === null) {
            return null;
        }
        const scc = state.stronglyConnectedComponents[state.inspect.index];
        const refactorEngine = new RefactorEngine(state.hcy);
        return refactorEngine.suggestRefactoringsForSCC(scc);
    }

    listRefactorings = (ctx: Context) => {
        ctx.state.refactorings = this.searchRefactoringOpportunities(ctx.state)
        if (ctx.state.refactorings === null) {
            ctx.ui.listRefactorings(null, {});  
            return;
        }

        const handlers = {
            preview: (refactoring: RefactorSuggestion) => this.previewRefactoring(ctx, refactoring),
            accept: (refactoring: RefactorSuggestion) => this.acceptRefactoring(ctx, refactoring)
        }

        this.rankRefactorings(ctx, ctx.state.refactorings).then((result) =>{
            if (result !== null) {
                ctx.ui.listRefactorings(result, handlers, ctx.state.inspect.index);
            }
        })
        ctx.ui.listRefactorings(ctx.state.refactorings, handlers, ctx.state.inspect.index);
	};
    
    /** remove old smell labels and add the new smell labels */
    updateSmellLabels = (cynew: cytoscape.Core, newSCCs: string[][], oldSCC: string[]) => {
        // Remove old SCC labels
        cynew.$(".CD-smell").forEach((ele) => {
            if (ele.data("labels")) {
                const newLabels = ele.data("labels").filter((l: string) => l !== "CD-smell")
                ele.data("labels", newLabels);
                ele.removeClass("CD-smell")
            }
        })
        
        // Add new SCC labels
        newSCCs.forEach((scc) => {
            scc.forEach((id) => {
                const node = cynew.getElementById(id)
                node.data("labels").push("CD-smell")
                node.addClass("CD-smell")
            })
        })

        // Still keep reference to old SCC classes via new 'inspect' label
        cynew.nodes().filter((n) => oldSCC.includes(n.id())).forEach((ele) => {
            ele.data("labels").push("inspect")
            ele.addClass("inspect")
        })
    }
    
    removeModificationLabels(cy: cytoscape.Core, removeExpabded: boolean = true) {
        const labelsToBeRemoved = ["New", "Modified"]
        labelsToBeRemoved.forEach((label) => {
            cy.$(label).forEach((ele) => {
                if (ele.data("labels")) {
                    const newLabels = ele.data("labels").filter((l: string) => l !== label)
                    ele.data("labels", newLabels);
                    ele.removeClass(label)
                    if (removeExpabded) {
                        ele.removeClass("Expanded")
                    }
                }
            })
        })
    }

    private markRemovedPreviewEdges = (ctx: Context, changeSet: RefactoringChangeSet ) => {
        // Not complete, due to toggledNodes and bundled egdes 
        // methods/fields might not be toggled on, and therefore those edges cannot be retrieved from cy. We have to toggle them on with their edges and then find them, so that is a TODO still. SImilar thing holds for bundled edges
        const cy: cytoscape.Core = ctx.state.cy
        const markEdge = (edgeId: string | undefined, edgeInteraction: string) => {
            const edgeEle = ctx.state.cy.getElementById(edgeId)
            if (!edgeEle.empty()) {
                edgeEle.data("kind", "removed")
                return
            }
    
            if (ctx.state.hiddenEdges[edgeInteraction]) {
                const hiddenEdgeEle = ctx.state.hiddenEdges[edgeInteraction].getElementById(edgeId)
                if (!hiddenEdgeEle.empty()) {
                    hiddenEdgeEle.data("kind", "removed")
                    return
                }
            }
            const removedNodeToggleEdge = ctx.state.hiddenNodes.getRemovedEdges().getElementById(edgeId)
            if (!removedNodeToggleEdge.empty()) {
                removedNodeToggleEdge.data("kind", "removed")
                return
            }
        }
        changeSet.removeEdges.forEach((edge) => {
            markEdge(edge.id, edge.interaction)
        })
        changeSet.removeNodeIds.forEach((id) => {
            const node = cy.getElementById(id)
            node.connectedEdges().forEach((edge) => markEdge(edge.id(), edge.data("interaction")))
            
            // if (!node.empty()) {node.data("labels").push("Removed")}
            // ctx.state.hiddenNodes.getAllNodes().filter((n: any) => n.id() === id).forEach((n: any) => n.data("labels").push("Removed"))
            for (const label of Object.keys(ctx.state.hiddenEdges)) {
                ctx.state.hiddenEdges[label].filter((edge: any) => edge.target().id() === id || edge.source().id() === id).forEach((edge: any) => markEdge(edge.id(), edge.data("interaction")))
            }
        })
    }
    private unmarkRemovedPreviewEdges = (ctx: Context) => {
        // TODO: not complete hidden methods/fields might have marked edge
        ctx.state.cy.edges().forEach((edge: any) =>  edge.data("kind", null))
        for (const label of Object.keys(ctx.state.hiddenEdges)) {
            if (!ctx.state.hiddenEdges[label]) {continue}
            ctx.state.hiddenEdges[label].forEach((edge: any) =>  edge.data("kind", null))
        }

        // ctx.state.cy.nodes().forEach((n: any) => {
        //     const newLabels = n.data("labels").filter((l: string) => l !== "Removed")
        //     n.data("labels", newLabels)
        //     n.removeClass("Removed")
        // })
        // ctx.state.hiddenNodes.getAllNodes().forEach((n: any) => n.data("labels", n.data("labels").filter((l: any) => l !== "Removed")))
        // ctx.actions.updateColors(ctx.state.cy)
    }
    
    previewRefactoring = async (ctx: Context, refactoring: RefactorSuggestion) => {
        if (ctx.state.inspect === null) {
            throw Error("Inspect was empty, please select a cycle")
        }
        const statePreview = createAppState("#tab-preview")
        
        // Copy original graph including the hidden edges
        const elements = {
            nodes: ctx.state.hcy.nodes().jsons(),
            edges: ctx.state.hcy.edges().jsons(),
        };
        const numEdges = ctx.state.hcy.edges().length;
        const cynew = await ctx.cyAdapter.createVisual(ctx.ui.$('#cy-preview'), elements, ctx.style, numEdges > 5000);
        const changeSet = this.getChangeSetForRefactoring(ctx.state.hcy, refactoring)
        statePreview.cy = cynew;
        statePreview.hcy = null; //await ctx.cyAdapter.createHeadless(elements); // hcy is only used to derive edgelabals in preview which is not enough reason to create a new graph due to the performance/space overhead
        this.removeModificationLabels(cynew)
        applyRefactoringChangeSet(statePreview.cy, changeSet, ctx.state)
        this.unmarkRemovedPreviewEdges(ctx);
        this.markRemovedPreviewEdges(ctx, changeSet);
        const scc = ctx.state.stronglyConnectedComponents[ctx.state.inspect.index]
        
        const SCCs = GraphService.getStronglyConnectedComponents(cynew) // should detect on unbundled edges (so before running visual pipeline like currently)
        this.updateSmellLabels(cynew, SCCs, scc)
        const refactoringAnalyser = new RefactoringAnalyser(cynew, scc, SCCs)
        ctx.ui.renderRefactorDescription(refactoringAnalyser.analyseRefactoringResult(refactoring, changeSet))

        statePreview.stronglyConnectedComponents = SCCs;

        const visualPipeline = createVisualPipeline({ state: statePreview });
        ctx.cyAdapter.batch(cynew, () => {
            visualPipeline({ cy: cynew });
        });

        const inspect = this.inspectNodes([...scc, changeSet.focus], cynew)
        
        // shallow clone, error prone
        statePreview.inspect = {
            index: 0,
            hiddenEdges: {},
            scopes: new Set(["Inside"]),
            nodes: inspect.nodes,
            fitElements: inspect.fitElements
            // expandNodes: Object.keys(statePreview.hiddenNodes['variables']).concat(Object.keys(statePreview.hiddenNodes['methods']))
        }
        
        const actionsPreview = createActions({state:statePreview, ui: ctx.ui})
        this.previewActions = actionsPreview
        this.previewGraph = cynew
        const previewLayout = new BaselinePreviewLayout(cynew, ctx.actions.getCollapsedPositions(), changeSet.addedEdges)
        actionsPreview.initializePostRender(cynew, "#tab-preview", () => previewLayout.apply());
        cynew.animate({fit: {eles: inspect.fitElements, padding: 100}});
        actionsPreview.setEdgeVisibilityPreset("#tab-preview", statePreview.cy, "class")
    }

    getChangeSetForRefactoring = (graph: cytoscape.Core, refactoring: RefactorSuggestion) => {
        switch(refactoring.kind) {
            case "extract-interface":
                return (new ExtractInterfaceStrategy()).apply(graph, refactoring);
            case "dependency-injection":
                return (new DependencyInjectionStrategy()).apply(graph, refactoring);
            case "move-method":
                return (new MoveMethodStrategy()).apply(graph, refactoring);
            default:
                throw Error("No strategy found to apply refactoring of kind: " + refactoring);
        }
    }

    acceptRefactoring = (ctx: Context, refactoring: RefactorSuggestion) => {
        const changeSet = this.getChangeSetForRefactoring(ctx.state.hcy, refactoring)
        applyRefactoringChangeSet(ctx.state.hcy, changeSet, ctx.state)
        
        // Either copy hcy into cy, or restore all edges (hidden and lifted) and apply changes to cy aswell (the latter is assumed to be more performative)
        ctx.state.inspect = null
        ctx.actions.restoreAllEdges("#tab-baseline")
        applyRefactoringChangeSet(ctx.state.cy, changeSet, ctx.state)
        
        this.detectCyclicDependencies(ctx)
        this.updateSmellLabels(ctx.state.cy, ctx.state.stronglyConnectedComponents, [])
        this.removeModificationLabels(ctx.state.hcy)
        this.removeModificationLabels(ctx.state.cy)
        this.showCycleInNodePanel(ctx)

        // Try remove method nodes to improve visual look (declutter) but for some reason some nodes cannot be removed without removing connected edges first
        // Solved partially by removing (preventing) duplicate edges in applying changeset. HOWEVER, why does that change correspond with node.classes().includes(node.data("label")? that makes no sense what does the class have to do with duplicate edges
        // const removeIds = []
        // ctx.state.cy.nodes().filter((n) => nodeHasLabel(n, "Operation") && nodeHasLabel(n, "Modified")).forEach((ele) => {
        //     if (ele.data("labels")) {
        //         const newLabels = ele.data("labels").filter((l) => l !== "Modified")
        //         ele.data("labels", newLabels);
        //         ele.removeClass("Modified")
        //         removeIds.push(ele.id())
        //     }
        // })
        // for (const id of removeIds) {
        //     const node = ctx.state.cy.getElementById(id)
        //     if (id==="nl.tudelft.jpacman.npc.ghost.Inky.followPath(java.util.List,nl.tudelft.jpacman.board.Square)") {
        //         // node.classes().includes(node.data("label")) || 
        //         console.log("cannot remove: ", node)
        //         node.connectedEdges().forEach((edge) => console.log(edge.data()))
        //         // node.removeClass("Expanded")
        //         // node.connectedEdges().remove()
        //         node.remove()
        //         console.warn(`Could not remove node`, node.data())
        //         continue
        //     }
        //     node.remove()
        // }

        stageRunVisualPipeline(ctx)
        ctx.actions.toggleNodes("#tab-baseline", false)
        ctx.actions.applyInitialColor(ctx.state.cy);
        ctx.actions.setEdgeVisibilityPreset('#tab-baseline', ctx.state.cy, 'calls')
        ctx.ui.renderDescription(refactoring.description, '#cycle-description', 'Accepted refactoring')
        this.listRefactorings(ctx)
        ctx.ui.removeScopes("#tab-baseline")
        ctx.ui.removeScopes("#tab-preview")
        relayout(ctx.state, ctx.ui.$('#selectlayout').options[ctx.ui.$('#selectlayout').selectedIndex].value);
        ctx.state.cy.once('layoutstop', () => ctx.state.cy.animate({fit: {eles: changeSet.focus, padding: 100}}));
    }

    inspectNodes = (nodes: string[], cy: cytoscape.Core) => {
        const fitElements = cy.nodes().filter((n) => nodes.includes(n.id()))
        const nodesChildren = cy.nodes().filter((n) =>nodes.includes(n.parent().first().id())).map((n) => n.id());
        return { fitElements, nodes: [...nodes, ...nodesChildren]}
    }
}
